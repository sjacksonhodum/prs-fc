// Configurator-side FC client: request/response over MSP v2, telemetry
// stream, config cache with per-section dirty tracking, event log.
import { Emitter } from './emitter.js';
import { track } from './stats.js';
import { FrameParser, encodeFrame, DIR_ERROR, encodeJSON, decodeJSON, encodeText, decodeText } from '../shared/msp.js';
import { CMD, registerBoard } from '../shared/constants.js';
import { decodeTelemetry } from '../shared/telemetry.js';
import { getPath, setPath, mergeConfig } from '../shared/defaults.js';

// The Foxeer H743 firmware reports only the settings it really has; every other
// field comes from the configurator defaults for that board.
const withDefaults = (remote) => mergeConfig(remote);

const HISTORY = 6000;

export class FcClient extends Emitter {
  constructor() {
    super();
    this.transport = null;
    this.connected = false;
    this.info = null;
    this.telemetry = null;
    this.status = null;
    this.config = null;
    this.remote = null; // last config known to be on the FC
    this.dirty = new Set();
    this.events = [];
    this.history = { t: [], alt: [], vspeed: [], acc: [], lat: [], lon: [], phase: [] };
    this.stats = { rx: 0, errors: 0, rate: 0 };
    this.#pending = new Map();
  }

  #pending;
  #borrow = null;
  #bridgeMs = 0;
  #queue = Promise.resolve();
  #rateCount = 0;
  #timers = [];

  get sim() {
    return this.transport?.kind === 'sim';
  }

  // Foxeer firmware: settings are compiled in, except `writableSections`.
  canWrite(section) {
    return !this.readOnly || (this.info?.writableSections || []).includes(section);
  }

  get readOnly() {
    return this.info?.configWritable === false;
  }

