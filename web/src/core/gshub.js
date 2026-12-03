// Ground-station hub: every way of hearing the rocket, merged into one state.
//
//   usb   - the FC itself over USB (bench / pad), full telemetry
//   lora  - the PRS LoRa ground radio (Heltec V3, lora/) on its own USB
//           serial port: the main link. Carries the FC's full telemetry
//           frames down and every radio command up
//   mavlink - MAVLink 2 over a serial port: an ExpressLRS TX module or
//           backpack in MAVLink mode, a SiK / RFD900 radio, or a USB-serial
//           adapter. Telemetry down, COMMAND_LONG up with COMMAND_ACK back
//
// Each field remembers when it last changed and which link it came from, so
// widgets can show age and grey out stale values. Survives tab changes.
import { track } from './stats.js';
import { Emitter } from './emitter.js';
import { fc } from './fc.js';
import { FLAG } from '../shared/constants.js';
import { parseReceiverLine, loraToFields, crsfToFields, CrsfStream } from '../shared/groundlink.js';
import { GS_COMMANDS } from '../shared/lora.js';
import { fromHex, toHex } from '../shared/hex.js';
import { buildCommandFrame, EVENT_CODES } from '../shared/prs3.js';
import { MavParser, MAV_RESULT } from '../shared/mavlink.js';
import { mavToFields, mavCommand, commandLong, gcsHeartbeat, simMavFrames } from '../shared/mavrocket.js';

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
    this.links = { usb: blankLink('usb'), lora: blankLink('lora'), mavlink: blankLink('mavlink') };
    this.mavSeq = 0;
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
    const rank = { usb: 3, lora: 2, mavlink: 1 };
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined || v === null || Number.isNaN(v)) continue;
      // A better link that is still fresh keeps the field (USB > LoRa > MAVLink).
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

  #fromMav(msg) {
    const L = this.links.mavlink;
    const r = mavToFields(msg);
    if (!r) return;
    if (r.radio) {
      L.rssi = r.radio.rssi;
      L.radio = r.radio;
      this.emit('links');
      return;
    }
    if (r.ack) {
      const entry = this.cmdLog.find((c) => c.via === 'mavlink' && c.mavCmd === r.ack.command && c.state === 'sent');
      if (entry) {
        clearInterval(entry.retry);
        entry.state = r.ack.result === 0 ? 'ACK' : `refused: ${MAV_RESULT[r.ack.result] || r.ack.result}`;
        this.emit('command', entry);
      }
      return;
    }
    if (r.event) {
      const L2 = this.links.mavlink;
      L2.log.push(r.event.text);
      if (L2.log.length > 50) L2.log.shift();
      this.emit('radio-event', { ...r.event, kind: 'mavlink' });
      return;
    }
    this.#ingest('mavlink', r.fields);
  }

  // Event text from the Foxeer firmware over LoRa. Each is sent ~3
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
      const entry = this.cmdLog.find((c) => c.via === kind && c.radioCmd === e.value && c.state === 'sent');
      if (entry) {
        entry.state = e.code === 12 ? 'ACK' : `refused: ${e.text.replace(/^CMD \d+ REFUSED: /, '')}`;
        this.emit('command', entry);
      }
    }
    this.emit('radio-event', { ...e, kind, name: EVENT_CODES[e.code] });
  }

  // ---- links ------------------------------------------------------------------
  // The PRS LoRa ground radio talks at 460800 (USB-CDC receivers ignore the rate).
  // ELRS MAVLink mode uses 460800; SiK radios default to 57600.
  async connectSerial(kind, baudRate = 460800) {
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
      : new SerialLines(port, null, (bytes) => this.mav.push(bytes));
    if (kind === 'mavlink') {
      this.mav = new MavParser((m) => this.#fromMav(m));
      clearInterval(L.hb);
      L.hb = setInterval(() => L.io?.write(gcsHeartbeat(this.mavSeq++)).catch(() => {}), 1000);
    }
    io.onClose = () => { if (L.io === io) { clearInterval(L.hb); L.mode = null; L.io = null; this.emit('links'); } };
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
    }, 200);
    if (kind === 'mavlink') {
      // The simulated FC's telemetry, sent through the MAVLink encoder and parser.
      clearInterval(L.timer);
      const seq = { n: 0 };
      const parser = new MavParser((m) => this.#fromMav(m));
      const events = [];
      this.simUnsub?.();
      this.simUnsub = fc.on('event', (e) => events.push(e.msg));
      L.timer = setInterval(() => {
        const t = fc.telemetry;
        if (!t) return;
        for (const f of simMavFrames(t, seq, events.splice(0))) parser.push(f);
      }, 200);
    }
    this.emit('links');
  }

  #stopSim() {
    for (const L of Object.values(this.links)) if (L.mode === 'sim') { clearInterval(L.timer); L.mode = null; }
    this.simUnsub?.();
    this.simUnsub = null;
    this.emit('links');
  }

  async disconnect(kind) {
    const L = this.links[kind];
    clearInterval(L.timer);
    clearInterval(L.hb);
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
  // USB wins when plugged in; then LoRa; then MAVLink.
  uplink() {
    if (fc.connected && !fc.sim) return 'usb';
    if (this.links.lora.mode) return 'lora';
    if (this.links.mavlink.mode === 'serial') return 'mavlink';
    if (fc.connected) return 'usb';
    return null;
  }

  // `label` overrides the log text (e.g. "DVR on" for a power output).
  async send(key, arg = 0, label = null) {
    const def = GS_COMMANDS.find((c) => c.key === key);
    if (!def) throw new Error('Unknown command');
    const via = this.uplink();
    if (!via) throw new Error('No uplink: connect the FC over USB, the LoRa ground radio, or a MAVLink radio');
    const mav = via === 'mavlink' ? mavCommand(def, arg) : null;
    if (via === 'mavlink' && !mav) throw new Error(`${def.label} is not available over MAVLink`);
    if (via === 'lora' && this.links.lora.mode === 'sim' && def.lora === false) throw new Error(`${def.label} is not available over LoRa`);
    const entry = { at: Date.now(), label: label || def.label + (def.arg ? ` ${arg + 1}` : ''), via, seq: (this.cmdSeq = (this.cmdSeq + 1) & 0xff) };
    const radioArg = def.arg ? arg : def.radio?.arg;   // commands with an argument pass it through
    if (via === 'mavlink') {
      // COMMAND_LONG, resent with confirmation+1 until the COMMAND_ACK arrives.
      const io = this.links.mavlink.io;
      entry.mavCmd = mav.command;
      let tries = 0;
      await io.write(commandLong(mav, { seq: this.mavSeq++ }));
      entry.state = 'sent';
      entry.retry = setInterval(() => {
        if (entry.state !== 'sent') return clearInterval(entry.retry);
        if (++tries > 3) { clearInterval(entry.retry); entry.state = 'no answer'; this.emit('command', entry); return; }
        io.write(commandLong(mav, { seq: this.mavSeq++, confirmation: tries })).catch(() => {});
      }, 1500);
    } else if (via === 'lora' && this.links.lora.mode === 'serial') {
      // The ground radio repeats it in the rocket's listen windows until the
      // FC's ACK / REFUSED event comes back down.
      if (!def.radio) throw new Error(`${def.label} is not available on this firmware`);
      entry.radioCmd = def.radio.cmd;
      const frame = buildCommandFrame({ cmd: def.radio.cmd, arg: radioArg, seq: entry.seq });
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
