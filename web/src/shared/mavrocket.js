// PRS-FC over MAVLink: messages -> ground-station fields, ground-station
// commands -> COMMAND_LONG, and the simulator's MAVLink downlink. Mirrors
// firmware/src/mav_link.cpp.
import { encode, MAV_CMD, PRS_SYSID } from './mavlink.js';
import { phaseOf, webFlags, STATUS_FLAGS } from './prs3.js';
import { PHASES } from './constants.js';

export function quatFromEuler(roll, pitch, yaw) {
  const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2);
  const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
  return [cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy];
}

function eulerFromQuat([w, x, y, z]) {
  return {
    roll: Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)),
    pitch: Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x)))),
    yaw: Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)),
  };
}

// RADIO_STATUS: SiK reports its own 0-255 scale with noise figures, ELRS the RSSI as positive dBm.
export function radioRssi(f) {
  const sik = f.noise || f.remnoise;
  const dbm = (v) => (sik ? Math.round(v / 1.9 - 127) : -v);
  return { rssi: dbm(f.rssi), remRssi: dbm(f.remrssi), txbuf: f.txbuf };
}

// One MAVLink message from the rocket -> { fields } | { event } | { ack } | { radio } | null.
export function mavToFields(m) {
  if (m.sysid !== PRS_SYSID && m.name !== 'RADIO_STATUS') return null;
  const f = m.fields;
  switch (m.name) {
    case 'HEARTBEAT':
      if (f.type !== 9) return null;
      return { fields: { phase: phaseOf(f.custom_mode), armed: !!(f.base_mode & 128) } };
    case 'SYS_STATUS':
      return { fields: { vbat: f.voltage_battery / 1000, cpu: f.load / 10 } };
    case 'ATTITUDE':
      return { fields: { q: quatFromEuler(f.roll, f.pitch, f.yaw) } };
    case 'GLOBAL_POSITION_INT': {
      const out = { alt: f.relative_alt / 1000, vspeed: -f.vz / 100, gspeed: Math.hypot(f.vx, f.vy) / 100 };
      if (f.lat || f.lon) { out.lat = f.lat * 1e-7; out.lon = f.lon * 1e-7; }
      if (f.hdg !== 65535) out.course = f.hdg / 100;
      return { fields: out };
    }
    case 'GPS_RAW_INT':
      return { fields: { sats: f.satellites_visible, fix: f.fix_type >= 3 ? 3 : f.fix_type === 2 ? 2 : 0, gpsAlt: f.alt / 1000, hdop: f.eph === 65535 ? undefined : f.eph / 100 } };
    case 'VFR_HUD':
      return { fields: { alt: f.alt, vspeed: f.climb } };
    case 'SCALED_PRESSURE':
      return { fields: { pressure: f.press_abs * 100, baroTemp: f.temperature / 100 } };
    case 'NAMED_VALUE_FLOAT': {
      const k = { MAXALT: 'maxAlt', MAXVEL: 'maxVel', MAXACC: 'maxAcc', PADDIST: 'padDist' }[f.name];
      return k ? { fields: { [k]: f.value } } : null;
    }
    case 'NAMED_VALUE_INT': {
      if (f.name === 'LOGPCT') return { fields: { logPct: f.value } };
      if (f.name === 'REC') return { fields: { recording: !!f.value } };
      if (f.name === 'OUTPUTS') return { fields: { outputs: [0, 1, 2, 3, 4].map((i) => !!(f.value & (1 << i))) } };
      if (f.name === 'FLAGS') return { fields: { flags: webFlags(f.value), fcFlags: f.value, sim: !!(f.value & STATUS_FLAGS.SIM), findMe: !!(f.value & STATUS_FLAGS.FINDME) } };
      return null;
    }
    case 'STATUSTEXT':
      return { event: { text: f.text, severity: f.severity, seq: m.seq } };
    case 'COMMAND_ACK':
      return { ack: { command: f.command, result: f.result } };
    case 'RADIO_STATUS':
      return { radio: radioRssi(f) };
    default:
      return null;
  }
}