  async connect(transport) {
    this.transport = transport;
    this.parser = new FrameParser((f) => this.#onFrame(f));
    transport.onData((b) => (this.#borrow ? this.#borrow(b) : this.parser.push(b)));
    transport.onClose(() => this.#onClosed());
    await transport.open();
    this.emit('connecting');
    try {
      this.info = await this.request(CMD.FC_INFO, null, { json: true, timeout: 2500, retries: 2 });
    } catch (e) {
      await transport.close();
      throw new Error('No response from flight controller. Is it running PRS-FC firmware?');
    }
    const raw = await this.request(CMD.CONFIG_GET, encodeText(''), { json: true });
    // Generic firmware: the board's UARTs and pads come from its pin map.
    if (this.info.generic) registerBoard(this.info.board, raw.board?.pins);
    this.config = withDefaults(raw);
    this.remote = structuredClone(this.config);
    this.dirty.clear();
    this.events = [];
    for (const k of Object.keys(this.history)) this.history[k] = [];
    this.connected = true;
    await this.request(CMD.STREAM_SET, new Uint8Array([30, 0]));
    this.#timers.push(setInterval(() => this.refreshStatus(), 500));
    this.#timers.push(setInterval(() => {
      this.stats.rate = this.#rateCount;
      this.#rateCount = 0;
      this.stats.errors = this.parser.errors;
      this.emit('stats', this.stats);
    }, 1000));
    this.refreshStatus();
    this.emit('connected', this.info);
  }

  // Live telemetry stream on/off (paused while a big transfer shares the USB link).
  setStream(on) {
    return this.request(CMD.STREAM_SET, new Uint8Array([on ? 30 : 0, 0]), { timeout: 500 }).catch(() => {});
  }

  // USB bridge to the rocket radio: the FC passes bytes straight through (fast).
  // While bridged, incoming bytes go to onBytes and MSP requests are refused.
  async radioBridge(onBytes) {
    await this.request(CMD.RADIO_BRIDGE, new Uint8Array(0), { timeout: 1500 });
    this.#borrow = onBytes;
    this.#bridgeMs = Date.now();
  }
  // The FC leaves bridge mode after 30 s without USB bytes.
  get bridged() {
    if (this.#borrow && Date.now() - this.#bridgeMs > 28000) {
      this.#borrow = null;
      this.parser = new FrameParser((f) => this.#onFrame(f));
    }
    return !!this.#borrow;
  }
  writeRaw(bytes) { this.#bridgeMs = Date.now(); return this.transport.write(bytes); }
  // The link went quiet: if the FC dropped out of bridge mode it answers MSP
  // again, so ask for the bridge once more. (Still bridged, the request just
  // reaches the radio as a junk line it ignores, and times out.)
  async reBridge() {
    const cb = this.#borrow;
    if (!cb) return false;
    this.#borrow = null;
    this.parser = new FrameParser((f) => this.#onFrame(f));
    try {
      await this.radioBridge(cb);
      return true;
    } catch {
      this.#borrow = cb;
      this.#bridgeMs = Date.now();
      return false;
    }
  }
  async endRadioBridge() {
    if (!this.#borrow) return;
    try { await this.transport?.write(new TextEncoder().encode('\n@@PRS-BRIDGE-END@@\n')); } catch {}
    await new Promise((r) => setTimeout(r, 200));
    this.#borrow = null;
    this.parser = new FrameParser((f) => this.#onFrame(f));
  }

  // Rocket LoRa radio through the FC (bench only): write bytes, get what it sent back.
  radioPassthrough(bytes = new Uint8Array(0)) {
    return this.request(CMD.RADIO_PT, bytes, { timeout: 2500 });
  }

  async disconnect() {
    if (!this.transport) return;
    try { await this.request(CMD.STREAM_SET, new Uint8Array([0, 0]), { timeout: 300 }); } catch {}
    await this.transport.close();
  }

  #onClosed() {
    const wasDfu = this.transport?.rebootDfu;
    this.#timers.forEach(clearInterval);
    this.#timers = [];
    for (const list of this.#pending.values()) for (const p of list) p.reject(new Error('Disconnected'));
    this.#pending.clear();
    this.connected = false;
    this.transport = null;
    this.emit('disconnected', { dfu: wasDfu });
  }

  #onFrame({ dir, cmd, payload }) {
    this.stats.rx++;
    if (cmd === CMD.TELEMETRY && !this.#pending.get(cmd)?.length) {
      this.#rateCount++;
      const t = decodeTelemetry(payload);
      this.telemetry = t;
      this.#record(t);
      this.emit('telemetry', t);
      return;
    }
    if (cmd === CMD.EVENT) {
      const ev = decodeJSON(payload);
      ev.wall = Date.now();
      this.events.push(ev);
      if (this.events.length > 500) this.events.shift();
      this.emit('event', ev);
      return;
    }
    const list = this.#pending.get(cmd);
    if (!list?.length) return;
    const p = list.shift();
    clearTimeout(p.timer);
    if (dir === DIR_ERROR) p.reject(new Error(decodeText(payload) || 'FC error'));
    else p.resolve(payload);
  }

  #record(t) {
    const h = this.history;
    h.t.push(t.t);
    h.alt.push(t.alt);
    h.vspeed.push(t.vspeed);
    h.acc.push(Math.hypot(...t.acc));
    h.lat.push(t.lat);
    h.lon.push(t.lon);
    h.phase.push(t.phase);
    if (h.t.length > HISTORY) for (const k of Object.keys(h)) h[k].splice(0, h[k].length - HISTORY);
  }

  request(cmd, payload = null, { json = false, timeout = 1500, retries = 0 } = {}) {
    const run = () =>
      new Promise((resolve, reject) => {
        if (!this.transport) return reject(new Error('Not connected'));
        if (this.bridged) return reject(new Error('Busy: the USB link is bridged to the rocket radio'));
        const entry = { resolve, reject };
        entry.timer = setTimeout(() => {
          const list = this.#pending.get(cmd) || [];
          const i = list.indexOf(entry);
          if (i >= 0) list.splice(i, 1);
          reject(new Error(`Timeout waiting for 0x${cmd.toString(16)}`));
        }, timeout);
        if (!this.#pending.has(cmd)) this.#pending.set(cmd, []);
        this.#pending.get(cmd).push(entry);
        this.transport.write(encodeFrame(cmd, payload || new Uint8Array(0))).catch(reject);
      });
    const attempt = async (n) => {
      try {
        const res = await run();
        return json ? decodeJSON(res) : res;
      } catch (e) {
        if (n > 0 && /Timeout/.test(e.message)) return attempt(n - 1);
        throw e;
      }
    };
    return attempt(retries);
  }

  async refreshStatus() {
    if (!this.transport) return;
    try {
      this.status = await this.request(CMD.STATUS, null, { json: true, timeout: 1000 });
      this.emit('status', this.status);
    } catch {}
  }

  command(cmd, args = {}) {
    if (!this.sim) track('feature', `cmd:${cmd}`);
    return this.request(CMD.COMMAND, encodeJSON({ cmd, ...args }), { json: true });
  }

  simControl(action, args = {}) {
    return this.request(CMD.SIM, encodeJSON({ action, ...args }), { json: true });
  }

  cli(line) {
    track('feature', 'cli');
    return this.request(CMD.CLI, encodeText(line), { timeout: 3000 }).then(decodeText);
  }

  downlink() {
    return this.request(CMD.DOWNLINK, null, { json: true, timeout: 1000 });
  }

  satellites() {
    return this.request(CMD.GPS_SV, null, { json: true });
  }

  // ---- config --------------------------------------------------------------

  get(path) {
    return getPath(this.config, path);
  }

  set(path, value) {
    setPath(this.config, path, value);
    const section = path.split('.')[0];
    if (JSON.stringify(this.config[section]) === JSON.stringify(this.remote[section])) this.dirty.delete(section);
    else this.dirty.add(section);
    this.emit('config', { path, value, section });
    this.emit('dirty', this.dirty);
  }

  replaceSection(section, data) {
    this.set(section, data);
  }

  revert() {
    for (const s of this.dirty) this.config[s] = structuredClone(this.remote[s]);
    this.dirty.clear();
    this.emit('dirty', this.dirty);
    this.emit('config-reset');
  }

  async save() {
    const sections = [...this.dirty].filter((s) => this.canWrite(s));
    track('feature', 'save');
    if (!sections.length) throw new Error('This firmware\'s settings are compiled in: edit firmware/include/config.h and reflash');
    for (const section of sections) {
      // Partly writable firmware: send only the keys it takes (keeps requests small).
      const keys = this.info?.writableKeys?.[section];
      const data = keys ? Object.fromEntries(keys.map((k) => [k, this.config[section][k]])) : this.config[section];
      await this.request(CMD.CONFIG_SET, encodeJSON({ section, data }), { json: true });
    }
    const saved = await this.request(CMD.CONFIG_SAVE, null, { json: true });
    this.rebootRequired = !!saved?.reboot;
    // Read back what the board kept (it fixes pins, trims names), so the UI shows the truth.
    const back = await this.request(CMD.CONFIG_GET, encodeText(''), { json: true });
    const merged = withDefaults(back);
    for (const section of sections) {
      this.config[section] = merged[section];
      this.remote[section] = structuredClone(merged[section]);
      this.dirty.delete(section);
    }
    if (this.dirty.size) { this.emit('dirty', this.dirty); this.emit('saved'); this.emit('config-reset'); return { reboot: this.rebootRequired }; }
    this.dirty.clear();
    this.emit('dirty', this.dirty);
    this.emit('saved');
    return { reboot: this.rebootRequired };
  }

  // Save one section even if nothing changed here (e.g. the first time the
  // OSD layouts go to a board that has never had them).
  async saveSection(section) {
    this.dirty.add(section);
    return this.save();
  }

  async reloadConfig() {
    const raw = await this.request(CMD.CONFIG_GET, encodeText(''), { json: true });
    // Generic firmware: the board's UARTs and pads come from its pin map.
    if (this.info.generic) registerBoard(this.info.board, raw.board?.pins);
    this.config = withDefaults(raw);
    this.remote = structuredClone(this.config);
    this.dirty.clear();
    this.emit('dirty', this.dirty);
    this.emit('config-reset');
  }

  async restoreDefaults() {
    await this.request(CMD.CONFIG_DEFAULTS, null, { json: true });
    await this.reloadConfig();
  }

  async importConfig(obj) {
    for (const [section, data] of Object.entries(obj)) {
      if (!(section in this.config)) continue;
      await this.request(CMD.CONFIG_SET, encodeJSON({ section, data }), { json: true });
    }
    await this.request(CMD.CONFIG_SAVE, null, { json: true });
    await this.reloadConfig();
  }

  // ---- logs ----------------------------------------------------------------

  listLogs() {
    return this.request(CMD.LOG_LIST, null, { json: true });
  }

  async readLog(id, size, onProgress = () => {}) {
    const out = new Uint8Array(size);
    // 2 KB per request: half the FC's USB queue, so a reply never waits on the host
    const chunk = 2048;
    for (let off = 0; off < size; ) {
      const p = new Uint8Array(8);
      const dv = new DataView(p.buffer);
      dv.setUint16(0, id, true);
      dv.setUint32(2, off, true);
      dv.setUint16(6, Math.min(chunk, size - off), true);
      const data = await this.request(CMD.LOG_READ, p, { timeout: 3000, retries: 4 });
      if (!data.length) break;
      out.set(data, off);
      off += data.length;
      onProgress(off / size);
    }
    return out;
  }

  eraseLog(id) {
    return this.request(CMD.LOG_ERASE, new Uint8Array([id & 0xff, id >> 8]), { json: true, timeout: 5000 });
  }

  async writeFont(glyphBytes, onProgress = () => {}) {
    // glyphBytes: array of 256 Uint8Array(54). The MAX7456 needs ~12 ms per NVM write.
    for (let code = 0; code < 256; code++) {
      const p = new Uint8Array(55);
      p[0] = code;
      p.set(glyphBytes[code], 1);
      await this.request(CMD.OSD_FONT_WRITE, p, { timeout: 2000, retries: 1 });
      onProgress((code + 1) / 256);
    }
  }

  reboot(dfu = false) {
    return this.request(CMD.REBOOT, new Uint8Array([dfu ? 1 : 0]), { timeout: 800 }).catch(() => {});
  }
}

export const fc = new FcClient();
