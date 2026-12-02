// Heltec WiFi LoRa 32 V3 (ESP32-S3) flashing over Web Serial, and the PRS LoRa
// radios' settings console (lora/src/common/settings.h).
import { loraAirtimeMs } from '../shared/lora.js';

export const RADIO_BAUD = 460800;          // ground radio USB
export const ROCKET_RADIO_BAUD = 230400;   // rocket radio USB = its FC link speed (it may share those pins with the FC)

// Built images (lora/version.py) are merged: bootloader at 0x0, partition
// table at 0x8000, app at 0x10000. A plain app image goes to 0x10000.
export function espImageLayout(data) {
  if (data.length < 0x1000 || data[0] !== 0xe9) throw new Error('Not an ESP32 image (expected 0xE9 at the start)');
  const merged = data.length > 0x8002 && data[0x8000] === 0xaa && data[0x8001] === 0x50;
  return { address: merged ? 0 : 0x10000, merged };
}

export async function flashEsp(port, data, { eraseAll = false, log = () => {}, progress = () => {} } = {}) {
  const { ESPLoader, Transport } = await import('esptool-js');
  const { address, merged } = espImageLayout(data);
  // A marginal USB supply (e.g. the Heltec also powering the FC through its
  // 5V pin) drops out at high speed: retry slower before giving up.
  const speeds = [921600, 460800, 115200];
  let lastErr;
  for (const baudrate of speeds) {
    const transport = new Transport(port, false);
    const terminal = { clean() {}, writeLine: (s) => log(s), write: (s) => log(s) };
    const loader = new ESPLoader({ transport, baudrate, romBaudrate: 115200, terminal });
    try {
      progress('Connecting', null);
      const chip = await loader.main();
      log(`Connected to ${chip} at ${baudrate} baud`);
      if (!/ESP32-S3/i.test(chip)) log(`Warning: expected an ESP32-S3 (Heltec V3), found ${chip}`);
      log(`Writing ${merged ? 'full image' : 'app image'} at 0x${address.toString(16)}`);
      await loader.writeFlash({
        fileArray: [{ data, address }],
        flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep',
        eraseAll, compress: true,
        reportProgress: (_i, written, total) => progress('Writing', written / total),
      });
      log('Resetting the board');
      await loader.after('hard_reset');
      return;
    } catch (e) {
      lastErr = e;
      log(`Failed at ${baudrate} baud: ${e.message}`);
    } finally {
      try { await transport.disconnect(); } catch {}
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${lastErr?.message || 'flash failed'}. If the Heltec is wired to the FC, take its 5V wire off (TX/RX can stay) and try again: over USB it would otherwise try to power the whole FC`);
}

// ---- settings console ----------------------------------------------------------
export function parseCfg(line) {
  const m = line.match(/^#\s*CFG\s+(f=.*)$/);
  if (!m) return null;
  const o = {};
  for (const [, k, v] of m[1].matchAll(/(\w+)=(\S+)/g)) o[k] = v;
  return { freqMHz: +o.f, sf: +o.sf, bwKHz: +o.bw, cr: +o.cr, powerDbm: +o.p, net: +o.net, role: o.role, fw: o.fw };
}

export function cfgLine(s) {
  return `CFG f=${Number(s.freqMHz).toFixed(3)} sf=${s.sf} bw=${s.bwKHz} cr=${s.cr} p=${s.powerDbm} net=${s.net}\n`;
}

// Two ways to reach a radio's console: its own USB port, or (rocket radio,
// installed) through the flight computer's USB with MSP RADIO_PT.
export class SerialRadioTransport {
  constructor(port, baudRate = RADIO_BAUD) { this.port = port; this.baudRate = baudRate; this.label = 'Heltec USB'; }
  async open(onBytes) {
    await this.port.open({ baudRate: this.baudRate });
    // Release DTR/RTS so the auto-reset circuit leaves the ESP32 running.
    try { await this.port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch {}
    this.writer = this.port.writable.getWriter();
    this.closed = false;
    (async () => {
      while (!this.closed && this.port.readable) {
        const reader = this.port.readable.getReader();
        this.reader = reader;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            onBytes(value);
          }
        } catch {
          break;
        } finally {
          reader.releaseLock();
        }
      }
    })();
  }
  write(bytes) { return this.writer.write(bytes); }
  async close() {
    this.closed = true;
    try { await this.reader?.cancel(); } catch {}
    try { this.writer?.releaseLock(); } catch {}
    try { await this.port.close(); } catch {}
  }
}

// Fast path: the FC turns its USB into a plain serial link to the radio
// (firmware with MSP RADIO_BRIDGE), so lines flow with no per-request polling.
export class FcBridgeTransport {
  constructor(fc) { this.fc = fc; this.label = 'through the flight computer'; }
  async open(onBytes) {
    if (!this.fc.connected || this.fc.sim) throw new Error('Connect the flight computer over USB first');
    await this.fc.setStream?.(false);
    try {
      await this.fc.radioBridge(onBytes);
      this.onBytes = onBytes;
    } catch (e) {
      await this.fc.setStream?.(true);
      throw e;
    }
    this.closed = false;
  }
  recover() { return this.fc.reBridge?.(); }
  async write(bytes) {
    // Idle for 30 s (settings panel left open), the FC went back to normal: re-enter.
    if (!this.fc.bridged) await this.fc.radioBridge(this.onBytes);
    return this.fc.writeRaw(bytes);
  }
  async close() {
    if (this.closed !== false) return;
    this.closed = true;
    await this.fc.endRadioBridge();
    await this.fc.setStream?.(true);
  }
}

// Bridge if the FC firmware has it, otherwise the older (slow) passthrough.
export async function openFcRadio(fc, log = () => {}) {
  let con = new RadioConsole(new FcBridgeTransport(fc));
  try {
    await con.open();
    return con;
  } catch (e) {
    if (!/unsupported/i.test(e.message)) throw e;
    log('This FC firmware has no fast radio bridge: using the slow passthrough. Flash the flight computer with the latest PRS3 first for fast, reliable radio updates.');
    con = new RadioConsole(new FcRadioTransport(fc));
    await con.open();
    return con;
  }
}

export class FcRadioTransport {
  constructor(fc) { this.fc = fc; this.label = 'through the flight computer'; this.queue = []; }
  async open(onBytes, onError) {
    if (!this.fc.connected || this.fc.sim) throw new Error('Connect the flight computer over USB first');
    try {
      await this.fc.radioPassthrough();        // fails here if the firmware has no passthrough / not in LoRa mode
    } catch (e) {
      if (/unsupported/i.test(e.message)) throw new Error('The FC firmware is too old for radio passthrough. Flash the flight computer with the latest PRS3 release first');
      throw e;
    }
    this.closed = false;
    this.retries = 0;
    await this.fc.setStream?.(false);           // keep the USB link free for the radio
    (async () => {
      while (!this.closed) {
        const item = this.queue.shift();
        // A request the FC did not answer in time is sent again. Resending is
        // safe: the radio ignores a repeated OTAW chunk and answers it again.
        for (let attempt = 1; ; attempt++) {
          try {
            const back = await this.fc.radioPassthrough(item?.bytes);
            item?.resolve();
            if (back?.length) onBytes(back);
            break;
          } catch (e) {
            if (/timeout/i.test(e.message) && attempt < 4 && !this.closed) { this.retries++; continue; }
            item?.reject(e);
            onError?.(e);
            break;
          }
        }
        // Poll quickly while an answer is expected (just sent), slower when idle.
        if (!this.queue.length) await new Promise((r) => setTimeout(r, item ? 4 : this.fast > Date.now() ? 8 : 40));
        if (item) this.fast = Date.now() + 1500;
      }
    })();
  }
  write(bytes) {
    const parts = [];
    for (let i = 0; i < bytes.length; i += 1000) {
      parts.push(new Promise((resolve, reject) => this.queue.push({ bytes: bytes.subarray(i, i + 1000), resolve, reject })));
    }
    return Promise.all(parts);
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.fc.setStream?.(true);
  }
}

const ERR_RE = /^# (?:CFG|OTA) ERR\s*(.*)$/;

export class RadioConsole {
  constructor(transport, onLine) {
    this.transport = transport;
    this.onLine = onLine;
    this.waiters = [];
  }
  get label() { return this.transport.label; }
  async open() {
    const dec = new TextDecoder();
    let text = '';
    await this.transport.open((value) => {
      text += dec.decode(value, { stream: true });
      let i;
      while ((i = text.indexOf('\n')) >= 0) {
        let line = text.slice(0, i).replace(/\r$/, '');
        text = text.slice(i + 1);
        // Through the FC, stray telemetry bytes can sit in front of a reply.
        const k = line.indexOf('# ');
        if (k > 0) line = line.slice(k);
        this.onLine?.(line);
        this.waiters = this.waiters.filter((w) => !w(line));
      }
      if (text.length > 4096) text = '';
    }, (e) => { for (const w of this.waiters) w(null, e); this.waiters = []; });
  }
  send(s) {
    return this.transport.write(new TextEncoder().encode(s));
  }
  // Send a command and wait for a reply line that `match` accepts. "# CFG/OTA ERR" rejects.
  request(cmd, match, timeoutMs = 2500) {
    return new Promise((resolve, reject) => {
      const done = (fn, v) => { clearTimeout(t); fn(v); };
      const t = setTimeout(() => { this.waiters = this.waiters.filter((w) => w !== fn); reject(new Error('No reply from the radio')); }, timeoutMs);
      const fn = (line, err) => {
        if (err) { done(reject, err); return true; }
        const e = line.match(ERR_RE);
        if (e) { done(reject, new Error(e[1] || 'refused')); return true; }
        const r = match(line);
        if (r == null) return false;
        done(resolve, r);
        return true;
      };
      this.waiters.push(fn);
      // The leading newline ends any half line in front of us. Through the FC
      // that is telemetry the radio was getting until a moment ago, and the
      // radio drops a text line that has binary bytes in front of it.
      this.send(`\n@PRS ${cmd}\n`).catch((e) => done(reject, e));
    });
  }
  // Asks up to `tries` times: the first request after opening can be lost.
  async readCfg(tries = 3) {
    for (let i = 1; ; i++) {
      try {
        return await this.request('CFG?', parseCfg, 1500);
      } catch (e) {
        if (i >= tries || !/No reply/.test(e.message)) throw e;
      }
    }
  }
  async applyCfg(s) {
    await this.request(cfgLine(s).trim(), (l) => (/^#\s*CFG OK/.test(l) ? true : null));
    return this.readCfg();
  }
  // Firmware update of the running radio (app image, not the merged one).
  // One chunk per line, each acknowledged before the next. Chunk size adapts:
  // a lost or corrupted line halves it (a noisy wire gets short lines that
  // still make it), a run of clean ones grows it back. A line that gets no
  // answer is resent after a short wait instead of a long one.
  async ota(app, progress = () => {}) {
    await this.request(`OTA ${app.length}`, (l) => (/^# OTA READY/.test(l) ? true : null), 8000);
    const MIN = 96, MAX = 696;                 // 696 bytes = 928 base64 chars, the radio's line limit
    let size = 384, clean = 0, off = 0, misses = 0, probes = 0, restarts = 0, maxNow = MAX;
    this.otaStats = { chunks: 0, lost: 0, crc: 0, minSize: size };
    while (off < app.length) {
      const chunk = app.subarray(off, off + size);
      let b = '';
      for (const x of chunk) b += String.fromCharCode(x);
      const line = `OTAW ${off} ${crc32(chunk).toString(16)} ${btoa(b)}`;
      try {
        // Only an answer that moves past this offset counts: a late reply to
        // an earlier copy of a chunk still names the old offset.
        const next = await this.request(line, (l) => { const m = l.match(/^# OTA OK (\d+)/); return m && Number(m[1]) > off ? Number(m[1]) : null; }, 900);
        off = next;
        misses = 0;
        this.otaStats.chunks++;
        if (++clean >= 16 && size < maxNow) { size = Math.min(maxNow, size * 2); clean = 0; }
        progress(off / app.length);
      } catch (e) {
        const crc = /crc/.test(e.message);
        const lost = /No reply|timeout/i.test(e.message);
        const m = e.message.match(/expected offset (\d+)/);
        if (m) { off = Number(m[1]); continue; }          // the radio is somewhere else: go there
        if (/not started/.test(e.message) && restarts < 2) {
          // The radio restarted mid-update (the new image was not kept): start over.
          restarts++;
          this.otaStats.restarts = restarts;
          await this.request(`OTA ${app.length}`, (l) => (/^# OTA READY/.test(l) ? true : null), 8000);
          off = 0; misses = 0;
          progress(0);
          continue;
        }
        if (!crc && !lost) throw new Error(`${e.message} (at ${Math.round((off / app.length) * 100)}%)`);
        if (crc) this.otaStats.crc++; else this.otaStats.lost++;
        clean = 0;
        size = Math.max(MIN, size >> 1);
        this.otaStats.minSize = Math.min(this.otaStats.minSize, size);
        // A noisy wire: keep lines short (each one is less likely to be hit).
        const bad = this.otaStats.lost + this.otaStats.crc;
        if (bad > 8 && bad > this.otaStats.chunks / 20) maxNow = Math.min(maxNow, 192);
        if (++misses >= 12 && probes < 6) {
          // Long silence: is the radio still there and still in the update?
          probes++;
          if (await this.transport.recover?.()) this.otaStats.rebridged = (this.otaStats.rebridged || 0) + 1;
          let id = null;
          for (let k = 0; k < 4 && !id; k++) id = await this.request('ID?', (l) => (/PRS-LORA/.test(l) ? l : null), 1200).catch(() => null);
          if (id) { misses = 0; continue; }           // alive: carry on from here
        }
        if (misses >= 12) {
          throw new Error(`No reply from the radio after ${misses} tries (at ${Math.round((off / app.length) * 100)}%, ${off} of ${app.length} bytes; `
            + `${this.otaStats.lost} lines lost, ${this.otaStats.crc} corrupted so far)`);
        }
      }
    }
    await this.request('OTAEND', (l) => (/^# OTA DONE/.test(l) ? true : null), 20000);
  }
  async close() {
    for (const w of this.waiters) w(null, new Error('closed'));
    this.waiters = [];
    await this.transport.close();
  }
}

export function crc32(p) {
  let c = 0xffffffff;
  for (const b of p) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

// The app part of a merged image (what an over-the-air update writes).
export function espAppImage(data) {
  const { merged } = espImageLayout(data);
  const app = merged ? data.subarray(0x10000) : data;
  if (app[0] !== 0xe9) throw new Error('No app image at 0x10000');
  return app;
}

// ---- what a setting gets you ------------------------------------------------------
// Mirrors the radios: 180-byte packets, a listen window after every second one
// (lora/src/rocket/main.cpp budgetBps), 80% of that offered to the FC.
const SNR_LIMIT = { 5: -2.5, 6: -5, 7: -7.5, 8: -10, 9: -12.5, 10: -15, 11: -17.5, 12: -20 };
export function radioEstimate({ sf, bwKHz, cr, powerDbm, freqMHz }) {
  const lora = { sf, bwKHz, cr };
  const pkt = loraAirtimeMs(lora, 180);
  const win = loraAirtimeMs(lora, 67) + 25;
  const bps = (0.8 * 177 * 1000) / (pkt + win / 2 + 4);
  const fastHz = (bps * 0.75) / 47;                    // flight schedule: 3 fast (47 B) : 1 status (58 B)
  const sens = -174 + 10 * Math.log10(bwKHz * 1000) + 6 + SNR_LIMIT[sf];
  // line of sight, stock 0 dBi antennas, 20 dB margin for nulls / orientation / body
  const budget = powerDbm - sens - 20;
  const km = 10 ** ((budget - 20 * Math.log10(freqMHz) - 32.44) / 20);
  return { packetMs: pkt, bytesPerSec: bps, fastHz, sensDbm: sens, rangeKm: km };
}

export const RADIO_PRESETS = [
  { id: 'fast', label: 'Fast', sf: 7, bwKHz: 500, help: 'Most data, shortest range' },
  { id: 'balanced', label: 'Balanced', sf: 8, bwKHz: 500, help: 'Default: plenty of data, long range' },
  { id: 'long', label: 'Long range', sf: 9, bwKHz: 250, help: 'High flights' },
  { id: 'max', label: 'Max range', sf: 10, bwKHz: 250, help: 'Very high flights / recovery in rough terrain, slow updates' },
];
