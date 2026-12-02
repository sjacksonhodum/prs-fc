// Ground-station hub: every way of hearing the rocket, merged into one state.
//
//   usb   - the FC itself over USB (bench / pad), full telemetry
//   lora  - the PRS LoRa ground radio (Heltec V3, lora/) on its own USB
//           serial port: the main link. Carries the FC's full telemetry
//           frames down and every radio command up
//   elrs  - CRSF frames over the radio's USB port: EdgeTX "Telemetry Mirror",
//           or the rktlnk.lua bridge (radio/), which also carries commands up
//           to the Foxeer firmware
//
// Each field remembers when it last changed and which link it came from, so
// widgets can show age and grey out stale values. Survives tab changes.
import { track } from './stats.js';
import { Emitter } from './emitter.js';
import { fc } from './fc.js';
import { FLAG } from '../shared/constants.js';
import { parseReceiverLine, loraToFields, crsfToFields, CrsfStream } from '../shared/groundlink.js';
import { GS_COMMANDS } from '../shared/lora.js';
import { fromHex, toHex } from '../shared/crsf.js';
import { buildCommandFrame, EVENT_CODES } from '../shared/prs3.js';

const now = () => performance.now();

class SerialLines {
  constructor(port, onLine, onBytes) {
    this.port = port;
    this.onLine = onLine;
    this.onBytes = onBytes;
  }
  async open(baudRate) {
    await this.port.open({ baudRate });
    this.writer = this.port.writable.getWriter();
    this.closed = false;
    this.#loop();
  }
  async #loop() {
    const dec = new TextDecoder();
    let text = '';
    while (!this.closed && this.port.readable) {
      const reader = this.port.readable.getReader();
      this.reader = reader;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (this.onBytes) this.onBytes(value);
          if (this.onLine) {
            text += dec.decode(value, { stream: true });
            let i;
            while ((i = text.indexOf('\n')) >= 0) {
              this.onLine(text.slice(0, i).replace(/\r$/, ''));
              text = text.slice(i + 1);
            }
            if (text.length > 4096) text = '';
          }
        }
      } catch {
        break;
      } finally {
        reader.releaseLock();
      }
    }
    this.onClose?.();
  }
  async write(s) {
    await this.writer.write(typeof s === 'string' ? new TextEncoder().encode(s) : s);
  }
  async close() {
    this.closed = true;
    try { await this.reader?.cancel(); } catch {}
    try { this.writer?.releaseLock(); } catch {}
    try { await this.port.close(); } catch {}
  }
}

function blankLink(kind) {
  return { kind, mode: null, packets: 0, errors: 0, lastAt: 0, rssi: null, snr: null, times: [], log: [] };
}