// Ground-station command (GS_COMMANDS entry) -> COMMAND_LONG params, or null if not on MAVLink.
export function mavCommand(def, arg = 0) {
  const k = def.key;
  const p = [0, 0, 0, 0, 0, 0, 0];
  let cmd;
  switch (k) {
    case 'arm': cmd = MAV_CMD.ARM_DISARM; p[0] = 1; break;
    case 'disarm': cmd = MAV_CMD.ARM_DISARM; break;
    case 'rec_start': cmd = MAV_CMD.VIDEO_START; break;
    case 'rec_stop': cmd = MAV_CMD.VIDEO_STOP; break;
    case 'beacon_on': cmd = MAV_CMD.LOCATOR_BEEPER; p[0] = 1; break;
    case 'beacon_off': cmd = MAV_CMD.LOCATOR_BEEPER; break;
    case 'ping': cmd = MAV_CMD.REQUEST_MESSAGE; p[0] = 0; break;
    case 'zero_alt': cmd = MAV_CMD.CALIBRATION; p[2] = 1; break;
    case 'log_start': cmd = MAV_CMD.LOGGING_START; break;
    case 'log_stop': cmd = MAV_CMD.LOGGING_STOP; break;
    case 'output': cmd = MAV_CMD.SET_RELAY; p[0] = (arg & 0xff) - 1; p[1] = arg & 0x100 ? 1 : 0; break;
    default: return null;
  }
  return { command: cmd, params: p };
}

export function commandLong({ command, params }, { seq = 0, confirmation = 0 } = {}) {
  const [param1, param2, param3, param4, param5, param6, param7] = params;
  return encode('COMMAND_LONG', { target_system: PRS_SYSID, target_component: 1, command, confirmation, param1, param2, param3, param4, param5, param6, param7 }, { seq });
}

export function gcsHeartbeat(seq = 0) {
  return encode('HEARTBEAT', { type: 6, autopilot: 8, base_mode: 0, custom_mode: 0, system_status: 4, mavlink_version: 3 }, { seq });
}

// The simulator's MAVLink downlink: the same message set as the firmware,
// built from the simulated FC's telemetry frame.
const PHASE_TO_STATE = { SAFE: 2, PAD: 2, BOOST: 3, COAST: 4, APOGEE: 4, DROGUE: 5, MAIN: 5, LANDED: 6 };
export function simMavFrames(t, seq, events = []) {
  const opt = () => ({ seq: seq.n++ & 0xff, sys: PRS_SYSID, comp: 1 });
  const state = PHASE_TO_STATE[PHASES[t.phase]] ?? 2;
  const { roll, pitch, yaw } = eulerFromQuat(t.q || [1, 0, 0, 0]);
  const out = [
    encode('HEARTBEAT', { type: 9, autopilot: 0, base_mode: 1 | (t.flags & 1 ? 128 : 0), custom_mode: state, system_status: state >= 3 && state <= 5 ? 4 : 3, mavlink_version: 3 }, opt()),
    encode('SYS_STATUS', { voltage_battery: Math.round(t.vbat * 1000), load: t.cpu * 10, battery_remaining: -1, current_battery: -1 }, opt()),
    encode('ATTITUDE', { time_boot_ms: t.t, roll, pitch, yaw }, opt()),
    encode('GLOBAL_POSITION_INT', { time_boot_ms: t.t, lat: Math.round(t.lat * 1e7), lon: Math.round(t.lon * 1e7), alt: Math.round(t.gpsAlt * 1000), relative_alt: Math.round(t.alt * 1000), vz: Math.round(-t.vspeed * 100), hdg: 65535 }, opt()),
    encode('GPS_RAW_INT', { fix_type: t.fix >= 3 ? 3 : t.fix, lat: Math.round(t.lat * 1e7), lon: Math.round(t.lon * 1e7), alt: Math.round(t.gpsAlt * 1000), eph: t.hdop ? Math.round(t.hdop * 100) : 65535, epv: 65535, satellites_visible: t.sats, cog: 65535 }, opt()),
    encode('NAMED_VALUE_FLOAT', { time_boot_ms: t.t, name: 'MAXALT', value: t.maxAlt }, opt()),
    encode('NAMED_VALUE_INT', { time_boot_ms: t.t, name: 'FLAGS', value: (t.flags & 1 ? STATUS_FLAGS.ARMED : 0) | STATUS_FLAGS.SIM }, opt()),
    ...events.map((text) => encode('STATUSTEXT', { severity: 6, text }, opt())),
  ];
  return out;
}
