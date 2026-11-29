// CRSF telemetry frames the FC sends to an ELRS / Crossfire receiver, which
// relays them to the transmitter (EdgeTX "Discover sensors").
//   0xC8 <len> <type> <payload…> <crc8 poly 0xD5 over type+payload>
// Multi-byte fields are big-endian, per the CRSF spec.
import { crc8 } from './msp.js';
import { PHASES, FLAG } from './constants.js';

export const CRSF_FRAMES = {
  gps: { type: 0x02, label: 'GPS', desc: 'Position, ground speed, heading, GPS altitude, satellites', size: 15 },
  vario: { type: 0x07, label: 'Vario', desc: 'Vertical speed only (use Baro altitude instead if you can)', size: 2 },
  battery: { type: 0x08, label: 'Battery', desc: 'Voltage, current, used capacity, remaining %', size: 8 },
  baro: { type: 0x09, label: 'Baro altitude', desc: 'Barometric altitude and vertical speed', size: 4 },
  attitude: { type: 0x1e, label: 'Attitude', desc: 'Pitch, roll, yaw', size: 6 },
  flightmode: { type: 0x21, label: 'Flight mode', desc: 'Flight phase as text, * when disarmed', size: 8 },
};
const BY_TYPE = Object.fromEntries(Object.entries(CRSF_FRAMES).map(([k, v]) => [v.type, k]));

// Receiver-originated sensors the radio also shows (not sent by the FC).
export const RX_SENSORS = [
  ['1RSS', 'dBm', (t) => t.rssi],
  ['RQly', '%', (t) => t.lq],
  ['RSNR', 'dB', (t) => t.snr],
];

function frame(type, payload) {
  const out = new Uint8Array(payload.length + 4);
  out[0] = 0xc8;
  out[1] = payload.length + 2;
  out[2] = type;
  out.set(payload, 3);
  let c = crc8(0, type);
  for (const b of payload) c = crc8(c, b);
  out[out.length - 1] = c;
  return out;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));

function eulerRad([w, x, y, z]) {
  return [
    Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x)))),
    Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)),
    Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)),
  ];
}

// `t` uses the decoded telemetry field names (lat/lon in degrees).
export function buildCrsf(kind, t, { capacityMah = 1000 } = {}) {
  const p = new Uint8Array(CRSF_FRAMES[kind].size);
  const dv = new DataView(p.buffer);
  switch (kind) {
    case 'gps':
      dv.setInt32(0, Math.round(t.lat * 1e7));
      dv.setInt32(4, Math.round(t.lon * 1e7));
      dv.setUint16(8, clamp(t.gspeed * 36, 0, 65535)); // km/h * 10
      dv.setUint16(10, clamp(t.course * 100, 0, 35999));
      dv.setUint16(12, clamp(t.gpsAlt + 1000, 0, 65535));
      dv.setUint8(14, t.sats);
      break;
    case 'vario':
      dv.setInt16(0, clamp(t.vspeed * 100, -32768, 32767));
      break;
    case 'battery': {
      dv.setUint16(0, clamp(t.vbat * 10, 0, 65535));
      dv.setUint16(2, clamp(t.current * 10, 0, 65535));
      const mah = clamp(t.mah, 0, 0xffffff);
      p[4] = mah >> 16;
      p[5] = (mah >> 8) & 0xff;
      p[6] = mah & 0xff;
      p[7] = clamp(100 - (100 * t.mah) / capacityMah, 0, 100);
      break;
    }
    case 'baro': {
      // Betaflight encoding: decimetres + 10000 when it fits, else metres with bit 15 set
      const dm = Math.round(t.alt * 10) + 10000;
      dv.setUint16(0, dm < 0x8000 ? clamp(dm, 0, 0x7fff) : 0x8000 | clamp(t.alt, 0, 0x7fff));
      dv.setInt16(2, clamp(t.vspeed * 100, -32768, 32767));
      break;
    }
    case 'attitude': {
      const [pitch, roll, yaw] = eulerRad(t.q);
      dv.setInt16(0, clamp(pitch * 10000, -32768, 32767));
      dv.setInt16(2, clamp(roll * 10000, -32768, 32767));
      dv.setInt16(4, clamp(yaw * 10000, -32768, 32767));
      break;
    }
    case 'flightmode': {
      const s = `${PHASES[t.phase] || 'SAFE'}${t.flags & FLAG.ARMED ? '' : '*'}`.slice(0, 7);
      const bytes = new TextEncoder().encode(s);
      return frame(0x21, new Uint8Array([...bytes, 0]));
    }
  }
  return frame(CRSF_FRAMES[kind].type, p);
}

// Returns { kind, crcOk, sensors: [[name, value, unit]] }
export function decodeCrsf(bytes) {
  const len = bytes[1];
  const type = bytes[2];
  const payload = bytes.subarray(3, 3 + len - 2);
  let c = crc8(0, type);
  for (const b of payload) c = crc8(c, b);
  const crcOk = c === bytes[1 + len];
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const kind = BY_TYPE[type];
  const s = [];
  const minLen = { gps: 15, vario: 2, battery: 8, attitude: 6 }[kind] ?? 0;
  if (payload.length < minLen) return { kind, type, crcOk: false, sensors: s };
  switch (kind) {
    case 'gps':
      s.push(['GPS', `${(dv.getInt32(0) / 1e7).toFixed(6)}, ${(dv.getInt32(4) / 1e7).toFixed(6)}`, '']);
      s.push(['GSpd', (dv.getUint16(8) / 10).toFixed(1), 'km/h']);
      s.push(['Hdg', (dv.getUint16(10) / 100).toFixed(0), '°']);
      s.push(['GAlt', String(dv.getUint16(12) - 1000), 'm']);
      s.push(['Sats', String(dv.getUint8(14)), '']);
      break;
    case 'vario':
      s.push(['VSpd', (dv.getInt16(0) / 100).toFixed(2), 'm/s']);
      break;
    case 'battery':
      s.push(['RxBt', (dv.getUint16(0) / 10).toFixed(1), 'V']);
      s.push(['Curr', (dv.getUint16(2) / 10).toFixed(1), 'A']);
      s.push(['Capa', String((payload[4] << 16) | (payload[5] << 8) | payload[6]), 'mAh']);
      s.push(['Bat%', String(payload[7]), '%']);
      break;
    case 'baro': {
      // 4 bytes (Betaflight: altitude + vertical speed) or 2 bytes (altitude
      // only, as the Foxeer firmware sends it).
      if (payload.length < 2) break;
      const raw = dv.getUint16(0);
      const alt = raw & 0x8000 ? raw & 0x7fff : (raw - 10000) / 10;
      s.push(['Alt', alt.toFixed(1), 'm']);
      if (payload.length >= 4) s.push(['VSpd', (dv.getInt16(2) / 100).toFixed(2), 'm/s']);
      break;
    }
    case 'attitude': {
      const d = (v) => ((v / 10000) * 180) / Math.PI;
      s.push(['Ptch', d(dv.getInt16(0)).toFixed(1), '°']);
      s.push(['Roll', d(dv.getInt16(2)).toFixed(1), '°']);
      s.push(['Yaw', d(dv.getInt16(4)).toFixed(1), '°']);
      break;
    }
    case 'flightmode': {
      const end = payload.indexOf(0);
      s.push(['FM', new TextDecoder().decode(payload.subarray(0, end < 0 ? payload.length : end)), '']);
      break;
    }
  }
  return { kind, type, crcOk, sensors: s };
}

export const toHex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');
export const fromHex = (s) => new Uint8Array(s.split(' ').filter(Boolean).map((x) => parseInt(x, 16)));
