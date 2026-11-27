// PRS blackbox log format (v1)
//
//   "PRSLOG1\n"
//   <header JSON>\n         { name, created, board, fw, fields:[{name,type,unit}] }
//   records...
//     0x01 u32 t  <field values, packed per header types>   data sample
//     0x02 u32 t  u8 len  utf8[len]                         event text
//     0x03 u32 t  u8 phase                                  phase change
//
// Little-endian. A log may be truncated mid-record; parsers stop at the last
// complete record.

export const LOG_MAGIC = 'PRSLOG1\n';

const FIELD_GROUPS = {
  attitude: [['q_w', 'f32', ''], ['q_x', 'f32', ''], ['q_y', 'f32', ''], ['q_z', 'f32', '']],
  gyro: [['gyro_x', 'f32', 'deg/s'], ['gyro_y', 'f32', 'deg/s'], ['gyro_z', 'f32', 'deg/s']],
  acc: [['acc_x', 'f32', 'g'], ['acc_y', 'f32', 'g'], ['acc_z', 'f32', 'g']],
  baro: [['pressure', 'f32', 'Pa'], ['alt', 'f32', 'm'], ['vspeed', 'f32', 'm/s'], ['baro_temp', 'f32', 'C']],
  gps: [['lat', 'i32e7', 'deg'], ['lon', 'i32e7', 'deg'], ['gps_alt', 'f32', 'm'], ['gspeed', 'f32', 'm/s'], ['sats', 'u8', ''], ['fix', 'u8', '']],
  power: [['vbat', 'f32', 'V'], ['current', 'f32', 'A'], ['mah', 'f32', 'mAh']],
  rx: [['rssi', 'i8', 'dBm'], ['lq', 'u8', '%']],
  rails: [['rails', 'u16', 'bits']],
  io: [['io_in', 'u8', 'bits'], ['io_out', 'u8', 'bits'], ['dvr', 'u8', 'bits']],
};

export const LOG_FIELD_GROUPS = Object.keys(FIELD_GROUPS);

export function logFieldsFor(groups) {
  const out = [{ name: 'phase', type: 'u8', unit: '' }, { name: 'flags', type: 'u8', unit: '' }];
  for (const g of LOG_FIELD_GROUPS) if (groups[g]) for (const [name, type, unit] of FIELD_GROUPS[g]) out.push({ name, type, unit });
  return out;
}

const SZ = { u8: 1, i8: 1, u16: 2, f32: 4, i32e7: 4 };

export function recordSize(fields) {
  return 5 + fields.reduce((n, f) => n + SZ[f.type], 0);
}

export function encodeHeader(header) {
  return new TextEncoder().encode(LOG_MAGIC + JSON.stringify(header) + '\n');
}

export function encodeSample(fields, t, values) {
  const buf = new Uint8Array(recordSize(fields));
  const dv = new DataView(buf.buffer);
  buf[0] = 1;
  dv.setUint32(1, t, true);
  let o = 5;
  for (const f of fields) {
    const v = Number.isFinite(values[f.name]) ? values[f.name] : 0;
    switch (f.type) {
      case 'u8': dv.setUint8(o, Math.max(0, Math.min(255, Math.round(v)))); break;
      case 'i8': dv.setInt8(o, Math.max(-128, Math.min(127, Math.round(v)))); break;
      case 'u16': dv.setUint16(o, Math.max(0, Math.min(65535, Math.round(v))), true); break;
      case 'f32': dv.setFloat32(o, v, true); break;
      case 'i32e7': dv.setInt32(o, Math.round(v * 1e7), true); break;
    }
    o += SZ[f.type];
  }
  return buf;
}

export function encodeEvent(t, text) {
  const s = new TextEncoder().encode(text).slice(0, 255);
  const buf = new Uint8Array(6 + s.length);
  const dv = new DataView(buf.buffer);
  buf[0] = 2;
  dv.setUint32(1, t, true);
  buf[5] = s.length;
  buf.set(s, 6);
  return buf;
}

export function encodePhase(t, phase) {
  const buf = new Uint8Array(6);
  new DataView(buf.buffer).setUint32(1, t, true);
  buf[0] = 3;
  buf[5] = phase;
  return buf;
}

export function parseLog(bytes) {
  const td = new TextDecoder();
  const magic = td.decode(bytes.subarray(0, LOG_MAGIC.length));
  if (magic !== LOG_MAGIC) throw new Error('Not a PRS log (bad magic)');
  let nl = bytes.indexOf(0x0a, LOG_MAGIC.length);
  if (nl < 0) throw new Error('Truncated header');
  const header = JSON.parse(td.decode(bytes.subarray(LOG_MAGIC.length, nl)));
  const fields = header.fields;
  const columns = Object.fromEntries(fields.map((f) => [f.name, []]));
  const time = [];
  const events = [];
  const phases = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sampleLen = recordSize(fields);
  let o = nl + 1;
  while (o < bytes.length) {
    const type = bytes[o];
    if (type === 1) {
      if (o + sampleLen > bytes.length) break;
      time.push(dv.getUint32(o + 1, true));
      let p = o + 5;
      for (const f of fields) {
        let v;
        switch (f.type) {
          case 'u8': v = dv.getUint8(p); break;
          case 'i8': v = dv.getInt8(p); break;
          case 'u16': v = dv.getUint16(p, true); break;
          case 'f32': v = dv.getFloat32(p, true); break;
          case 'i32e7': v = dv.getInt32(p, true) / 1e7; break;
        }
        columns[f.name].push(v);
        p += SZ[f.type];
      }
      o += sampleLen;
    } else if (type === 2) {
      if (o + 6 > bytes.length) break;
      const len = bytes[o + 5];
      if (o + 6 + len > bytes.length) break;
      events.push({ t: dv.getUint32(o + 1, true), text: td.decode(bytes.subarray(o + 6, o + 6 + len)) });
      o += 6 + len;
    } else if (type === 3) {
      if (o + 6 > bytes.length) break;
      phases.push({ t: dv.getUint32(o + 1, true), phase: bytes[o + 5] });
      o += 6;
    } else break; // corrupt / erased flash (0xff)
  }
  return { header, fields, time, columns, events, phases };
}