class GroundHub extends Emitter {
  constructor() {
    super();
    this.state = {};
    this.seen = {};      // field -> time
    this.src = {};       // field -> link kind
    this.links = { usb: blankLink('usb'), lora: blankLink('lora'), elrs: blankLink('elrs') };
    this.cmdSeq = 0;
    this.cmdLog = [];
    this.track = [];
    this.home = null;
    fc.on('telemetry', (t) => this.#fromUsb(t));
    fc.on('disconnected', () => this.#stopSim());
    setInterval(() => this.emit('tick'), 500);
  }

  // ---- ingest ---------------------------------------------------------------
  #ingest(kind, fields, meta = {}) {
    const t = now();
    const L = this.links[kind];
    L.packets++;
    L.lastAt = t;
    L.times.push(t);
    if (L.times.length > 60) L.times.shift();
    if (meta.rssi != null) L.rssi = meta.rssi;
    if (meta.snr != null) L.snr = meta.snr;
    const rank = { usb: 3, lora: 2, elrs: 1 };
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined || v === null || Number.isNaN(v)) continue;
      // A better link that is still fresh keeps the field (USB > LoRa > ELRS).
      const cur = this.src[k];
      if (cur && cur !== kind && rank[cur] > rank[kind] && t - this.seen[k] < 1500) continue;
      this.state[k] = v;
      this.seen[k] = t;
      this.src[k] = kind;
    }
    const s = this.state;
    if (fields.flags != null) {
      s.armed = !!(fields.flags & FLAG.ARMED);
      this.seen.armed = t;
      // USB telemetry has a RECORDING flag; the radio frames carry it in the status frame instead
      if (kind === 'usb') { s.recording = !!(fields.flags & FLAG.RECORDING); this.seen.recording = t; }
    }
    if (s.alt != null && (s.phase ?? 0) >= 2) s.maxAlt = Math.max(s.maxAlt ?? 0, s.alt);
    if (fields.lat != null && fields.lon != null && (fields.lat || fields.lon)) {
      if (!this.home && (s.phase ?? 0) <= 1) this.home = { lat: fields.lat, lon: fields.lon };
      const last = this.track[this.track.length - 1];
      if (!last || Math.abs(last[0] - fields.lat) > 2e-6 || Math.abs(last[1] - fields.lon) > 2e-6) {
        this.track.push([fields.lat, fields.lon]);
        if (this.track.length > 6000) this.track.splice(0, 1000);
      }
    }
    this.emit('update', s, kind);
  }

  #fromUsb(t) {
    if (fc.status?.home) this.home = fc.status.home;
    this.#ingest('usb', {
      ...t,
      armed: !!(t.flags & FLAG.ARMED),
      recording: !!(t.flags & FLAG.RECORDING),
      lat: t.fix >= 2 ? t.lat : undefined,
      lon: t.fix >= 2 ? t.lon : undefined,
    });
  }

  #fromLoraBytes(bytes, rssi, snr) {
    const L = this.links.lora;
    if (bytes[0] === 0xc8) return this.#fromLoraCrsf(bytes, rssi, snr);
    if (bytes[0] !== 0x50) return;
    const f = loraToFields(bytes);
    if (!f || !f.crcOk) {
      L.errors++;
      return;
    }
    delete f.crcOk;
    this.#ingest('lora', { ...f, loraRssi: rssi ?? undefined, loraSnr: snr ?? undefined }, { rssi, snr });
  }

  // PRS LoRa radios: each packet holds whole CRSF frames from the FC.
  #fromLoraCrsf(bytes, rssi, snr) {
    const frames = [];
    new CrsfStream((f) => frames.push(f)).push(bytes);
    if (!frames.length) { this.links.lora.errors++; return; }
    for (const frame of frames) {
      let f;
      try {
        f = crsfToFields(frame);
      } catch {
        this.links.lora.errors++;
        continue;
      }
      if (!f) continue;
      if (f.event) { this.#radioEvent('lora', f.event); continue; }
      this.#ingest('lora', { ...f, loraRssi: rssi ?? undefined, loraSnr: snr ?? undefined }, { rssi, snr });
    }
  }

  // "STAT rx=.. lost=.. crc=.. rssi=.. snr=.. age=.. up=.. loss=.." from the ground radio
  #loraStat(line) {
    const st = {};
    for (const m of line.matchAll(/(\w+)=(-?[\d.]+)/g)) st[m[1]] = Number(m[2]);
    this.links.lora.stat = st;
    this.emit('links');
  }

  #fromCrsf(frame) {
    let f;
    try {
      f = crsfToFields(frame);
    } catch {
      this.links.elrs.errors++;          // a frame we can't decode must never drop the link
      return;
    }
    if (!f) return;
    if (f.event) return this.#radioEvent('elrs', f.event);
    this.#ingest('elrs', f, f.rssi != null ? { rssi: f.rssi } : {});
  }

  // Event text from the Foxeer firmware over LoRa or ELRS. Each is sent ~3
  // times for reliability, so repeats (same seq) are dropped. Command ACK /
  // REFUSED events close out the matching entry in the command log.
  #radioEvent(kind, e) {
    const L = this.links[kind];
    if (L.lastEventSeq === e.seq && L.lastEventText === e.text) return;
    L.lastEventSeq = e.seq;
    L.lastEventText = e.text;
    L.log.push(e.text);
    if (L.log.length > 50) L.log.shift();
    if (e.code === 12 || e.code === 13) {
      const entry = this.cmdLog.find((c) => c.via === kind && c.elrsCmd === e.value && c.state === 'sent');
      if (entry) {
        entry.state = e.code === 12 ? 'ACK' : `refused: ${e.text.replace(/^CMD \d+ REFUSED: /, '')}`;
        this.emit('command', entry);
      }
    }
    this.emit('elrs-event', { ...e, kind, name: EVENT_CODES[e.code] });
  }

  // ---- links ------------------------------------------------------------------
  // The PRS LoRa ground radio talks at 460800 (USB-CDC receivers ignore the rate).
  async connectSerial(kind, baudRate = kind === 'lora' ? 460800 : 115200) {
    if (!('serial' in navigator)) throw new Error('Web Serial needs Chrome or Edge');
    const port = await navigator.serial.requestPort();
    await this.disconnect(kind);
    const L = this.links[kind];
    const io = kind === 'lora'
      ? new SerialLines(port, (line) => {
        if (line.startsWith('STAT ')) return this.#loraStat(line);
        const p = parseReceiverLine(line);
        if (p.comment) { L.log.push(p.comment); if (L.log.length > 50) L.log.shift(); return; }
        this.#fromLoraBytes(p.bytes, p.rssi, p.snr);
      })
      : new SerialLines(port, null, (bytes) => this.crsf.push(bytes));
    if (kind === 'elrs') this.crsf = new CrsfStream((f) => this.#fromCrsf(f));
    io.onClose = () => { if (L.io === io) { L.mode = null; L.io = null; this.emit('links'); } };
    await io.open(baudRate);
    L.io = io;
    L.mode = 'serial';
    L.label = port.getInfo?.().usbProductId ? `USB ${port.getInfo().usbVendorId.toString(16)}:${port.getInfo().usbProductId.toString(16)}` : 'Serial';
    this.emit('links');
    track('ground_connect', kind);
  }

  // Simulated radio links: read what the simulated FC actually transmitted.
  startSim(kind) {
    if (!fc.sim) throw new Error('Open the simulator first');
    const L = this.links[kind];
    L.mode = 'sim';
    L.label = 'Simulator';
    let lastHex = '';
    const counts = {};
    clearInterval(L.timer);
    L.timer = setInterval(async () => {
      let d;
      try { d = await fc.downlink(); } catch { return; }
      if (kind === 'lora' && d.lora.hex && d.lora.hex !== lastHex) {
        lastHex = d.lora.hex;
        // fake but plausible link quality: worse with distance from the pad
        const dist = this.state.alt ?? 0;
        this.#fromLoraBytes(fromHex(d.lora.hex), Math.round(-62 - dist / 25 + Math.random() * 3), +(9 - dist / 200).toFixed(1));
      }
      if (kind === 'elrs') {
        for (const [k, f] of Object.entries(d.crsf.frames)) {
          if (counts[k] === f.count) continue;
          counts[k] = f.count;
          this.#fromCrsf(fromHex(f.hex));
        }
      }
    }, 200);
    this.emit('links');
  }

  #stopSim() {
    for (const L of Object.values(this.links)) if (L.mode === 'sim') { clearInterval(L.timer); L.mode = null; }
    this.emit('links');
  }

  async disconnect(kind) {
    const L = this.links[kind];
    clearInterval(L.timer);
    if (L.io) await L.io.close();
    L.io = null;
    L.mode = null;
    this.emit('links');
  }

  linkUp(kind) {
    if (kind === 'usb') return fc.connected;
    const L = this.links[kind];
    return !!L.mode;
  }

  rate(kind) {
    const t = now();
    return this.links[kind].times.filter((x) => t - x < 5000).length / 5;
  }

  age(field) {
    return this.seen[field] ? now() - this.seen[field] : Infinity;
  }

  clearFlight() {
    this.track = [];
    this.home = null;
    delete this.state.maxAlt;
    this.emit('update', this.state, null);
  }

  // ---- uplink --------------------------------------------------------------------
  // USB wins when plugged in; then LoRa; then ELRS through the radio bridge.
  uplink() {
    if (fc.connected && !fc.sim) return 'usb';
    if (this.links.lora.mode) return 'lora';
    if (this.links.elrs.mode === 'serial') return 'elrs';
    if (fc.connected) return 'usb';
    return null;
  }

  // `label` overrides the log text (e.g. "DVR on" for a power output).
  async send(key, arg = 0, label = null) {
    const def = GS_COMMANDS.find((c) => c.key === key);
    if (!def) throw new Error('Unknown command');
    const via = this.uplink();
    if (!via) throw new Error('No uplink: connect the FC over USB, a LoRa receiver, or the radio (ELRS bridge)');
    if (via === 'elrs' && !def.elrs) throw new Error(`${def.label} is not available over ELRS`);
    if (via === 'lora' && this.links.lora.mode === 'sim' && def.lora === false) throw new Error(`${def.label} is not available over LoRa`);
    const entry = { at: Date.now(), label: label || def.label + (def.arg ? ` ${arg + 1}` : ''), via, seq: (this.cmdSeq = (this.cmdSeq + 1) & 0xff) };
    const radioArg = def.arg ? arg : def.elrs?.arg;   // commands with an argument pass it through
    if (via === 'elrs') {
      // CRSF MSP_WRITE frame; the radio bridge pushes it to the ELRS module and
      // the firmware answers with a CMD ACK / REFUSED event on the downlink.
      entry.elrsCmd = def.elrs.cmd;
      await this.links.elrs.io.write(buildCommandFrame({ cmd: def.elrs.cmd, arg: radioArg, seq: entry.seq }));
      entry.state = 'sent';
    } else if (via === 'lora' && this.links.lora.mode === 'serial') {
      // The ground radio repeats it in the rocket's listen windows until the
      // FC's ACK / REFUSED event comes back down.
      if (!def.elrs) throw new Error(`${def.label} is not available on this firmware`);
      entry.elrsCmd = def.elrs.cmd;
      const frame = buildCommandFrame({ cmd: def.elrs.cmd, arg: radioArg, seq: entry.seq });
      await this.links.lora.io.write(`TX:${toHex(frame).replace(/ /g, '')}\n`);
      entry.state = 'sent';
    } else {
      // USB, or the simulated LoRa link (which adds radio latency)
      if (via === 'lora') await new Promise((r) => setTimeout(r, 350));
      if (def.action) {
        const a = { ...def.action };
        if (def.key === 'output') { a.rail = arg & 0xff; a.state = arg & 0x100 ? 'on' : 'off'; }
        else if (def.arg) a.profile = arg;
        const r = await fc.command(a.cmd, a);
        entry.state = r.ok === false ? `refused: ${r.msg}` : 'done';
      } else entry.state = 'pong';
    }
    this.cmdLog.unshift(entry);
    if (this.cmdLog.length > 30) this.cmdLog.pop();
    this.emit('command', entry);
    return entry;
  }
}

export const gs = new GroundHub();
