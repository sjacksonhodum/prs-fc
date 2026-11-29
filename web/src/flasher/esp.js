// Heltec WiFi LoRa 32 V3 (ESP32-S3) flashing over Web Serial, and the PRS LoRa
// radios' settings console (lora/src/common/settings.h).
import { loraAirtimeMs } from '../shared/lora.js';

export const RADIO_BAUD = 460800;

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
  const transport = new Transport(port, false);
  const terminal = { clean() {}, writeLine: (s) => log(s), write: (s) => log(s) };
  const loader = new ESPLoader({ transport, baudrate: 921600, romBaudrate: 115200, terminal });
  try {
    progress('Connecting', null);
    const chip = await loader.main();
    log(`Connected to ${chip}`);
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
  } finally {
    try { await transport.disconnect(); } catch {}
  }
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

export class RadioConsole {
  constructor(port, onLine) {
    this.port = port;
    this.onLine = onLine;
    this.waiters = [];
  }
  async open() {
    await this.port.open({ baudRate: RADIO_BAUD });
    // Release DTR/RTS so the auto-reset circuit leaves the ESP32 running.
    try { await this.port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch {}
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
          text += dec.decode(value, { stream: true });
          let i;
          while ((i = text.indexOf('\n')) >= 0) {
            const line = text.slice(0, i).replace(/\r$/, '');
            text = text.slice(i + 1);
            this.onLine?.(line);
            this.waiters = this.waiters.filter((w) => !w(line));
          }
          if (text.length > 4096) text = '';
        }
      } catch {
        break;
      } finally {
        reader.releaseLock();
      }
    }
  }
  async send(s) {
    await this.writer.write(new TextEncoder().encode(s));
  }
  // Send a line and wait for a reply line that `match` accepts.
  request(s, match, timeoutMs = 2500) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiters = this.waiters.filter((w) => w !== fn); reject(new Error('No reply from the radio')); }, timeoutMs);
      const fn = (line) => {
        const r = match(line);
        if (r == null) return false;
        clearTimeout(t);
        resolve(r);
        return true;
      };
      this.waiters.push(fn);
      this.send(s).catch(reject);
    });
  }
  async readCfg() {
    return this.request('CFG?\n', parseCfg);
  }
  async applyCfg(s) {
    const r = await this.request(cfgLine(s), (l) => (/^#\s*CFG OK/.test(l) ? true : /^#\s*CFG ERR\s*(.*)/.test(l) ? l.replace(/^#\s*CFG ERR\s*/, '') : null));
    if (r !== true) throw new Error(r);
    return this.readCfg();
  }
  async close() {
    this.closed = true;
    try { await this.reader?.cancel(); } catch {}
    try { this.writer?.releaseLock(); } catch {}
    try { await this.port.close(); } catch {}
  }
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
