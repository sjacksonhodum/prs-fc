// ProjectRocketship-3 (Foxeer H743 firmware) wire formats, web side.
// Mirror of firmware/lib/RocketCore/src/{rocket_proto,logrec}.h and
// firmware/tools/ground/rocket_protocol.py. Keep the three in sync.
//
// ELRS downlink: CRSF frames of type 0x80, first payload byte is a sub-type:
//   'F' 0x46 fast telemetry, 'S' 0x53 status, 'E' 0x45 event text
// ELRS uplink: a CRSF MSP_WRITE (0x7C) extended frame carrying MSP v1
//   command 250 with {cmd u8, key u16, arg i32, seq u8}.
// Everything inside the payloads is little-endian.
import { crc8 } from './msp.js';
import { FLAG } from './constants.js';
import { LOG_MAGIC, encodeHeader, encodeSample, encodeEvent, encodePhase, parseLog } from './logformat.js';

export const CRSF_CUSTOM = 0x80;
export const CRSF_MSP_WRITE = 0x7c;
export const MSP_ROCKET_CMD = 250;
export const DANGER_KEY = 0x5afe;

export const SUB_FAST = 0x46;
export const SUB_STATUS = 0x53;
export const SUB_EVENT = 0x45;

export const FLIGHT_STATES = ['BOOT', 'CALIB', 'PAD', 'BOOST', 'COAST', 'DESCENT', 'LANDED'];
// Firmware state -> configurator phase index (constants.js PHASES). There are
// no parachute stages in this firmware, so the descent shows as DROGUE.
const STATE_TO_PHASE = [0, 0, 1, 2, 3, 5, 7];
export const phaseOf = (state) => STATE_TO_PHASE[state] ?? 0;

export const STATUS_FLAGS = {
  IMU_OK: 1 << 0, BARO_OK: 1 << 1, GPS_PRESENT: 1 << 2, GPS_FIX: 1 << 3, FLASH_OK: 1 << 4,
  LOGGING: 1 << 5, LOG_FULL: 1 << 6, LINK: 1 << 7, ARMED: 1 << 8, ACCEL_SAT: 1 << 9,
  LOW_BATT: 1 << 10, WARM_RESTART: 1 << 11, PAD_POS_SET: 1 << 12, OSD_LINK: 1 << 13,
  FINDME: 1 << 14, SIM: 1 << 15,
};

export const EVENT_CODES = {
  1: 'boot', 2: 'calibrated', 3: 'launch', 4: 'burnout', 5: 'apogee', 6: 'landed', 7: 'false_launch',
  8: 'sensor_fail', 9: 'sensor_recover', 10: 'log_full', 11: 'warm_restart', 12: 'cmd_ack',
  13: 'cmd_reject', 14: 'gps_fix', 15: 'gps_lost', 16: 'low_batt', 17: 'arm', 18: 'disarm', 19: 'info',
};

export const COMMANDS = { PING: 1, ZERO_BARO: 2, LOG_START: 3, LOG_STOP: 4, FINDME: 5, ERASE_LOG: 6, REBOOT: 7, ARM: 8, SIM_START: 9, RECORD: 10 };

// Firmware status flags -> configurator FLAG bits.
export function webFlags(f) {
  let out = 0;
  if (f & STATUS_FLAGS.ARMED) out |= FLAG.ARMED;
  if (f & STATUS_FLAGS.LOGGING) out |= FLAG.LOGGING;
  if (f & STATUS_FLAGS.SIM) out |= FLAG.SIM;
  return out;
}

const txt = new TextDecoder();

