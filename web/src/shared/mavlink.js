// MAVLink 2 codec (sends v2, reads v1 and v2) for the messages in
// mavlink-msgs.js, which is generated from pymavlink by firmware/tools/gen_mavlink.py.
import { MSGS, ID } from './mavlink-msgs.js';

export { MSGS, ID };

const SIZE = { uint8_t: 1, int8_t: 1, char: 1, uint16_t: 2, int16_t: 2, uint32_t: 4, int32_t: 4, float: 4, uint64_t: 8, int64_t: 8, double: 8 };

export function crcAccumulate(b, crc) {
  let t = (b ^ (crc & 0xff)) & 0xff;
  t = (t ^ (t << 4)) & 0xff;
  return ((crc >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xffff;
}

function crcOf(bytes, start, end, extra) {
  let c = 0xffff;
  for (let i = start; i < end; i++) c = crcAccumulate(bytes[i], c);
  return crcAccumulate(extra, c);
}

export function payloadLength(def) {
  return def.fields.reduce((n, [, t, len]) => n + SIZE[t] * Math.max(1, len), 0);
}

function writeField(dv, off, type, v) {
  switch (type) {
    case 'uint8_t': case 'char': dv.setUint8(off, v); break;
    case 'int8_t': dv.setInt8(off, v); break;
    case 'uint16_t': dv.setUint16(off, v, true); break;
    case 'int16_t': dv.setInt16(off, v, true); break;
    case 'uint32_t': dv.setUint32(off, v >>> 0, true); break;
    case 'int32_t': dv.setInt32(off, v, true); break;
    case 'float': dv.setFloat32(off, v, true); break;
    case 'double': dv.setFloat64(off, v, true); break;
    case 'uint64_t': dv.setBigUint64(off, BigInt(Math.round(v)), true); break;
    case 'int64_t': dv.setBigInt64(off, BigInt(Math.round(v)), true); break;
  }
}

function readField(dv, off, type) {
  switch (type) {
    case 'uint8_t': case 'char': return dv.getUint8(off);
    case 'int8_t': return dv.getInt8(off);
    case 'uint16_t': return dv.getUint16(off, true);
    case 'int16_t': return dv.getInt16(off, true);
    case 'uint32_t': return dv.getUint32(off, true);
    case 'int32_t': return dv.getInt32(off, true);
    case 'float': return dv.getFloat32(off, true);
    case 'double': return dv.getFloat64(off, true);
    case 'uint64_t': return Number(dv.getBigUint64(off, true));
    case 'int64_t': return Number(dv.getBigInt64(off, true));
  }
  return 0;
}

// Payload bytes for a message (full length, before v2 truncation).
export function packPayload(name, fields = {}) {
  const id = ID[name];
  if (id === undefined) throw new Error(`Unknown MAVLink message ${name}`);
  const def = MSGS[id];
  const buf = new Uint8Array(payloadLength(def));
  const dv = new DataView(buf.buffer);
  let off = 0;
  for (const [f, type, len] of def.fields) {
    const size = SIZE[type];
    const v = fields[f];
    if (len) {
      if (type === 'char') {
        const s = new TextEncoder().encode(String(v ?? ''));
        buf.set(s.subarray(0, len), off);
      } else for (let i = 0; i < len; i++) writeField(dv, off + i * size, type, v?.[i] ?? 0);
      off += size * len;
    } else {
      writeField(dv, off, type, v ?? 0);
      off += size;
    }
  }
  return { id, def, payload: buf };
}

export function encode(name, fields, { seq = 0, sys = 255, comp = 190 } = {}) {
  const { id, def, payload } = packPayload(name, fields);
  let len = payload.length;
  while (len > 1 && payload[len - 1] === 0) len--;
  const out = new Uint8Array(12 + len);
  out.set([0xfd, len, 0, 0, seq & 0xff, sys, comp, id & 0xff, (id >> 8) & 0xff, (id >> 16) & 0xff]);
  out.set(payload.subarray(0, len), 10);
  const c = crcOf(out, 1, 10 + len, def.crcExtra);
  out[10 + len] = c & 0xff;
  out[11 + len] = c >> 8;
  return out;
}

export function decodePayload(id, payload) {
  const def = MSGS[id];
  if (!def) return null;
  const full = new Uint8Array(payloadLength(def));
  full.set(payload.subarray(0, full.length));
  const dv = new DataView(full.buffer);
  const out = {};
  let off = 0;
  for (const [f, type, len] of def.fields) {
    const size = SIZE[type];
    if (len) {
      if (type === 'char') {
        let end = off;
        while (end < off + len && full[end]) end++;
        out[f] = new TextDecoder().decode(full.subarray(off, end));
      } else out[f] = Array.from({ length: len }, (_, i) => readField(dv, off + i * size, type));
      off += size * len;
    } else {
      out[f] = readField(dv, off, type);
      off += size;
    }
  }
  return out;
}

// Byte stream -> messages. Unknown ids and bad CRCs are skipped (counted).
export class MavParser {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.buf = new Uint8Array(300);
    this.n = 0;
    this.need = 0;
    this.errors = 0;
    this.unknown = 0;
    this.frames = 0;
  }

  push(bytes) {
    for (const b of bytes) this.#byte(b);
  }

  #byte(b) {
    const buf = this.buf;
    if (this.n === 0) {
      if (b === 0xfd || b === 0xfe) { buf[0] = b; this.n = 1; }
      return;
    }
    buf[this.n++] = b;
    if (this.n === 2) { this.need = (buf[0] === 0xfd ? 10 : 6) + b + 2; return; }
    if (buf[0] === 0xfd && this.n === 3 && (b & 1)) this.need += 13;   // signed
    if (this.n < this.need) return;
    this.n = 0;
    this.#finish();
  }

  #finish() {
    const buf = this.buf;
    const v2 = buf[0] === 0xfd;
    const len = buf[1];
    const hdr = v2 ? 10 : 6;
    const id = v2 ? buf[7] | (buf[8] << 8) | (buf[9] << 16) : buf[5];
    const def = MSGS[id];
    if (!def) { this.unknown++; return; }
    const c = crcOf(buf, 1, hdr + len, def.crcExtra);
    if ((c & 0xff) !== buf[hdr + len] || (c >> 8) !== buf[hdr + len + 1]) { this.errors++; return; }
    this.frames++;
    const payload = buf.slice(hdr, hdr + len);
    this.onMessage({
      id, name: def.name, v2, len,
      seq: v2 ? buf[4] : buf[2], sysid: v2 ? buf[5] : buf[3], compid: v2 ? buf[6] : buf[4],
      fields: decodePayload(id, payload),
    });
  }
}

// PRS-FC specifics (firmware/src/mav_link.h)
export const MAV_CMD = {
  ARM_DISARM: 400, VIDEO_START: 2500, VIDEO_STOP: 2501, LOGGING_START: 2510, LOGGING_STOP: 2511,
  SET_RELAY: 181, CALIBRATION: 241, REBOOT: 246, REQUEST_MESSAGE: 512, SET_MESSAGE_INTERVAL: 511,
  LOCATOR_BEEPER: 31010, ERASE_LOG: 31011, SIM_FLIGHT: 31012,
};
export const MAV_RESULT = ['accepted', 'temporarily rejected', 'denied', 'unsupported', 'failed', 'in progress', 'cancelled'];
export const PRS_SYSID = 1;
