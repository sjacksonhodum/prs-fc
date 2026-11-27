// Binary telemetry frame (CMD.TELEMETRY), little-endian, packed.
// The firmware must emit fields in exactly this order. See docs/PROTOCOL.md.

export const TELEMETRY_VERSION = 1;

export const TELEMETRY_FIELDS = [
  ['t', 'u32'], // ms since boot
  ['phase', 'u8'], // index into PHASES
  ['flags', 'u8'], // FLAG bits
  ['sensEnabled', 'u16'], // SENSOR bits: configured
  ['sensPresent', 'u16'], // SENSOR bits: detected on bus / talking
  ['sensOk', 'u16'], // SENSOR bits: healthy (fix, link, continuity, ...)
  ['q', 'f32', 4], // attitude quaternion w,x,y,z (body Z = nose, world ENU)
  ['gyro', 'f32', 3], // deg/s body
  ['acc', 'f32', 3], // g body (specific force)
  ['mag', 'f32', 3], // gauss body
  ['pressure', 'f32'], // Pa
  ['baroTemp', 'f32'], // degC
  ['alt', 'f32'], // m AGL (fused)
  ['vspeed', 'f32'], // m/s (fused)
  ['lat', 'i32'], // deg * 1e7
  ['lon', 'i32'], // deg * 1e7
  ['gpsAlt', 'f32'], // m MSL
  ['gspeed', 'f32'], // m/s
  ['course', 'f32'], // deg
  ['fix', 'u8'], // 0 none, 2 2D, 3 3D
  ['sats', 'u8'],
  ['hdop', 'u16'], // * 100
  ['vbat', 'f32'], // V
  ['current', 'f32'], // A
  ['mah', 'f32'], // mAh consumed
  ['rssi', 'i8'], // dBm
  ['lq', 'u8'], // %
  ['snr', 'i8'], // dB
  ['rfMode', 'u8'], // index into RF_MODES
  ['ch', 'u16', 16], // RC channels, us
  ['rails', 'u8', 8], // RAIL_STATES index per rail slot
  ['pyroCont', 'u8'], // continuity bits
  ['pyroFired', 'u8'], // fired bits
  ['recElapsed', 'u32'], // ms recording, 0 if idle
  ['recRemain', 'u32'], // ms until timeout, 0 if no timeout running
  ['logUsed', 'u32'], // bytes
  ['logTotal', 'u32'], // bytes
  ['maxAlt', 'f32'],
  ['maxVel', 'f32'],
  ['maxAcc', 'f32'],
  ['tFlight', 'u32'], // ms since launch, 0 before launch
  ['cpu', 'u8'], // %
  ['loopHz', 'u16'],
  ['mcuTemp', 'f32'],
  ['servo', 'u16', 8], // servo outputs, us (0 = no pulse)
  ['ioIn', 'u8'], // GPIO input levels, bit n = input id n+1 (after invert, with pulse stretch)
  ['ioOut', 'u8'], // GPIO output states
  ['dvr', 'u8'], // bit0 recording (believed), bit1 trigger pulse active, bit2 status input disagrees
];

const SIZES = { u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, f32: 4 };

export const TELEMETRY_SIZE = TELEMETRY_FIELDS.reduce((n, [, type, count = 1]) => n + SIZES[type] * count, 0);

function rd(dv, type, o) {
  switch (type) {
    case 'u8': return dv.getUint8(o);
    case 'i8': return dv.getInt8(o);
    case 'u16': return dv.getUint16(o, true);
    case 'i16': return dv.getInt16(o, true);
    case 'u32': return dv.getUint32(o, true);
    case 'i32': return dv.getInt32(o, true);
    case 'f32': return dv.getFloat32(o, true);
  }
}

function wr(dv, type, o, v) {
  v = Number.isFinite(v) ? v : 0;
  switch (type) {
    case 'u8': return dv.setUint8(o, clampInt(v, 0, 255));
    case 'i8': return dv.setInt8(o, clampInt(v, -128, 127));
    case 'u16': return dv.setUint16(o, clampInt(v, 0, 65535), true);
    case 'i16': return dv.setInt16(o, clampInt(v, -32768, 32767), true);
    case 'u32': return dv.setUint32(o, clampInt(v, 0, 4294967295), true);
    case 'i32': return dv.setInt32(o, clampInt(v, -2147483648, 2147483647), true);
    case 'f32': return dv.setFloat32(o, v, true);
  }
}

const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(v)));

export function encodeTelemetry(obj) {
  const buf = new Uint8Array(TELEMETRY_SIZE);
  const dv = new DataView(buf.buffer);
  let o = 0;
  for (const [name, type, count] of TELEMETRY_FIELDS) {
    if (count) {
      const arr = obj[name] || [];
      for (let i = 0; i < count; i++, o += SIZES[type]) wr(dv, type, o, arr[i] ?? 0);
    } else {
      wr(dv, type, o, obj[name] ?? 0);
      o += SIZES[type];
    }
  }
  return buf;
}

export function decodeTelemetry(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = {};
  let o = 0;
  for (const [name, type, count] of TELEMETRY_FIELDS) {
    if (count) {
      const arr = new Array(count);
      for (let i = 0; i < count; i++, o += SIZES[type]) arr[i] = rd(dv, type, o);
      out[name] = arr;
    } else {
      out[name] = rd(dv, type, o);
      o += SIZES[type];
    }
  }
  out.lat /= 1e7;
  out.lon /= 1e7;
  out.hdop /= 100;
  return out;
}