// payload = CRSF 0x80 payload (sub-type first). Returns a typed object or null.
export function decodeCustom(p) {
  if (!p || !p.length) return null;
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const sub = p[0];
  if (sub === SUB_FAST && p.length >= 45) {
    let o = 1;
    const u8 = () => dv.getUint8(o++);
    const u16 = () => { const v = dv.getUint16(o, true); o += 2; return v; };
    const i16 = () => { const v = dv.getInt16(o, true); o += 2; return v; };
    const u32 = () => { const v = dv.getUint32(o, true); o += 4; return v; };
    const i32 = () => { const v = dv.getInt32(o, true); o += 4; return v; };
    return {
      type: 'fast', seq: u8(), tMs: u32(), state: u8(), flags: u16(),
      alt: i32() / 100, vel: i16() / 10,
      acc: [i16() / 1000, i16() / 1000, i16() / 1000],
      gyro: [i16() / 10, i16() / 10, i16() / 10],
      pressure: u32(), tilt: u16() / 100, vbat: u16() / 1000, vacc: i16() / 1000,
      q: [i16() / 10000, i16() / 10000, i16() / 10000, i16() / 10000],
    };
  }
  if (sub === SUB_STATUS && p.length >= 56) {
    let o = 1;
    const u8 = () => dv.getUint8(o++);
    const i8 = () => dv.getInt8(o++);
    const u16 = () => { const v = dv.getUint16(o, true); o += 2; return v; };
    const i16 = () => { const v = dv.getInt16(o, true); o += 2; return v; };
    const u32 = () => { const v = dv.getUint32(o, true); o += 4; return v; };
    const i32 = () => { const v = dv.getInt32(o, true); o += 4; return v; };
    return {
      type: 'status', seq: u8(), tMs: u32(), lat: i32() / 1e7, lon: i32() / 1e7, gpsAlt: i32() / 10,
      gspeed: u16() / 100, heading: u16() / 100, sats: u8(), fixType: u8(), hdop: u8() / 10,
      maxAlt: i32() / 100, maxVel: i16() / 10, maxAcc: u16() / 1000, baroTemp: i16() / 100,
      current: i16() / 100, mah: u16(), flashPct: u8(), rssi: i8(), lq: u8(), resetReason: u8(),
      errorCount: u8(), padDist: u16(), padBearing: u16(), gpsUnix: u32(), apogeeTime: u16() / 10,
      flightTime: u16() / 10,
      // bit 0 recording, bits 1..5 power board CH1..CH5 on (absent in older firmware)
      io: p.length >= 57 ? u8() : null,
    };
  }
  if (sub === SUB_EVENT && p.length >= 12) {
    return {
      type: 'event', seq: p[1], tMs: dv.getUint32(2, true), severity: p[6], code: p[7],
      codeName: EVENT_CODES[p[7]] || 'info', value: dv.getInt32(8, true),
      text: txt.decode(p.subarray(12, Math.min(p.length, 12 + 32))).replace(/\0.*$/, ''),
    };
  }
  return null;
}

// Decoded custom frame -> ground-station fields (gshub).
export function customToFields(m) {
  if (!m) return null;
  if (m.type === 'fast') {
    return {
      phase: phaseOf(m.state), flightState: FLIGHT_STATES[m.state] || '?', flags: webFlags(m.flags), fcFlags: m.flags,
      alt: m.alt, vspeed: m.vel, acc: m.acc, gyro: m.gyro, pressure: m.pressure, tilt: m.tilt,
      vbat: m.vbat, q: m.q, sim: !!(m.flags & STATUS_FLAGS.SIM), findMe: !!(m.flags & STATUS_FLAGS.FINDME),
    };
  }
  if (m.type === 'status') {
    const out = {
      sats: m.sats, fix: m.fixType, hdop: m.hdop, maxAlt: m.maxAlt, maxVel: m.maxVel, maxAcc: m.maxAcc,
      baroTemp: m.baroTemp, current: m.current, mah: m.mah, logPct: m.flashPct, rssi: m.rssi, lq: m.lq,
      padDist: m.padDist, padBearing: m.padBearing, tFlight: m.flightTime * 1000, gspeed: m.gspeed, course: m.heading,
      ...(m.io != null ? { recording: !!(m.io & 1), outputs: [1, 2, 3, 4, 5].map((i) => !!(m.io & (1 << i))) } : {}),
      gpsAlt: m.gpsAlt,
    };
    if (m.lat || m.lon) { out.lat = m.lat; out.lon = m.lon; }
    return out;
  }
  return null;
}

