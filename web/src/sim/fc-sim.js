// Simulated PRS-FC. Speaks the same MSP v2 protocol the real firmware will,
// and implements the onboard logic: flight phase detection, pyro, power
// rails, recording timeout, triggers, blackbox logging and the CLI.
import { FrameParser, encodeFrame, DIR_FROM_FC, DIR_ERROR, encodeJSON, decodeJSON, encodeText, decodeText } from '../shared/msp.js';
import { CMD, PHASES, PHASE, FLAG, SENSOR, RAIL_STATES, API_VERSION, BOARD_TARGETS } from '../shared/constants.js';
import { encodeTelemetry } from '../shared/telemetry.js';
import { makeDefaults, CONFIG_SECTIONS, flatten, getPath, setPath } from '../shared/defaults.js';
import { logFieldsFor, encodeHeader, encodeSample, encodeEvent, encodePhase } from '../shared/logformat.js';
import { tiltDeg } from '../shared/osd.js';
import { qRotate } from '../shared/quat.js';
import { Rocket, SITE, G, pressureAt, MOTORS } from './physics.js';
import { CRSF_FRAMES, buildCrsf, toHex } from '../shared/crsf.js';
import { buildLora, loraAirtimeMs } from '../shared/lora.js';
import { bytesToGlyph, fontChecksum, GLYPH_PX } from '../shared/osdfont.js';

const FW_VERSION = '0.1.0-sim';
const IN_FLIGHT = new Set([PHASE.BOOST, PHASE.COAST, PHASE.APOGEE, PHASE.DROGUE, PHASE.MAIN]);