// Full CRSF frame (sync, len, type, payload, crc) for an uplink command.
export function buildCommandFrame({ cmd, key = 0, arg = 0, seq = 0 }) {
  const data = new Uint8Array(8);
  const dv = new DataView(data.buffer);
  dv.setUint8(0, cmd);
  dv.setUint16(1, key, true);
  dv.setInt32(3, arg, true);
  dv.setUint8(7, seq & 0xff);
  let x = data.length ^ MSP_ROCKET_CMD;
  for (const b of data) x ^= b;
  // payload: dest, origin, MSP status (v1, start, single chunk, seq), size, cmd, data, xor
  const payload = [0xc8, 0xea, 0x30 | (seq & 0x0f), data.length, MSP_ROCKET_CMD, ...data, x];
  const out = new Uint8Array(payload.length + 4);
  out[0] = 0xc8;
  out[1] = payload.length + 2;
  out[2] = CRSF_MSP_WRITE;
  out.set(payload, 3);
  let c = crc8(0, CRSF_MSP_WRITE);
  for (const b of payload) c = crc8(c, b);
  out[out.length - 1] = c;
  return out;
}

// ---- flash log (64-byte records, firmware/lib/RocketCore/src/logrec.h) ----

export const LOGREC_SIZE = 64;
const T_SAMPLE = 1, T_EVENT = 2, T_SESSION = 3, T_SYSTEM = 4;

function crc16(d, n) {
  let c = 0xffff;
  for (let i = 0; i < n; i++) {
    c ^= d[i] << 8;
    for (let b = 0; b < 8; b++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

export function logrecValid(r) {
  if (r[0] === 0xff || r[0] === 0) return false;
  const c = crc16(r, LOGREC_SIZE - 2);
  return r[62] === (c & 0xff) && r[63] === c >> 8;
}

const cstr = (b) => { const z = b.indexOf(0); return txt.decode(z < 0 ? b : b.subarray(0, z)); };

export function decodeLogrec(r) {
  const dv = new DataView(r.buffer, r.byteOffset, LOGREC_SIZE);
  if (r[0] === T_SAMPLE) {
    let o = 2;
    const u8 = () => dv.getUint8(o++);
    const i8 = () => dv.getInt8(o++);
    const u16 = () => { const v = dv.getUint16(o, true); o += 2; return v; };
    const i16 = () => { const v = dv.getInt16(o, true); o += 2; return v; };
    const u32 = () => { const v = dv.getUint32(o, true); o += 4; return v; };
    const i32 = () => { const v = dv.getInt32(o, true); o += 4; return v; };
    return {
      type: 'sample', tMs: u32(), state: u8(), flags: u16(), alt: i32() / 100, vel: i16() / 10, pressure: u32(),
      baroTemp: i16() / 100, acc: [i16() / 1000, i16() / 1000, i16() / 1000], gyro: [i16() / 10, i16() / 10, i16() / 10],
      q: [i16() / 1e4, i16() / 1e4, i16() / 1e4, i16() / 1e4], lat: i32() / 1e7, lon: i32() / 1e7, gpsAlt: i16(),
      sats: u8(), vbat: u16() / 1000, current: i16() / 100, tilt: u16() / 100, fixType: u8(), rssi: i8(), lq: u8(),
    };
  }
  if (r[0] === T_EVENT) {
    return { type: 'event', tMs: dv.getUint32(2, true), code: r[6], severity: r[7], state: r[8], value: dv.getInt32(9, true), text: cstr(r.subarray(13, 53)) };
  }
  if (r[0] === T_SYSTEM) {
    const temp = (o) => { const v = dv.getInt16(o, true); return v === -32768 ? NaN : v / 100; };
    return {
      type: 'system', tMs: dv.getUint32(2, true), rails: r[6], io: r[7], recording: !!(r[7] & 1), airUnit: !!(r[7] & 2), armed: !!(r[7] & 4),
      cpu: r[8], mcuTemp: temp(9), imuTemp: temp(11), imuHz: dv.getUint16(13, true), loopHz: dv.getUint32(15, true),
      errors: r[19], snr: dv.getInt8(20), flashPct: r[21],
    };
  }
  if (r[0] === T_SESSION) {
    return { type: 'session', tMs: dv.getUint32(2, true), fw: r[6], resetReason: r[7], bootCount: dv.getUint16(8, true), note: cstr(r.subarray(20, 43)) };
  }
  return null;
}

// Raw flash dump from this firmware? (no PRSLOG1 magic, first record valid)
export function isLogrecDump(bytes) {
  if (bytes.length < LOGREC_SIZE) return false;
  const magic = new TextEncoder().encode(LOG_MAGIC);
  if (magic.every((b, i) => bytes[i] === b)) return false;
  return logrecValid(bytes.subarray(0, LOGREC_SIZE));
}

const LOG_FIELDS = [
  ['phase', 'u8', ''], ['flags', 'u8', ''],
  ['q_w', 'f32', ''], ['q_x', 'f32', ''], ['q_y', 'f32', ''], ['q_z', 'f32', ''],
  ['gyro_x', 'f32', 'deg/s'], ['gyro_y', 'f32', 'deg/s'], ['gyro_z', 'f32', 'deg/s'],
  ['acc_x', 'f32', 'g'], ['acc_y', 'f32', 'g'], ['acc_z', 'f32', 'g'],
  ['pressure', 'f32', 'Pa'], ['alt', 'f32', 'm'], ['vspeed', 'f32', 'm/s'], ['baro_temp', 'f32', 'C'],
  ['lat', 'i32e7', 'deg'], ['lon', 'i32e7', 'deg'], ['gps_alt', 'f32', 'm'], ['gspeed', 'f32', 'm/s'], ['sats', 'u8', ''], ['fix', 'u8', ''],
  ['vbat', 'f32', 'V'], ['current', 'f32', 'A'], ['mah', 'f32', 'mAh'],
  ['rssi', 'i8', 'dBm'], ['lq', 'u8', '%'],
].map(([name, type, unit]) => ({ name, type, unit }));

// From the 10 Hz system records (firmware with T_SYSTEM): held between records.
const SYS_FIELDS = [
  ['recording', 'u8', ''], ['air_unit', 'u8', ''], ['armed', 'u8', ''],
  ['rail_1', 'u8', ''], ['rail_2', 'u8', ''], ['rail_3', 'u8', ''], ['rail_4', 'u8', ''], ['rail_5', 'u8', ''],
  ['cpu', 'u8', '%'], ['mcu_temp', 'f32', 'C'], ['imu_temp', 'f32', 'C'], ['imu_hz', 'u16', 'Hz'], ['snr', 'i8', 'dB'],
].map(([name, type, unit]) => ({ name, type, unit }));

function sysValues(d) {
  const v = { recording: +d.recording, air_unit: +d.airUnit, armed: +d.armed, cpu: d.cpu, mcu_temp: d.mcuTemp, imu_temp: d.imuTemp, imu_hz: d.imuHz, snr: d.snr };
  for (let ch = 1; ch <= 5; ch++) v[`rail_${ch}`] = (d.rails >> (ch - 1)) & 1;
  return v;
}

// Convert a raw flash dump into the configurator's PRSLOG1 format so the Logs
// tab can plot it. Each boot ("session" record) restarts the firmware clock,
// so time is made continuous across sessions. Bad-CRC records are skipped.
export function logrecToPrslog(bytes, { name = 'FLASH', board = 'FOXEER_H743' } = {}) {
  const chunks = [];
  let offset = 0, lastT = 0, lastPhase = -1, sessions = 0, bad = 0;
  const body = [];
  // Seed the held system values from the first system record (and each
  // temperature from its first valid reading) so charts don't start at zero.
  let sys = null;
  for (let i = 0; i + LOGREC_SIZE <= bytes.length; i += LOGREC_SIZE) {
    const r = bytes.subarray(i, i + LOGREC_SIZE);
    if (r[0] === 0xff) break;
    if (r[0] !== T_SYSTEM || !logrecValid(r)) continue;
    const d = sysValues(decodeLogrec(r));
    if (!sys) sys = d;
    for (const k of ['mcu_temp', 'imu_temp']) if (!Number.isFinite(sys[k]) && Number.isFinite(d[k])) sys[k] = d[k];
    if (Number.isFinite(sys.mcu_temp) && Number.isFinite(sys.imu_temp)) break;
  }
  const fields = sys ? [...LOG_FIELDS, ...SYS_FIELDS] : LOG_FIELDS;
  let lastSys = null;
  for (let i = 0; i + LOGREC_SIZE <= bytes.length; i += LOGREC_SIZE) {
    const r = bytes.subarray(i, i + LOGREC_SIZE);
    if (r[0] === 0xff) break;                    // erased: end of log
    if (!logrecValid(r)) { bad++; continue; }
    const d = decodeLogrec(r);
    if (!d) continue;
    if (d.type === 'session') {
      offset = lastT + (sessions ? 1000 : 0);
      sessions++;
      body.push(encodeEvent(offset, `SESSION ${d.note} (boot #${d.bootCount})`));
      continue;
    }
    const t = offset + d.tMs;
    lastT = Math.max(lastT, t);
    if (d.type === 'event') { body.push(encodeEvent(t, d.text)); continue; }
    if (d.type === 'system') {
      const v = sysValues(d);
      // Rail switches show as events on the charts (recording already has its own).
      if (lastSys) {
        for (let ch = 1; ch <= 5; ch++) {
          const k = `rail_${ch}`;
          if (v[k] !== lastSys[k]) body.push(encodeEvent(t, `OUTPUT ${ch} ${v[k] ? 'ON' : 'OFF'}`));
        }
      }
      lastSys = v;
      for (const [k, x] of Object.entries(v)) if (Number.isFinite(x)) sys[k] = x;
      continue;
    }
    const phase = phaseOf(d.state);
    if (phase !== lastPhase) { body.push(encodePhase(t, phase)); lastPhase = phase; }
    const v = {
      phase, flags: webFlags(d.flags),
      q_w: d.q[0], q_x: d.q[1], q_y: d.q[2], q_z: d.q[3],
      gyro_x: d.gyro[0], gyro_y: d.gyro[1], gyro_z: d.gyro[2],
      acc_x: d.acc[0], acc_y: d.acc[1], acc_z: d.acc[2],
      pressure: d.pressure, alt: d.alt, vspeed: d.vel, baro_temp: d.baroTemp,
      lat: d.lat, lon: d.lon, gps_alt: d.gpsAlt, gspeed: 0, sats: d.sats, fix: d.fixType,
      vbat: d.vbat, current: d.current, mah: 0, rssi: d.rssi, lq: d.lq,
      ...sys,
    };
    body.push(encodeSample(fields, t, v));
  }
  chunks.push(encodeHeader({ name, created: null, board, fw: 'PRS3', fields, startReason: 'flash', tStart: 0, badRecords: bad }));
  chunks.push(...body);
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// Parse either log format: the configurator's PRSLOG1 or this firmware's raw dump.
export function parseAnyLog(bytes, opts) {
  return parseLog(isLogrecDump(bytes) ? logrecToPrslog(bytes, opts) : bytes);
}