const gauss = () => {
  let u = 0;
  let v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

export function mergeConfig(stored, target) {
  const base = makeDefaults(stored?.board?.target || target);
  if (!stored) return base;
  const merge = (a, b) => {
    if (Array.isArray(a) || Array.isArray(b)) return b !== undefined ? b : a;
    if (a && typeof a === 'object' && b && typeof b === 'object') {
      const out = { ...a };
      for (const k of Object.keys(b)) out[k] = merge(a[k], b[k]);
      return out;
    }
    return b !== undefined ? b : a;
  };
  return merge(base, stored);
}

export class FcSim {
  constructor({ send = () => {}, config = null, onPersist = () => {}, onReboot = () => {}, seedLogs = true, clock = () => Date.now() } = {}) {
    this.send = send;
    this.onPersist = onPersist;
    this.onReboot = onReboot;
    this.clock = clock;
    this.config = mergeConfig(config);
    this.saved = structuredClone(this.config);
    this.parser = new FrameParser((f) => this.#handle(f));
    this.rocket = new Rocket();
    this.simFlags = { gpsFail: false, rxFail: false, baroFail: false, magFail: false, imuFail: false, pyroOpen: 0 };
    this.logs = [];
    this.logNextId = 1;
    this.osdFont = Array.from({ length: 256 }, () => new Uint8Array(GLYPH_PX)); // NVM on the OSD chip: survives reboots
    this.osdFontWrites = 0;
    this.uid = 'PRS' + Math.random().toString(16).slice(2, 10).toUpperCase();
    this.boot();
    if (seedLogs) this.#seedSampleLog();
  }

  boot() {
    this.now = 0;
    this.streamHz = 0;
    this.nextTelem = 0;
    this.armed = false;
    this.phase = PHASE.SAFE;
    this.rocket.reset();
    this.groundP = pressureAt(SITE.elev);
    this.est = { alt: 0, vs: 0 };
    this.stats = { maxAlt: 0, maxVel: 0, maxAcc: 0 };
    this.tLaunch = 0;
    this.tArm = 0;
    this.detect = { launchMs: 0, apogeeMs: 0, landedMs: 0, phaseT: 0 };
    this.soc = 0.93;
    this.mah = 0;
    this.rails = new Array(8).fill(0);
    for (const r of this.config.power.rails) if (r.enabled) this.rails[r.id - 1] = RAIL_STATES.indexOf(r.boot);
    this.pyro = { cont: 0, fired: 0, pending: [] };
    this.#resetContinuity();
    this.rec = { on: false, tStart: 0, timeoutStart: null, warned: false };
    this.log = { active: false, cur: null, ring: [], lastSample: 0, stopAt: null };
    this.trig = { onceFired: new Set(), pending: [], level: {} };
    this.link = { lost: false, lostSince: 0 };
    this.gps = { fix: 0, sats: 0, lat: SITE.lat, lon: SITE.lon, alt: SITE.elev, speed: 0, course: 0, hdop: 99, next: 0, rateHz: this.config.gps.rateHz, hadFix: false };
    this.home = null;
    this.vtx = { pit: false, power: this.config.vtx.power }; // pit-at-boot is a program
    this.buzzer = 'off';
    this.systemIdle = false;
    this.osdMessage = null;
    this.ch = new Array(16).fill(1500);
    for (let i = 4; i < 16; i++) this.ch[i] = 1000;
    this.prevSwitch = {};
    this.s = { gyro: [0, 0, 0], acc: [0, 0, 1], mag: [0.22, 0, -0.42], pressure: this.groundP, baroTemp: 24, baroAlt: 0, vbat: 8.1, current: 0.2, rssi: -50, lq: 100, snr: 10 };
    this.cpu = 18;
    this.io = { out: new Array(8).fill(false), pulseUntil: {}, raw: new Array(8).fill(false), shown: new Array(8).fill(false), stretchUntil: new Array(8).fill(0), edges: new Array(8).fill(0), force: {} };
    for (const o of this.config.io.outputs) if (o.enabled) this.io.out[o.id - 1] = o.boot === 'on';
    this.dvr = { believed: false, actual: false, pulseUntil: 0, nextAllowed: 0, pending: null, verifyAt: 0, mismatch: false };
    this.ledOverrides = [];
    this.osdProfile = null;
    this.osdOverride = null;
    this.servo = { out: new Array(8).fill(0), test: {}, hold: {}, fired: new Set(), sweep: {} };
    this.downlink = { crsf: { frames: {}, next: 0, rr: 0 }, lora: { count: 0, next: 0, seq: 0, hex: '', times: [], last: 0 } };
    this.eventQueue = [];
    this.emit('boot', {}, 'System booted');
  }

  // ---- transport -------------------------------------------------------------

  receive(bytes) {
    this.parser.push(bytes);
  }

  #reply(cmd, payload) {
    this.send(encodeFrame(cmd, payload, DIR_FROM_FC));
  }

  #replyJSON(cmd, obj) {
    this.#reply(cmd, encodeJSON(obj));
  }

  #error(cmd, msg) {
    this.send(encodeFrame(cmd, encodeText(msg), DIR_ERROR));
  }

  #handle({ cmd, payload }) {
    try {
      switch (cmd) {
        case CMD.FC_INFO: {
          const t = BOARD_TARGETS[this.config.board.target];
          return this.#replyJSON(cmd, {
            name: this.config.board.name, fw: FW_VERSION, api: API_VERSION, board: this.config.board.target,
            boardLabel: t?.label, mcu: t?.mcu, uid: this.uid, build: '2026-11-27', sim: true,
          });
        }
        case CMD.STREAM_SET: {
          this.streamHz = payload.length >= 2 ? payload[0] | (payload[1] << 8) : 0;
          this.nextTelem = this.now;
          return this.#reply(cmd, new Uint8Array(0));
        }
        case CMD.TELEMETRY:
          return this.#reply(cmd, encodeTelemetry(this.#telemetry()));
        case CMD.STATUS:
          return this.#replyJSON(cmd, this.#status());
        case CMD.DOWNLINK:
          return this.#replyJSON(cmd, this.#downlinkStatus());
        case CMD.GPS_SV:
          return this.#replyJSON(cmd, this.#satellites());
        case CMD.CONFIG_GET: {
          const section = decodeText(payload);
          return this.#replyJSON(cmd, section ? this.config[section] : this.config);
        }
        case CMD.CONFIG_SET: {
          const { section, data } = decodeJSON(payload);
          if (!CONFIG_SECTIONS.includes(section)) return this.#error(cmd, `unknown section ${section}`);
          this.config[section] = data;
          this.#onConfigChanged(section);
          return this.#replyJSON(cmd, { ok: true });
        }
        case CMD.CONFIG_SAVE:
          this.saved = structuredClone(this.config);
          this.onPersist(this.saved);
          this.emit('info', {}, 'Configuration saved to EEPROM');
          return this.#replyJSON(cmd, { ok: true });
        case CMD.CONFIG_DEFAULTS:
          this.config = makeDefaults(this.config.board.target);
          this.saved = structuredClone(this.config);
          this.onPersist(this.saved);
          this.emit('info', {}, 'Defaults restored');
          return this.#replyJSON(cmd, { ok: true });
        case CMD.COMMAND:
          return this.#replyJSON(cmd, this.command(decodeJSON(payload)));
        case CMD.LOG_LIST:
          return this.#replyJSON(cmd, this.#logList());
        case CMD.LOG_READ: {
          const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
          const id = dv.getUint16(0, true);
          const off = dv.getUint32(2, true);
          const len = Math.min(dv.getUint16(6, true), 8192);
          const log = this.logs.find((l) => l.id === id);
          if (!log) return this.#error(cmd, 'no such log');
          return this.#reply(cmd, log.data.subarray(off, off + len));
        }
        case CMD.LOG_ERASE: {
          const id = payload[0] | (payload[1] << 8);
          if (this.log.active) return this.#error(cmd, 'logging in progress');
          this.logs = id === 0xffff ? [] : this.logs.filter((l) => l.id !== id);
          this.emit('info', {}, id === 0xffff ? 'Flash erased' : `Log ${id} erased`);
          return this.#replyJSON(cmd, { ok: true });
        }
        case CMD.CLI:
          return this.#reply(cmd, encodeText(this.cli(decodeText(payload))));
        case CMD.REBOOT: {
          this.#reply(cmd, new Uint8Array(0));
          const dfu = payload[0] === 1;
          setTimeout(() => this.onReboot(dfu), 50);
          return;
        }
        case CMD.OSD_FONT_WRITE: {
          if (this.armed) return this.#error(cmd, 'disarm to write the OSD font');
          if (payload.length !== 55) return this.#error(cmd, 'expected 55 bytes');
          this.osdFont[payload[0]] = bytesToGlyph(payload.subarray(1));
          this.osdFontWrites++;
          return this.#reply(cmd, new Uint8Array(0));
        }
        case CMD.SIM:
          return this.#replyJSON(cmd, this.simControl(decodeJSON(payload)));
        default:
          return this.#error(cmd, 'unsupported');
      }
    } catch (e) {
      this.#error(cmd, String(e.message || e));
    }
  }

  #onConfigChanged(section) {
    if (section === 'power') {
      for (const r of this.config.power.rails) if (!r.enabled) this.rails[r.id - 1] = 0;
    }
    if (section === 'gps') this.gps.rateHz = this.config.gps.rateHz;
    if (section === 'recovery') this.#resetContinuity();
  }

  // ---- events & triggers ------------------------------------------------------

  emit(type, params = {}, msg = null, level = 'event') {
    const text = msg || type.replace(/_/g, ' ');
    const ev = { t: this.now, level, code: type, msg: text };
    this.servo?.fired.add(type);
    this.#reply(CMD.EVENT, encodeJSON(ev));
    if (this.log.active) this.#logWrite(encodeEvent(this.now, text));
    this.#onEventInternal(type, params);
    this.#evaluateTriggers(type, params);
  }

  #evaluateTriggers(type, params) {
    for (const trig of this.config.triggers) {
      if (!trig.enabled || trig.event.type !== type) continue;
      if (type === 'rail_change') {
        if (Number(trig.event.params.rail) !== params.rail || trig.event.params.state !== params.state) continue;
      }
      if ((type === 'pin_high' || type === 'pin_low') && Number(trig.event.params.input) !== params.input) continue;
      this.#fireTrigger(trig);
    }
  }

  #conditionsHold(trig) {
    const c = trig.conditions || {};
    if (c.phases?.length && !c.phases.includes(PHASES[this.phase])) return false;
    if (c.armed === 'armed' && !this.armed) return false;
    if (c.armed === 'disarmed' && this.armed) return false;
    return (c.all || []).every((x) => this.#condition(x));
  }

  #condition({ type, params: p = {} }) {
    switch (type) {
      case 'recording': return this.rec.on === (p.is === 'on');
      case 'logging': return this.log.active === (p.is === 'on');
      case 'dvr': return this.dvr.believed === (p.is === 'on');
      case 'gps_fix': return (this.gps.fix >= 3) === (p.is === 'on');
      case 'link': return !this.link.lost === (p.is === 'up');
      case 'system_idle': return this.systemIdle === (p.is === 'idle');
      case 'alt_above': return this.est.alt > p.alt;
      case 'alt_below': return this.est.alt < p.alt;
      case 'vbat_above': return this.s.vbat > p.volts;
      case 'pin': return this.#inputHigh(Number(p.input)) === (p.level === 'high');
      case 'rail': return RAIL_STATES[this.rails[Number(p.rail) - 1]] === p.state;
      default: return true;
    }
  }

  #fireTrigger(trig) {
    if (!this.#conditionsHold(trig)) return;
    if (trig.once && this.trig.onceFired.has(trig.id)) return;
    this.trig.onceFired.add(trig.id);
    this.#scheduleActions(trig, this.now + (trig.delayMs || 0));
  }

  // Split the action list at "wait" steps into timed segments.
  #scheduleActions(trig, at) {
    let seg = [];
    let first = true;
    for (const a of trig.actions) {
      if (a.type === 'wait') {
        this.trig.pending.push({ at, trig, actions: seg, first });
        first = false;
        seg = [];
        at += Number(a.params?.ms) || 0;
      } else seg.push(a);
    }
    this.trig.pending.push({ at, trig, actions: seg, first });
  }

  #levelTriggers() {
    for (const trig of this.config.triggers) {
      if (!trig.enabled) continue;
      const p = trig.event.params || {};
      let level;
      switch (trig.event.type) {
        case 'alt_above': level = this.phase >= PHASE.BOOST && this.est.alt > p.alt; break;
        case 'alt_below': level = this.phase >= PHASE.APOGEE && this.phase < PHASE.LANDED && this.est.alt < p.alt; break;
        case 'vbat_below': level = this.s.vbat > 1 && this.s.vbat < p.volts; break;
        case 'aux': { const v = this.ch[(p.channel || 6) - 1]; level = v >= p.min && v <= p.max; break; }
        case 'aux_off': {
          const v = this.ch[(p.channel || 6) - 1];
          level = !(v >= p.min && v <= p.max);
          if (!(trig.id in this.trig.level)) this.trig.level[trig.id] = level; // no spurious edge at boot
          break;
        }
        case 'every': {
          const last = this.trig.level[trig.id] ?? -Infinity;
          if (this.now - last >= (p.seconds || 10) * 1000 && this.#conditionsHold(trig)) {
            this.trig.level[trig.id] = this.now;
            this.#scheduleActions(trig, this.now + (trig.delayMs || 0));
          }
          continue;
        }
        default: continue;
      }
      const prev = this.trig.level[trig.id] ?? false;
      this.trig.level[trig.id] = level;
      if (level && !prev) {
        this.#reply(CMD.EVENT, encodeJSON({ t: this.now, level: 'event', code: trig.event.type, msg: `${trig.event.type.replace(/_/g, ' ')} (${trig.name})` }));
        this.#fireTrigger(trig);
      }
    }
  }

  #runPendingTriggers() {
    if (!this.trig.pending.length) return;
    const due = this.trig.pending.filter((p) => p.at <= this.now);
    if (!due.length) return;
    this.trig.pending = this.trig.pending.filter((p) => p.at > this.now);
    for (const { trig, actions, first } of due) {
      if (first !== false) {
        this.#reply(CMD.EVENT, encodeJSON({ t: this.now, level: 'trigger', code: 'trigger', msg: `Program: ${trig.name}` }));
        if (this.log.active) this.#logWrite(encodeEvent(this.now, `program ${trig.name}`));
      }
      for (const a of actions || trig.actions) this.#runAction(a);
    }
  }

  #runAction({ type, params = {} }) {
    switch (type) {
      case 'rail': return this.setRail(Number(params.rail), params.state, 'trigger');
      case 'rail_all': for (const r of this.config.power.rails) if (r.enabled) this.setRail(r.id, params.state, 'trigger'); return;
      case 'system_idle': return this.setSystemIdle(true);
      case 'system_wake': return this.setSystemIdle(false);
      case 'record': return params.state === 'start' ? this.startRecording('trigger') : this.stopRecording('trigger');
      case 'log': return params.state === 'start' ? this.startLog('trigger') : this.stopLog('trigger');
      case 'log_marker': if (this.log.active) this.#logWrite(encodeEvent(this.now, `marker ${params.text}`)); return;
      case 'vtx': this.vtx.pit = params.mode === 'pit'; return this.emit('info', {}, `VTX ${this.vtx.pit ? 'pit mode' : 'running'}`, 'info');
      case 'vtx_power': this.vtx.power = Number(params.level); return;
      case 'buzzer': this.buzzer = params.pattern; return;
      case 'osd_message': this.osdMessage = { text: String(params.text).toUpperCase().slice(0, 24), until: this.now + (params.seconds || 5) * 1000 }; return;
      case 'gps_rate': this.gps.rateHz = Number(params.hz); return;
      case 'servo': this.servo.hold[Number(params.servo)] = Number(params.us); return;
      case 'osd_profile': this.osdOverride = Number(params.profile); return;
      case 'dvr': return params.state === 'toggle' ? this.dvrSet(!this.dvr.believed, 'program') : this.dvrSet(params.state === 'start', 'program');
      case 'gpio': return this.setOutput(Number(params.output), params.state);
      case 'led': return this.setLedEffect(params.target, params.effect, params.color, Number(params.seconds) || 0);
    }
  }

  #onEventInternal(type) {
    const cfg = this.config;
    switch (type) {
      case 'arm':
        if (cfg.blackbox.startOn === 'arm') this.startLog('arm');
        break;
      case 'disarm':
        if (cfg.blackbox.stopOn === 'disarm') this.stopLog('disarm');
        break;
      case 'launch':
        if (this.rec.on && cfg.recording.timeout.from === 'launch') this.rec.timeoutStart = this.now;
        if (cfg.blackbox.startOn === 'launch') this.startLog('launch');
        this.#schedulePyro('launch_timer');
        break;
      case 'burnout': this.#schedulePyro('burnout'); break;
      case 'apogee': this.#schedulePyro('apogee'); break;
      case 'landed':
        if (cfg.blackbox.stopOn === 'landed') this.log.stopAt = this.now + cfg.blackbox.stopDelayS * 1000;
        break;
      case 'record_start':
        if (cfg.blackbox.startOn === 'record') {
          // v2 behaviour: give the DVR time to spin up before the log starts
          const lead = cfg.recording.dvr.enabled ? cfg.recording.dvr.logLeadMs : 0;
          if (lead > 0) this.trig.pending.push({ at: this.now + lead, trig: { name: 'Start log after DVR lead' }, actions: [{ type: 'log', params: { state: 'start' } }], first: false });
          else this.startLog('recording');
        }
        break;
      case 'record_stop': if (cfg.blackbox.stopOn === 'record') this.stopLog('recording stopped'); break;
    }
  }

  // ---- commands ---------------------------------------------------------------

  armingBlockers() {
    const b = [];
    if (this.simFlags.imuFail) b.push('NO_GYRO');
    if (this.simFlags.baroFail && this.config.flight.apogeeMethod === 'baro') b.push('BARO');
    if (this.phase !== PHASE.SAFE && this.phase !== PHASE.LANDED) b.push('NOT_SAFE');
    const needCont = this.config.recovery.pyro.filter((p) => p.enabled);
    for (const p of needCont) if (!(this.pyro.cont & (1 << (p.id - 1)))) b.push(`PYRO${p.id}_OPEN`);
    if (this.config.blackbox.enabled && this.#logUsed() >= this.#flashTotal()) b.push('LOG_FULL');
    const cells = this.config.power.cells;
    if (this.s.vbat / cells < this.config.power.critCell) b.push('LOW_BATTERY');
    if (this.rocket.landed || (this.rocket.flown && this.rocket.tIgn !== null && !this.rocket.landed)) b.push('RESET_SIM');
    return b;
  }

  command(c) {
    switch (c.cmd) {
      case 'arm': {
        if (this.armed) return { ok: true, msg: 'Already armed' };
        const blockers = this.armingBlockers().filter((x) => !(c.force && x.startsWith('PYRO')));
        if (blockers.length) return { ok: false, msg: `Arming blocked: ${blockers.join(', ')}` };
        this.armed = true;
        this.tArm = this.now;
        this.phase = PHASE.PAD;
        this.stats = { maxAlt: 0, maxVel: 0, maxAcc: 0 };
        this.tLaunch = 0;
        this.trig.onceFired.clear();
        this.detect = { launchMs: 0, apogeeMs: 0, landedMs: 0, phaseT: this.now };
        if (this.config.flight.groundRef === 'arm') { this.groundP = this.s.pressure; this.est = { alt: 0, vs: 0 }; }
        if (this.config.gps.homeOnArm && this.gps.fix >= 3) this.home = { lat: this.gps.lat, lon: this.gps.lon };
        this.ch[4] = 1900;
        this.servo.fired.clear();
        this.osdOverride = null;
        this.ledOverrides = [];
        this.servo.hold = {};
        this.servo.test = {};
        this.servo.sweep = {};
        this.emit('arm', {}, 'Armed');
        return { ok: true, msg: 'Armed' };
      }
      case 'disarm': {
        if (!this.armed) return { ok: true, msg: 'Already disarmed' };
        if (IN_FLIGHT.has(this.phase) && !this.config.flight.disarmInFlight) return { ok: false, msg: 'Disarm blocked while in flight' };
        this.armed = false;
        if (this.phase !== PHASE.LANDED) this.phase = PHASE.SAFE;
        this.pyro.pending = [];
        this.ch[4] = 1000;
        this.emit('disarm', {}, 'Disarmed');
        return { ok: true, msg: 'Disarmed' };
      }
      case 'rail': this.setRail(Number(c.rail), c.state, 'manual'); return { ok: true };
      case 'rail_all': for (const r of this.config.power.rails) if (r.enabled) this.setRail(r.id, c.state, 'manual'); return { ok: true };
      case 'record': return c.state === 'start' ? this.startRecording('manual') : this.stopRecording('manual');
      case 'log': return c.state === 'start' ? this.startLog('manual') : this.stopLog('manual');
      case 'marker': if (this.log.active) this.#logWrite(encodeEvent(this.now, `marker ${c.text || ''}`)); return { ok: true };
      case 'system_idle': this.setSystemIdle(true); return { ok: true };
      case 'system_wake': this.setSystemIdle(false); return { ok: true };
      case 'vtx': this.vtx.pit = c.mode === 'pit'; return { ok: true };
      case 'buzzer': this.buzzer = c.pattern || 'off'; return { ok: true };
      case 'osd_profile': this.osdOverride = c.profile == null ? null : Number(c.profile); return { ok: true };
      case 'calibrate_acc':
        if (this.armed) return { ok: false, msg: 'Disarm first' };
        const t0 = this.config.board.accTrim;
        const sf = this.rocket.specificForceBody();
        this.config.board.accTrim = { x: t0.x + sf[0] - this.s.acc[0], y: t0.y + sf[1] - this.s.acc[1], z: t0.z + sf[2] - this.s.acc[2] };
        this.emit('info', {}, 'Accelerometer calibrated', 'info');
        return { ok: true, msg: 'Accelerometer calibrated. Save to keep.' };
      case 'zero_baro':
        this.groundP = this.s.pressure;
        this.est = { alt: 0, vs: 0 };
        return { ok: true, msg: 'Ground level set' };
      case 'set_home':
        if (this.gps.fix < 3) return { ok: false, msg: 'No 3D fix' };
        this.home = { lat: this.gps.lat, lon: this.gps.lon };
        return { ok: true, msg: 'Home set' };
      case 'servo_test': {
        if (this.armed) return { ok: false, msg: 'Servo testing is disabled while armed' };
        const id = Number(c.id);
        delete this.servo.sweep[id];
        if (c.us == null) delete this.servo.test[id];
        else this.servo.test[id] = Math.max(500, Math.min(2500, Number(c.us)));
        return { ok: true };
      }
      case 'servo_sweep': {
        if (this.armed) return { ok: false, msg: 'Servo testing is disabled while armed' };
        this.servo.sweep[Number(c.id)] = this.now;
        return { ok: true };
      }
      case 'servo_release': {
        this.servo.test = {};
        this.servo.sweep = {};
        this.servo.hold = {};
        return { ok: true, msg: 'All servo overrides released' };
      }
      case 'gpio': this.setOutput(Number(c.id), c.state); return { ok: true };
      case 'led': this.setLedEffect(c.target ?? 'all', c.effect, c.color, Number(c.seconds) || 0); return { ok: true };
      case 'dvr': {
        if (c.state === 'assume_on' || c.state === 'assume_off') {
          this.dvr.believed = c.state === 'assume_on';
          this.dvr.mismatch = false;
          return { ok: true, msg: `DVR marked as ${this.dvr.believed ? 'recording' : 'stopped'} (no pulse sent)` };
        }
        if (!this.config.recording.dvr.enabled) return { ok: false, msg: 'DVR trigger is disabled' };
        this.dvrSet(c.state === 'toggle' ? !this.dvr.believed : c.state === 'start', 'manual');
        return { ok: true };
      }
      case 'trigger_test': {
        const trig = this.config.triggers.find((t) => t.id === Number(c.id));
        if (!trig) return { ok: false, msg: 'No such program (save first?)' };
        this.#scheduleActions(trig, this.now);
        return { ok: true, msg: `Ran actions of "${trig.name}"` };
      }
      case 'pyro_test': {
        const ch = Number(c.channel);
        if (!this.config.recovery.testFireAllowed) return { ok: false, msg: 'Test fire disabled in Recovery settings' };
        if (this.armed || this.phase !== PHASE.SAFE) return { ok: false, msg: 'Must be disarmed and on the bench' };
        this.#firePyro(this.config.recovery.pyro[ch - 1], true);
        return { ok: true, msg: `Pyro ${ch} test fired` };
      }
      default:
        return { ok: false, msg: `Unknown command ${c.cmd}` };
    }
  }

  simControl(c) {
    switch (c.action) {
      case 'launch':
        if (!this.rocket.ignite()) return { ok: false, msg: 'Reset the flight first' };
        this.emit('info', {}, 'Simulator: motor ignited', 'info');
        return { ok: true, msg: this.armed ? 'Ignition' : 'Ignition (FC not armed: no flight detection)' };
      case 'reset':
        this.rocket.reset();
        this.armed = false;
        this.phase = PHASE.SAFE;
        this.est = { alt: 0, vs: 0 };
        this.groundP = pressureAt(SITE.elev);
        this.#resetContinuity();
        this.pyro.pending = [];
        this.tLaunch = 0;
        this.buzzer = 'off';
        this.ch[4] = 1000;
        this.emit('info', {}, 'Simulator: flight reset', 'info');
        return { ok: true };
      case 'set':
        Object.assign(this.simFlags, c.flags || {});
        if (c.motor) this.rocket.setMotor(c.motor);
        if (c.wind) Object.assign(this.rocket.wind, c.wind);
        if (c.flags && 'pyroOpen' in c.flags) this.#resetContinuity(true);
        return { ok: true };
      case 'input':
        if (c.level == null) delete this.io.force[c.id];
        else this.io.force[c.id] = !!c.level;
        return { ok: true };
      case 'dvr_glitch':
        this.dvr.actual = !this.dvr.actual; // the DVR missed or invented a press
        return { ok: true, msg: 'DVR state flipped without a pulse' };
      case 'aux':
        this.ch[c.channel - 1] = c.value;
        return { ok: true };
      case 'battery':
        this.soc = Math.max(0, Math.min(1, c.soc));
        return { ok: true };
      case 'get':
        return { ok: true, flags: this.simFlags, motor: this.rocket.motorId, motors: Object.fromEntries(Object.entries(MOTORS).map(([k, v]) => [k, v.label])), wind: this.rocket.wind, soc: this.soc };
      default:
        return { ok: false, msg: 'unknown sim action' };
    }
  }

  // ---- subsystems -------------------------------------------------------------

  setRail(id, state, reason = '') {
    const r = this.config.power.rails.find((x) => x.id === id);
    if (!r || !r.enabled) return;
    const idx = RAIL_STATES.indexOf(state);
    if (idx < 0 || this.rails[id - 1] === idx) return;
    this.rails[id - 1] = idx;
    this.emit('rail_change', { rail: id, state }, `${r.name} → ${state}${reason ? ` (${reason})` : ''}`);
    const rc = this.config.recording;
    if (rc.method === 'rail' && rc.railId === id && idx !== 2 && this.rec.on) this.stopRecording('camera unpowered');
  }

  setSystemIdle(on) {
    if (this.systemIdle === on) return;
    this.systemIdle = on;
    for (const r of this.config.power.rails) {
      if (!r.enabled || !r.idleOnSystemIdle) continue;
      this.setRail(r.id, on ? 'idle' : 'on', on ? 'system idle' : 'wake');
    }
    if (on) this.gps.rateHz = 1;
    else this.gps.rateHz = this.config.gps.rateHz;
    this.emit('info', {}, on ? 'System idle' : 'System active', 'info');
  }

  startRecording(reason) {
    if (this.rec.on) return { ok: true, msg: 'Already recording' };
    const rc = this.config.recording;
    if (rc.method === 'rail') this.setRail(rc.railId, 'on', 'recording');
    this.rec = { on: true, tStart: this.now, timeoutStart: null, warned: false };
    const from = rc.timeout.from;
    if (from === 'record_start') this.rec.timeoutStart = this.now;
    else if (from === 'arm' && this.armed) this.rec.timeoutStart = this.tArm;
    else if (from === 'launch' && this.tLaunch) this.rec.timeoutStart = this.tLaunch;
    this.emit('record_start', {}, `Recording started (${reason})`);
    return { ok: true, msg: 'Recording' };
  }

  stopRecording(reason) {
    if (!this.rec.on) return { ok: true, msg: 'Not recording' };
    const dur = ((this.now - this.rec.tStart) / 1000).toFixed(1);
    this.rec.on = false;
    this.emit('record_stop', {}, `Recording stopped after ${dur}s (${reason})`);
    return { ok: true, msg: 'Stopped' };
  }

  #recordingTick() {
    if (!this.rec.on) return;
    const to = this.config.recording.timeout;
    if (!to.enabled || this.rec.timeoutStart === null) return;
    const remain = to.durationS * 1000 - (this.now - this.rec.timeoutStart);
    if (!this.rec.warned && to.warnS > 0 && remain <= to.warnS * 1000) {
      this.rec.warned = true;
      this.emit('timeout_warning', {}, `Recording stops in ${to.warnS}s`);
    }
    if (remain <= 0) {
      this.emit('record_timeout', {}, `Recording timeout (${to.durationS}s)`);
      if (to.onTimeout === 'notify') {
        this.rec.timeoutStart = null;
        return;
      }
      this.stopRecording('timeout');
      if (to.onTimeout === 'stop_idle' && this.config.recording.method === 'rail') this.setRail(this.config.recording.railId, 'idle', 'timeout');
    }
  }

  #recRemain() {
    const to = this.config.recording.timeout;
    if (!this.rec.on || !to.enabled || this.rec.timeoutStart === null) return 0;
    return Math.max(1, to.durationS * 1000 - (this.now - this.rec.timeoutStart));
  }

  #resetContinuity(keepFired = false) {
    let cont = 0;
    for (const p of this.config.recovery.pyro) {
      const bit = 1 << (p.id - 1);
      if (p.enabled && !(this.simFlags.pyroOpen & bit)) cont |= bit;
    }
    if (keepFired) cont &= ~this.pyro.fired;
    else this.pyro.fired = 0;
    this.pyro.cont = cont;
  }

  #schedulePyro(event) {
    if (!this.armed) return;
    for (const p of this.config.recovery.pyro) {
      if (!p.enabled || p.event !== event) continue;
      this.pyro.pending.push({ at: this.now + (p.delayMs || 0), p });
    }
  }

  #pyroTick() {
    const due = this.pyro.pending.filter((x) => x.at <= this.now);
    if (due.length) {
      this.pyro.pending = this.pyro.pending.filter((x) => x.at > this.now);
      for (const { p } of due) this.#firePyro(p);
    }
    if (this.phase >= PHASE.APOGEE && this.phase < PHASE.LANDED && this.est.vs < 0) {
      for (const p of this.config.recovery.pyro) {
        if (p.enabled && p.event === 'altitude' && this.est.alt <= p.altitudeM) this.#firePyro(p);
      }
    }
  }

  #firePyro(p, test = false) {
    if (!p) return;
    const bit = 1 << (p.id - 1);
    if (this.pyro.fired & bit) return;
    if (!test) {
      if (p.requireArmed && !this.armed) return;
      if (p.minAltM && this.est.alt < p.minAltM && p.event !== 'altitude') {
        this.pyro.fired |= bit;
        return this.emit('pyro_inhibit', {}, `Pyro ${p.id} (${p.name}) inhibited: below ${p.minAltM} m`, 'warn');
      }
      if (p.maxTiltDeg && tiltDeg(this.rocket.q) > p.maxTiltDeg) {
        this.pyro.fired |= bit;
        return this.emit('pyro_inhibit', {}, `Pyro ${p.id} (${p.name}) inhibited: tilt`, 'warn');
      }
    }
    if (this.config.recovery.dryRun && !test) {
      this.pyro.fired |= bit; // once per flight, but the output stays cold
      return this.emit('pyro_dry', { channel: p.id }, `Pyro ${p.id} would fire now: ${p.name} (dry run, ${(this.est.alt).toFixed(0)} m)`, 'warn');
    }
    const hadCont = !!(this.pyro.cont & bit);
    this.pyro.fired |= bit;
    this.pyro.cont &= ~bit;
    this.emit('pyro_fire', { channel: p.id }, `Pyro ${p.id} fired: ${p.name}${hadCont ? '' : ' (no continuity!)'}`, hadCont ? 'event' : 'warn');
    if (!hadCont || test) return;
    if (p.role.startsWith('drogue')) {
      if (this.rocket.chute.drogue === null) {
        this.rocket.deploy('drogue');
        this.emit('drogue_deploy', {}, 'Drogue deployed');
      }
    } else if (p.role.startsWith('main')) {
      if (this.rocket.chute.main === null) {
        this.rocket.deploy('main');
        this.emit('main_deploy', {}, 'Main deployed');
      }
    }
  }

  // ---- sensors & estimation --------------------------------------------------

  #sensors(dt) {
    const r = this.rocket;
    const f = this.simFlags;
    if (!f.imuFail) {
      const sf = r.specificForceBody();
      const trim = this.config.board.accTrim;
      // raw sensor has a small fixed bias; calibration trims it out
      this.s.acc = [sf[0] + 0.012 * gauss() + 0.02 + trim.x, sf[1] + 0.012 * gauss() - 0.015 + trim.y, sf[2] + 0.012 * gauss() + 0.01 + trim.z];
      this.s.gyro = r.rates.map((w) => (w * 180) / Math.PI + 0.15 * gauss());
      const clip = this.config.board.sensors.imu.accRange;
      this.s.acc = this.s.acc.map((v) => Math.max(-clip, Math.min(clip, v)));
    } else {
      this.s.acc = [0, 0, 0];
      this.s.gyro = [0, 0, 0];
    }
    const magWorld = [0.0, 0.22, -0.42];
    this.s.mag = this.config.board.sensors.mag.type !== 'none' && !f.magFail
      ? qRotate([r.q[0], -r.q[1], -r.q[2], -r.q[3]], magWorld).map((v) => v + 0.004 * gauss())
      : [0, 0, 0];

    const hMsl = SITE.elev + r.pos[2];
    if (!f.baroFail) {
      this.s.pressure = pressureAt(hMsl) + 1.6 * gauss();
      this.s.baroTemp = 24 + 0.3 * Math.sin(this.now / 60000) - r.pos[2] * 0.0065 + 0.02 * gauss();
      this.s.baroAlt = 44330 * (1 - Math.pow(this.s.pressure / this.groundP, 1 / 5.255));
    }

    // Complementary filter (baro + vertical accel)
    const q = r.q;
    const aWorldZ = qRotate(q, this.s.acc)[2] * G - G;
    const err = (f.baroFail ? this.est.alt : this.s.baroAlt) - this.est.alt;
    const dts = dt / 1000;
    this.est.vs += (aWorldZ + 4 * err) * dts;
    this.est.alt += (this.est.vs + 3 * err) * dts;

    // GPS
    this.#gpsTick(dts);

    // Battery
    let current = 0.18;
    for (const rail of this.config.power.rails) {
      if (!rail.enabled) continue;
      const st = this.rails[rail.id - 1];
      current += st === 2 ? rail.nominalA : st === 1 ? rail.idleA : 0;
    }
    if (this.rec.on) current += 0.08;
    if (!this.vtx.pit && this.rails[1] === 2) current += 0.1 * this.vtx.power;
    current *= 1 + 0.02 * gauss();
    this.mah += (current * dts * 1000) / 3600;
    const cap = this.config.power.capacityMah;
    this.soc = Math.max(0, this.soc - (current * dts) / 3.6 / cap);
    const ocv = (s) => (s > 0.5 ? 3.85 + (s - 0.5) * 0.7 : s > 0.2 ? 3.7 + (s - 0.2) * 0.5 : s > 0.05 ? 3.5 + (s - 0.05) * 1.33 : 3.3 + s * 4);
    this.s.vbat = this.config.power.cells * ocv(this.soc) - current * 0.04 + 0.004 * gauss();
    this.s.current = this.config.power.currentSensor ? current : 0;

    // Link
    const rxOn = this.config.ports.uarts.some((u) => u.function === 'serialrx');
    if (rxOn && !f.rxFail) {
      const d = Math.hypot(...r.pos) + 3;
      this.s.rssi = Math.round(-42 - 22 * Math.log10(d) + 1.2 * gauss());
      this.s.lq = this.s.rssi > -100 ? 100 : Math.max(0, Math.round(100 - (-100 - this.s.rssi) * 9));
      this.s.snr = Math.round(Math.max(-10, Math.min(12, (this.s.rssi + 105) / 4)));
      for (let i = 0; i < 4; i++) this.ch[i] = Math.round(1500 + 4 * gauss());
    } else {
      this.s.rssi = -128;
      this.s.lq = 0;
      this.s.snr = -20;
    }
    const lost = rxOn && this.s.lq === 0;
    if (lost && !this.link.lost) {
      this.link.lost = true;
      this.link.lostSince = this.now;
      this.link.reported = false;
    }
    if (this.link.lost && !this.link.reported && this.now - this.link.lostSince >= this.config.receiver.failsafeMs) {
      this.link.reported = true;
      this.emit('rx_lost', {}, 'Receiver link lost', 'warn');
    }
    if (!lost && this.link.lost) {
      this.link.lost = false;
      if (this.link.reported) this.emit('rx_restored', {}, 'Receiver link restored');
    }
  }

  #gpsTick(dts) {
    const cfg = this.config;
    const enabled = cfg.ports.uarts.some((u) => u.function === 'gps');
    const powered = this.rails[2] !== 0 || !cfg.power.rails[2]?.enabled;
    const g = this.gps;
    g.present = enabled && powered;
    if (!g.present) {
      g.fix = 0;
      g.sats = 0;
      return;
    }
    if (this.now < g.next) return;
    g.next = this.now + 1000 / Math.max(1, g.rateHz);
    const r = this.rocket;
    const warm = Math.min(1, this.now / 9000);
    if (this.simFlags.gpsFail || warm < 1) {
      g.sats = this.simFlags.gpsFail ? 3 : Math.floor(warm * 9);
      g.fix = 0;
      g.hdop = 9.9;
    } else {
      g.sats = 13 + Math.round(Math.sin(this.now / 20000));
      g.fix = 3;
      g.hdop = 0.78 + 0.05 * Math.sin(this.now / 7000);
    }
    if (g.fix >= 2) {
      const n = r.pos[1] + 0.8 * gauss();
      const e = r.pos[0] + 0.8 * gauss();
      g.lat = SITE.lat + n / 111320;
      g.lon = SITE.lon + e / (111320 * Math.cos((SITE.lat * Math.PI) / 180));
      g.alt = SITE.elev + r.pos[2] + 1.5 * gauss();
      g.speed = Math.hypot(r.vel[0], r.vel[1]);
      g.course = ((Math.atan2(r.vel[0], r.vel[1]) * 180) / Math.PI + 360) % 360;
    }
    const hasFix = g.fix >= 3;
    if (hasFix && !g.hadFix) {
      this.emit('gps_fix', {}, `GPS 3D fix, ${g.sats} satellites`);
      if (!this.home) this.home = { lat: g.lat, lon: g.lon };
    }
    if (!hasFix && g.hadFix) this.emit('gps_lost', {}, 'GPS fix lost', 'warn');
    g.hadFix = hasFix;
  }

  #satellites() {
    const out = [];
    const n = this.gps.present ? Math.max(this.gps.sats + 4, 6) : 0;
    const gnss = ['GPS', 'GPS', 'Galileo', 'GLONASS', 'GPS', 'SBAS', 'Galileo', 'GLONASS'];
    for (let i = 0; i < n; i++) {
      const used = i < this.gps.sats && this.gps.fix >= 2;
      out.push({
        id: [2, 5, 7, 11, 13, 15, 18, 20, 24, 26, 29, 30, 31, 3, 9, 14, 22, 27][i % 18],
        gnss: gnss[i % gnss.length],
        cno: Math.max(0, Math.round((used ? 34 : 18) + 8 * Math.sin(i * 1.7 + this.now / 9000))),
        used,
        elev: Math.round(15 + ((i * 37) % 70)),
        azim: Math.round((i * 47) % 360),
      });
    }
    return out;
  }

  // ---- flight phase detection ---------------------------------------------------

  #phaseTick(dt) {
    const fc = this.config.flight;
    const axial = this.s.acc[2];
    const vs = this.est.vs;
    const alt = this.est.alt;
    if (this.phase >= PHASE.BOOST && this.phase < PHASE.LANDED) {
      this.stats.maxAlt = Math.max(this.stats.maxAlt, alt);
      this.stats.maxVel = Math.max(this.stats.maxVel, Math.abs(vs));
      this.stats.maxAcc = Math.max(this.stats.maxAcc, Math.hypot(...this.s.acc));
    }
    const set = (p, ev, msg) => {
      this.phase = p;
      this.detect.phaseT = this.now;
      if (this.log.active) this.#logWrite(encodePhase(this.now, p));
      if (ev) this.emit(ev, {}, msg);
    };
    switch (this.phase) {
      case PHASE.PAD:
        if (axial > fc.launchAccelG) this.detect.launchMs += dt;
        else this.detect.launchMs = 0;
        if (this.detect.launchMs >= fc.launchHoldMs || alt > fc.launchAltM) {
          this.tLaunch = this.now;
          set(PHASE.BOOST, 'launch', `Launch detected (${axial.toFixed(1)} g)`);
        }
        break;
      case PHASE.BOOST:
        if (this.now - this.tLaunch > 150 && axial < fc.burnoutAccelG) set(PHASE.COAST, 'burnout', `Burnout at ${alt.toFixed(0)} m, ${vs.toFixed(0)} m/s`);
        break;
      case PHASE.COAST:
        if (this.now - this.tLaunch > fc.apogeeLockoutMs && vs < 0) this.detect.apogeeMs += dt;
        else this.detect.apogeeMs = 0;
        if (this.detect.apogeeMs >= fc.apogeeSamples * 10) set(PHASE.APOGEE, 'apogee', `Apogee ${this.stats.maxAlt.toFixed(1)} m`);
        break;
      case PHASE.APOGEE:
        if (this.rocket.chute.drogue !== null || this.now - this.detect.phaseT > 1500) set(PHASE.DROGUE);
        break;
      case PHASE.DROGUE:
        if (this.rocket.chute.main !== null) set(PHASE.MAIN);
        break;
    }
    if (this.phase >= PHASE.APOGEE && this.phase < PHASE.LANDED) {
      if (Math.abs(vs) < fc.landedVelMs && alt < 60) this.detect.landedMs += dt;
      else this.detect.landedMs = 0;
      if (this.detect.landedMs >= fc.landedHoldS * 1000) set(PHASE.LANDED, 'landed', `Landed. Max altitude ${this.stats.maxAlt.toFixed(1)} m`);
    }
  }


  // ---- blackbox -----------------------------------------------------------------

  #flashTotal() {
    return BOARD_TARGETS[this.config.board.target]?.flashBytes ?? 16 * 1024 * 1024;
  }

  #logUsed() {
    return this.logs.reduce((n, l) => n + l.size, 0) + (this.log.cur?.size ?? 0);
  }

  #sampleValues() {
    const r = this.rocket;
    let railBits = 0;
    this.rails.forEach((s, i) => (railBits |= s << (i * 2)));
    return {
      phase: this.phase, flags: this.#flags(),
      q_w: r.q[0], q_x: r.q[1], q_y: r.q[2], q_z: r.q[3],
      gyro_x: this.s.gyro[0], gyro_y: this.s.gyro[1], gyro_z: this.s.gyro[2],
      acc_x: this.s.acc[0], acc_y: this.s.acc[1], acc_z: this.s.acc[2],
      pressure: this.s.pressure, alt: this.est.alt, vspeed: this.est.vs, baro_temp: this.s.baroTemp,
      lat: this.gps.lat, lon: this.gps.lon, gps_alt: this.gps.alt, gspeed: this.gps.speed, sats: this.gps.sats, fix: this.gps.fix,
      vbat: this.s.vbat, current: this.s.current, mah: this.mah,
      rssi: this.s.rssi, lq: this.s.lq, rails: railBits,
      io_in: this.io.shown.reduce((m, v, i) => m | (v ? 1 << i : 0), 0),
      io_out: this.io.out.reduce((m, v, i) => m | (v ? 1 << i : 0), 0),
      dvr: (this.dvr.believed ? 1 : 0) | (this.dvr.pulseUntil ? 2 : 0) | (this.dvr.mismatch ? 4 : 0),
    };
  }

  #logRate() {
    const bb = this.config.blackbox;
    if (this.phase >= PHASE.BOOST && this.phase <= PHASE.APOGEE) return bb.rateFlightHz;
    if (this.phase >= PHASE.DROGUE) return bb.rateDescentHz;
    return this.systemIdle ? Math.min(bb.ratePadHz, 2) : bb.ratePadHz;
  }

  #logWrite(bytes) {
    const cur = this.log.cur;
    if (!cur) return;
    if (this.#logUsed() + bytes.length > this.#flashTotal()) {
      if (this.config.blackbox.whenFull === 'stop') {
        this.stopLog('storage full');
        this.emit('log_full', {}, 'Log storage full', 'warn');
      }
      return;
    }
    cur.chunks.push(bytes);
    cur.size += bytes.length;
  }

  startLog(reason) {
    const bb = this.config.blackbox;
    if (this.log.active) return { ok: true, msg: 'Already logging' };
    if (!bb.enabled) return { ok: false, msg: 'Blackbox disabled' };
    if (this.#logUsed() >= this.#flashTotal()) {
      this.emit('log_full', {}, 'Log storage full', 'warn');
      return { ok: false, msg: 'Storage full' };
    }
    const fields = logFieldsFor(bb.fields);
    const id = this.logNextId++;
    const created = new Date(this.clock()).toISOString();
    const header = encodeHeader({ name: `LOG${String(id).padStart(3, '0')}`, created, board: this.config.board.target, craft: this.config.board.name, fw: FW_VERSION, fields, startReason: reason, tStart: this.now });
    this.log.cur = { id, created, fields, chunks: [header], size: header.length, tStart: this.now, maxAlt: 0 };
    this.log.active = true;
    this.log.stopAt = null;
    for (const s of this.log.ring) this.#logWrite(encodeSample(fields, s.t, s.v));
    this.log.ring = [];
    this.#logWrite(encodePhase(this.now, this.phase));
    this.#logWrite(encodeEvent(this.now, `log start (${reason})`));
    this.#reply(CMD.EVENT, encodeJSON({ t: this.now, level: 'info', code: 'log_start', msg: `Logging started (${reason})` }));
    return { ok: true, msg: 'Logging' };
  }

  stopLog(reason) {
    if (!this.log.active) return { ok: true, msg: 'Not logging' };
    const cur = this.log.cur;
    this.#logWrite(encodeEvent(this.now, `log stop (${reason})`));
    this.log.active = false;
    this.log.cur = null;
    this.log.stopAt = null;
    const data = new Uint8Array(cur.size);
    let o = 0;
    for (const c of cur.chunks) {
      data.set(c, o);
      o += c.length;
    }
    this.logs.push({ id: cur.id, name: `LOG${String(cur.id).padStart(3, '0')}`, created: cur.created, size: data.length, durationS: (this.now - cur.tStart) / 1000, maxAlt: cur.maxAlt, data });
    this.#reply(CMD.EVENT, encodeJSON({ t: this.now, level: 'info', code: 'log_stop', msg: `Log ${cur.id} saved, ${(data.length / 1024).toFixed(0)} KB (${reason})` }));
    return { ok: true, msg: 'Log saved' };
  }

  #logTick() {
    const bb = this.config.blackbox;
    if (!bb.enabled) return;
    const rate = this.log.active ? this.#logRate() : bb.rateFlightHz;
    if (this.now - this.log.lastSample < 1000 / rate - 0.01) return;
    this.log.lastSample = this.now;
    const v = this.#sampleValues();
    if (this.log.active) {
      this.log.cur.maxAlt = Math.max(this.log.cur.maxAlt, this.est.alt);
      this.#logWrite(encodeSample(this.log.cur.fields, this.now, v));
      if (this.log.stopAt !== null && this.now >= this.log.stopAt) this.stopLog(`${bb.stopDelayS}s after landing`);
    } else if (bb.preTriggerS > 0) {
      this.log.ring.push({ t: this.now, v });
      const keep = bb.preTriggerS * rate;
      if (this.log.ring.length > keep) this.log.ring.splice(0, this.log.ring.length - keep);
    }
  }

  #logList() {
    return {
      used: this.#logUsed(),
      total: this.#flashTotal(),
      active: this.log.active ? { id: this.log.cur.id, size: this.log.cur.size } : null,
      logs: this.logs.map(({ data, ...meta }) => meta),
    };
  }

  #seedSampleLog() {
    const seed = new FcSim({ seedLogs: false, clock: () => this.clock() - 86400000 });
    seed.now = 15000;
    seed.gps.next = 0;
    for (let i = 0; i < 1000; i++) seed.tick(10);
    seed.command({ cmd: 'arm' });
    for (let i = 0; i < 300; i++) seed.tick(10);
    seed.simControl({ action: 'launch' });
    for (let i = 0; i < 30000 && seed.log.active; i++) seed.tick(10);
    seed.stopLog('end');
    for (const l of seed.logs) {
      l.id = this.logNextId++;
      l.name = `LOG${String(l.id).padStart(3, '0')}`;
      this.logs.push(l);
    }
  }

  // ---- GPIO outputs / inputs ---------------------------------------------------

  setOutput(id, state) {
    const o = this.config.io.outputs.find((x) => x.id === id);
    if (!o || !o.enabled) return;
    const i = id - 1;
    if (state === 'pulse') {
      this.io.out[i] = true;
      this.io.pulseUntil[id] = this.now + (o.pulseMs || 500);
    } else this.io.out[i] = state === 'toggle' ? !this.io.out[i] : state === 'on';
  }

  #inputHigh(id) {
    return !!this.io.shown[id - 1];
  }

  #ioTick() {
    for (const [id, until] of Object.entries(this.io.pulseUntil)) {
      if (this.now >= until) { this.io.out[id - 1] = false; delete this.io.pulseUntil[id]; }
    }
    for (const inp of this.config.io.inputs) {
      const i = inp.id - 1;
      if (i < 0 || i > 7) continue;
      let raw = false;
      if (!inp.enabled) raw = false;
      else if (inp.id in this.io.force) raw = this.io.force[inp.id];
      else if (inp.id === 1) {
        // Simulated wiring: input 1 sees the camera / DVR status LED.
        // Solid while the DVR records, a short blink every 2 s in standby.
        raw = this.dvr.actual ? true : this.now % 2000 < 120;
      }
      if (inp.invert) raw = !raw;
      this.io.raw[i] = raw;
      // pulse stretch: a short blip stays visible for at least stretchMs
      if (raw) this.io.stretchUntil[i] = this.now + (inp.stretchMs || 0);
      const shown = raw || this.now < this.io.stretchUntil[i];
      if (shown !== this.io.shown[i]) {
        this.io.shown[i] = shown;
        this.io.edges[i]++;
        this.#evaluateTriggers(shown ? 'pin_high' : 'pin_low', { input: inp.id });
      }
    }
  }

  // ---- DVR trigger (RunCam H/L input), ported from projectrocketship v1/v2 -------
  // Idle: pin floats. Toggle: drive low for pulseMs, then float. The DVR only
  // has a toggle input, so the FC tracks the state it believes the DVR is in.

  dvrSet(state, reason) {
    const d = this.dvr;
    const cfg = this.config.recording.dvr;
    if (!cfg.enabled) return;
    if (d.believed === state && d.pending === null) return;
    if (this.now < d.nextAllowed || this.now < d.pulseUntil) {
      d.pending = state; // honour the minimum gap, send it as soon as allowed
      return;
    }
    d.pending = null;
    if (d.believed === state) return;
    d.pulseUntil = this.now + cfg.pulseMs;
    d.nextAllowed = this.now + cfg.minGapMs;
    d.believed = state;
    d.reason = reason;
    if (cfg.statusInput) d.verifyAt = this.now + cfg.pulseMs + 1500;
    this.emit(state ? 'dvr_start' : 'dvr_stop', {}, `DVR ${state ? 'start' : 'stop'} pulse (${reason})`);
  }

  #dvrTick() {
    const d = this.dvr;
    const cfg = this.config.recording.dvr;
    if (d.pulseUntil && this.now >= d.pulseUntil) {
      d.pulseUntil = 0;
      d.actual = !d.actual; // the DVR toggles when the line is released
    }
    if (d.pending !== null && this.now >= d.nextAllowed && !d.pulseUntil) this.dvrSet(d.pending, 'queued');
    if (cfg.statusInput && d.verifyAt && this.now >= d.verifyAt) {
      d.verifyAt = 0;
      const seen = this.#inputHigh(cfg.statusInput);
      d.mismatch = seen !== d.believed;
      if (d.mismatch) {
        this.emit('dvr_mismatch', {}, `DVR status input says ${seen ? 'recording' : 'stopped'}, expected ${d.believed ? 'recording' : 'stopped'}`, 'warn');
        if (cfg.autoResync) {
          d.believed = seen;
          d.mismatch = false;
          const want = this.rec.on;
          if (want !== seen) this.dvrSet(want, 'resync');
        }
      }
    }
  }

  // ---- LEDs --------------------------------------------------------------------

  setLedEffect(target = 'all', effect = 'auto', color = '#ffffff', seconds = 0) {
    const t = String(target);
    if (effect === 'auto') {
      this.ledOverrides = t === 'all' ? [] : this.ledOverrides.filter((o) => String(o.target) !== t);
      return;
    }
    this.ledOverrides = this.ledOverrides.filter((o) => String(o.target) !== t && t !== 'all');
    this.ledOverrides.push({ target: t, effect, color, until: seconds ? this.now + seconds * 1000 : 0 });
  }

  // ---- OSD profile switching ------------------------------------------------------

  #osdProfileTick() {
    const osd = this.config.osd;
    const sw = osd.switching;
    const n = osd.profiles.length;
    if (!n) return;
    let p;
    if (this.osdOverride != null) p = this.osdOverride;
    else if (sw.source === 'switch') {
      const v = this.ch[sw.channel - 1] ?? 1000;
      p = v < 1300 ? 0 : v < 1700 ? 1 : 2;
    } else if (sw.source === 'phase') p = sw.phase[PHASES[this.phase]] ?? 0;
    else p = sw.fixed;
    p = Math.max(0, Math.min(n - 1, p));
    if (p === this.osdProfile) return;
    const first = this.osdProfile === null;
    this.osdProfile = p;
    if (!first) this.#reply(CMD.EVENT, encodeJSON({ t: this.now, level: 'info', code: 'osd_profile', msg: `OSD profile: ${osd.profiles[p].name}` }));
  }

  // ---- servos -----------------------------------------------------------------

  #servoTick() {
    const cfg = this.config.servos;
    const out = new Array(8).fill(0);
    for (const sv of cfg.outputs) {
      if (!sv.enabled || sv.id > 8) continue;
      const span = (v) => Math.max(sv.min, Math.min(sv.max, v));
      const rev = (v) => (sv.reverse ? sv.center - (v - sv.center) : v);
      let us;
      const sweepT = this.servo.sweep[sv.id];
      if (sweepT != null && !this.armed) {
        const ph = ((this.now - sweepT) / 3000) % 1;
        us = sv.min + (sv.max - sv.min) * (ph < 0.5 ? ph * 2 : 2 - ph * 2);
        if (this.now - sweepT > 6000) delete this.servo.sweep[sv.id];
      } else if (this.servo.test[sv.id] != null && !this.armed) {
        us = this.servo.test[sv.id];
      } else if (this.servo.hold[sv.id] != null) {
        us = this.servo.hold[sv.id];
      } else if (cfg.activeWhen === 'armed' && !this.armed) {
        us = 0;
      } else {
        switch (sv.mode) {
          case 'rc': {
            const v = this.ch[sv.channel - 1] ?? 1500;
            us = rev(sv.center + ((v - 1500) / 500) * (v >= 1500 ? sv.max - sv.center : sv.center - sv.min));
            break;
          }
          case 'event':
            us = this.servo.fired.has(sv.event) ? sv.after : sv.before;
            break;
          case 'stabilize': {
            const flying = this.phase === PHASE.BOOST || this.phase === PHASE.COAST;
            const rate = this.s.gyro[{ roll: 2, pitch: 1, yaw: 0 }[sv.axis] ?? 2];
            us = flying ? rev(sv.center - rate * sv.gain) : sv.center;
            break;
          }
          default:
            us = sv.center;
        }
        us = span(us);
      }
      out[sv.id - 1] = Math.round(us);
    }
    this.servo.out = out;
  }

  // ---- downlink (CRSF telemetry to the RX, LoRa to the ground) -------------------

  #downlinkTick() {
    const tc = this.config.telemetry;
    let cached;
    const T = () => (cached ||= this.#telemetryDecoded());
    // CRSF: one frame per telemetry slot, round robin over enabled frames
    const rxUart = this.config.ports.uarts.some((u) => u.function === 'serialrx');
    const c = this.downlink.crsf;
    const kinds = Object.keys(CRSF_FRAMES).filter((k) => tc.crsf.frames[k]);
    c.slotHz = this.#crsfSlotHz();
    if (tc.crsf.enabled && rxUart && !this.link.lost && kinds.length && this.now >= c.next) {
      c.next = this.now + 1000 / c.slotHz;
      const kind = kinds[c.rr++ % kinds.length];
      const bytes = buildCrsf(kind, T(), { capacityMah: this.config.power.capacityMah });
      const f = (c.frames[kind] ||= { count: 0, times: [] });
      f.count++;
      f.last = this.now;
      f.hex = toHex(bytes);
      f.times.push(this.now);
      if (f.times.length > 200) f.times.shift();
    }
    // LoRa
    const l = this.downlink.lora;
    const lc = tc.lora;
    const loraUart = this.config.ports.uarts.some((u) => u.function === 'lora');
    const rate = this.phase === PHASE.LANDED ? lc.landedRateHz : lc.rateHz;
    if (lc.enabled && loraUart && rate > 0 && this.now >= l.next) {
      l.next = this.now + 1000 / rate;
      const bytes = buildLora(lc, T(), l.seq++);
      l.count++;
      l.last = this.now;
      l.hex = toHex(bytes);
      l.bytes = bytes.length;
      l.airtimeMs = loraAirtimeMs(lc, bytes.length);
      l.times.push(this.now);
      if (l.times.length > 100) l.times.shift();
    }
  }

  #crsfSlotHz() {
    const pkt = parseInt(['0', '25', '50', '100', '150', '200', '250', '333', '500', '250', '500', '1000', '1000'][this.s.lq ? 6 : 0], 10);
    return Math.max(1, pkt / Math.max(2, this.config.telemetry.crsf.ratio));
  }

  #downlinkStatus() {
    const rate = (times) => times.filter((x) => this.now - x < 2000).length / 2;
    const c = this.downlink.crsf;
    const frames = {};
    for (const [k, f] of Object.entries(c.frames)) frames[k] = { count: f.count, rateHz: rate(f.times), ageMs: this.now - f.last, hex: f.hex };
    const l = this.downlink.lora;
    return {
      crsf: { enabled: this.config.telemetry.crsf.enabled, slotHz: this.#crsfSlotHz(), linkUp: !this.link.lost, frames },
      lora: { enabled: this.config.telemetry.lora.enabled, count: l.count, rateHz: rate(l.times), ageMs: l.last ? this.now - l.last : null, hex: l.hex, bytes: l.bytes, airtimeMs: l.airtimeMs },
    };
  }

  #telemetryDecoded() {
    const t = this.#telemetry();
    return { ...t, lat: t.lat / 1e7, lon: t.lon / 1e7, hdop: t.hdop / 100 };
  }

  // ---- telemetry --------------------------------------------------------------

  #flags() {
    let f = 0;
    if (this.armed) f |= FLAG.ARMED;
    if (this.link.lost && this.link.reported) f |= FLAG.FAILSAFE;
    if (this.rec.on) f |= FLAG.RECORDING;
    if (this.log.active) f |= FLAG.LOGGING;
    f |= FLAG.SIM;
    if (this.systemIdle) f |= FLAG.SYSTEM_IDLE;
    if (this.rec.on && this.rec.warned) f |= FLAG.TIMEOUT_WARN;
    return f;
  }

  #sensorBits() {
    const cfg = this.config;
    const f = this.simFlags;
    const uart = (fn) => cfg.ports.uarts.some((u) => u.function === fn);
    let en = 0;
    let pr = 0;
    let ok = 0;
    const put = (bit, e, p, o) => {
      if (e) en |= bit;
      if (e && p) pr |= bit;
      if (e && p && o) ok |= bit;
    };
    put(SENSOR.GYRO, true, !f.imuFail, true);
    put(SENSOR.ACC, true, !f.imuFail, true);
    put(SENSOR.BARO, true, !f.baroFail, true);
    put(SENSOR.MAG, cfg.board.sensors.mag.type !== 'none', !f.magFail, true);
    put(SENSOR.GPS, uart('gps'), this.gps.present, this.gps.fix >= 3);
    put(SENSOR.RX, uart('serialrx'), true, !this.link.lost);
    put(SENSOR.OSD, cfg.osd.enabled, cfg.osd.mode === 'analog' || uart('displayport'), true);
    put(SENSOR.LOG, cfg.blackbox.enabled, true, this.#logUsed() < this.#flashTotal());
    const pyros = cfg.recovery.pyro.filter((p) => p.enabled);
    const pyroOk = pyros.every((p) => (this.pyro.cont | this.pyro.fired) & (1 << (p.id - 1)));
    put(SENSOR.PYRO, pyros.length > 0, true, pyroOk);
    put(SENSOR.VTX, uart('vtx_smartaudio') || uart('vtx_tramp'), this.rails[1] !== 0, !this.vtx.pit);
    const camPowered = cfg.recording.method !== 'rail' || this.rails[cfg.recording.railId - 1] === 2;
    put(SENSOR.CAM, true, camPowered, true);
    return { en, pr, ok };
  }

  #telemetry() {
    const sb = this.#sensorBits();
    const g = this.gps;
    return {
      t: this.now, phase: this.phase, flags: this.#flags(),
      sensEnabled: sb.en, sensPresent: sb.pr, sensOk: sb.ok,
      q: this.simFlags.imuFail ? [1, 0, 0, 0] : this.rocket.q,
      gyro: this.s.gyro, acc: this.s.acc, mag: this.s.mag,
      pressure: this.s.pressure, baroTemp: this.s.baroTemp, alt: this.est.alt, vspeed: this.est.vs,
      lat: g.lat * 1e7, lon: g.lon * 1e7, gpsAlt: g.alt, gspeed: g.speed, course: g.course, fix: g.fix, sats: g.sats, hdop: g.hdop * 100,
      vbat: this.s.vbat, current: this.s.current, mah: this.mah,
      rssi: this.s.rssi, lq: this.s.lq, snr: this.s.snr, rfMode: this.s.lq ? 6 : 0, ch: this.ch,
      rails: this.rails, pyroCont: this.pyro.cont, pyroFired: this.pyro.fired,
      recElapsed: this.rec.on ? this.now - this.rec.tStart : 0, recRemain: this.#recRemain(),
      logUsed: this.#logUsed(), logTotal: this.#flashTotal(),
      maxAlt: this.stats.maxAlt, maxVel: this.stats.maxVel, maxAcc: this.stats.maxAcc,
      tFlight: this.tLaunch ? this.now - this.tLaunch : 0,
      cpu: this.cpu, loopHz: 1000, mcuTemp: 38 + 4 * Math.sin(this.now / 90000) + (this.rec.on ? 2 : 0),
      servo: this.servo.out,
      ioIn: this.io.shown.reduce((m, v, i) => m | (v ? 1 << i : 0), 0),
      ioOut: this.io.out.reduce((m, v, i) => m | (v ? 1 << i : 0), 0),
      dvr: (this.dvr.believed ? 1 : 0) | (this.dvr.pulseUntil ? 2 : 0) | (this.dvr.mismatch ? 4 : 0),
    };
  }

  #status() {
    return {
      armingBlockers: this.armingBlockers(),
      vtx: { ...this.vtx, band: this.config.vtx.band, channel: this.config.vtx.channel },
      buzzer: this.buzzer,
      gpsRateHz: this.gps.rateHz,
      osdMessage: this.osdMessage && this.osdMessage.until > this.now ? this.osdMessage.text : null,
      home: this.home,
      systemIdle: this.systemIdle,
      uptimeMs: this.now,
      unsavedOnFc: JSON.stringify(this.config) !== JSON.stringify(this.saved),
      pendingTriggers: this.trig.pending.filter((p) => p.trig.id).map((p) => ({ name: p.trig.name, inMs: p.at - this.now })),
      soc: this.soc,
      logActive: this.log.active,
      osdProfile: this.osdProfile,
      osdOverride: this.osdOverride != null,
      ledOverrides: this.ledOverrides.filter((o) => !o.until || o.until > this.now).map((o) => ({ ...o, remainMs: o.until ? o.until - this.now : 0 })),
      ioEdges: this.io.edges,
      dvrState: { believed: this.dvr.believed, pulsing: !!this.dvr.pulseUntil, pending: this.dvr.pending, mismatch: this.dvr.mismatch },
      osdFont: { checksum: fontChecksum(this.osdFont), writes: this.osdFontWrites },
    };
  }

  // ---- main loop ----------------------------------------------------------------

  tick(dt) {
    this.now += dt;
    const steps = Math.max(1, Math.round(dt / 5));
    for (let i = 0; i < steps; i++) this.rocket.step(dt / steps / 1000);
    this.#sensors(dt);
    if (this.armed) this.#phaseTick(dt);
    this.#pyroTick();
    this.#recordingTick();
    this.#ioTick();
    this.#dvrTick();
    this.#levelTriggers();
    this.#runPendingTriggers();
    this.#logTick();
    this.#servoTick();
    this.#osdProfileTick();
    this.#downlinkTick();
    if (this.osdMessage && this.osdMessage.until <= this.now) this.osdMessage = null;
    this.cpu = Math.round(17 + (this.log.active ? 6 : 0) + (this.phase >= PHASE.BOOST && this.phase < PHASE.LANDED ? 9 : 0) + 1.5 * Math.random());
    if (this.streamHz > 0 && this.now >= this.nextTelem) {
      this.nextTelem = this.now + 1000 / this.streamHz;
      this.#reply(CMD.TELEMETRY, encodeTelemetry(this.#telemetry()));
    }
  }

  // ---- CLI ------------------------------------------------------------------------

  cli(line) {
    const input = line.trim();
    if (!input) return '';
    const [cmd, ...rest] = input.split(/\s+/);
    const arg = rest.join(' ');
    const out = [];
    const fmt = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
    switch (cmd.toLowerCase()) {
      case 'help':
        return [
          'arm | disarm                 arm / disarm (pre-arm checks apply)',
          'status                       system status and arming blockers',
          'version                      firmware version',
          'get [filter]                 show settings matching filter',
          'set <path> = <value>         change a setting (e.g. set flight.launchAccelG = 2.5)',
          'diff                         settings that differ from defaults',
          'dump                         all settings',
          'save                         write settings to EEPROM',
          'defaults                     restore factory defaults',
          'rail <id> <on|idle|off>      switch a power rail',
          'rec <start|stop>             camera recording',
          'log <start|stop|list>        blackbox control',
          'pyro                         continuity and fired state',
          'triggers                     list triggers and pending actions',
          'tasks                        scheduler stats',
          'reboot [dfu]                 reboot, optionally into the bootloader',
        ].join('\n');
      case 'version':
        return `# PRS-FC ${FW_VERSION} / ${this.config.board.target} (${BOARD_TARGETS[this.config.board.target]?.mcu}) api ${API_VERSION}`;
      case 'status': {
        const b = this.armingBlockers();
        return [
          `uptime ${(this.now / 1000).toFixed(0)}s  cpu ${this.cpu}%  loop 1000Hz`,
          `phase ${PHASES[this.phase]}  armed ${this.armed ? 'yes' : 'no'}  system ${this.systemIdle ? 'idle' : 'active'}`,
          `vbat ${this.s.vbat.toFixed(2)}V  current ${this.s.current.toFixed(2)}A  ${this.mah.toFixed(0)}mAh`,
          `gps fix ${this.gps.fix} sats ${this.gps.sats}  rx lq ${this.s.lq}% rssi ${this.s.rssi}dBm`,
          `recording ${this.rec.on ? 'on' : 'off'}  logging ${this.log.active ? 'on' : 'off'}`,
          `arming blockers: ${b.length ? b.join(' ') : 'none'}`,
        ].join('\n');
      }
      case 'get': {
        const flat = flatten(this.config);
        for (const [k, v] of Object.entries(flat)) if (!arg || k.toLowerCase().includes(arg.toLowerCase())) out.push(`${k} = ${fmt(v)}`);
        return out.join('\n') || `no settings match "${arg}"`;
      }
      case 'set': {
        const m = arg.match(/^([\w.]+)\s*=\s*(.+)$/);
        if (!m) return 'usage: set <path> = <value>';
        const [, path, raw] = m;
        const old = getPath(this.config, path);
        if (old === undefined) return `unknown setting ${path}`;
        let v = raw.trim();
        if (typeof old === 'number') v = Number(v);
        else if (typeof old === 'boolean') v = v === 'true' || v === 'on' || v === '1';
        if (typeof old === 'number' && !Number.isFinite(v)) return 'value must be a number';
        setPath(this.config, path, v);
        this.#onConfigChanged(path.split('.')[0]);
        return `${path} set to ${fmt(v)}`;
      }
      case 'diff':
      case 'dump': {
        const flat = flatten(this.config);
        const def = flatten(makeDefaults(this.config.board.target));
        out.push(`# ${cmd} — PRS-FC ${FW_VERSION}`, `# board ${this.config.board.target}`, '');
        for (const [k, v] of Object.entries(flat)) if (cmd === 'dump' || def[k] !== v) out.push(`set ${k} = ${fmt(v)}`);
        if (out.length === 3) out.push('# no changes from defaults');
        out.push('', 'save');
        return out.join('\n');
      }
      case 'save':
        this.saved = structuredClone(this.config);
        this.onPersist(this.saved);
        return 'saved';
      case 'defaults':
        this.config = makeDefaults(this.config.board.target);
        return 'defaults restored (not saved; type save to keep)';
      case 'arm': return this.command({ cmd: 'arm' }).msg;
      case 'disarm': return this.command({ cmd: 'disarm' }).msg;
      case 'rail': {
        const [id, st] = rest;
        if (!RAIL_STATES.includes(st)) return 'usage: rail <id> <on|idle|off>';
        this.setRail(Number(id), st, 'cli');
        return `rail ${id} ${RAIL_STATES[this.rails[Number(id) - 1]]}`;
      }
      case 'rec': return (rest[0] === 'start' ? this.startRecording('cli') : this.stopRecording('cli')).msg;
      case 'log':
        if (rest[0] === 'list') return this.logs.map((l) => `${l.name}  ${(l.size / 1024).toFixed(0)}KB  ${l.durationS.toFixed(0)}s  max ${l.maxAlt.toFixed(0)}m`).join('\n') || 'no logs';
        return (rest[0] === 'start' ? this.startLog('cli') : this.stopLog('cli')).msg;
      case 'pyro':
        return this.config.recovery.pyro.map((p, i) => {
          const bit = 1 << i;
          return `P${i + 1} ${p.name.padEnd(14)} ${p.enabled ? 'enabled ' : 'disabled'} continuity ${this.pyro.cont & bit ? 'yes' : 'no '} fired ${this.pyro.fired & bit ? 'yes' : 'no'}`;
        }).join('\n');
      case 'triggers':
        return [
          ...this.config.triggers.map((t) => `#${t.id} ${t.enabled ? 'on ' : 'off'} ${t.event.type.padEnd(16)} ${t.name}`),
          '',
          `pending: ${this.trig.pending.length ? this.trig.pending.map((p) => `${p.trig.name} in ${((p.at - this.now) / 1000).toFixed(1)}s`).join(', ') : 'none'}`,
        ].join('\n');
      case 'tasks':
        return [
          'task          rate     max(us)  avg(us)',
          'gyro/acc      1000Hz   38       21',
          'estimator     1000Hz   44       30',
          'baro          50Hz     120      85',
          `gps           ${String(this.gps.rateHz).padEnd(5)}Hz  210      140`,
          'rx            250Hz    30       12',
          'osd           12Hz     900      610',
          `blackbox      ${String(this.#logRate()).padEnd(5)}Hz  260      180`,
          `cpu load ${this.cpu}%`,
        ].join('\n');
      case 'reboot':
        setTimeout(() => this.onReboot(rest[0] === 'dfu'), 50);
        return rest[0] === 'dfu' ? 'rebooting to DFU bootloader' : 'rebooting';
      default:
        return `unknown command "${cmd}". type help`;
    }
  }
}
