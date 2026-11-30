// LoRa downlink packet (FC -> ground receiver) and airtime maths.
//   'P' <seq u8> <field mask u8> <hdr u8: bit0 callsign> [len u8 + ascii] <field groups…> <crc8>
// Field groups are fixed-order and selected in config; the ground side needs
// the same selection (it is encoded as a bitmask byte after seq).
import { crc8 } from './msp.js';

export const LORA_FIELDS = [
  { key: 'state', label: 'Phase & flags', bytes: 2, always: true },
  { key: 'alt', label: 'Altitude', bytes: 2 },
  { key: 'vspeed', label: 'Vertical speed', bytes: 2 },
  { key: 'maxAlt', label: 'Max altitude', bytes: 2 },
  { key: 'gps', label: 'GPS position & sats', bytes: 9 },
  { key: 'vbat', label: 'Battery voltage', bytes: 2 },
  { key: 'rails', label: 'Power rail states', bytes: 2 },
  { key: 'pyro', label: 'Pyro continuity / fired', bytes: 1 },
  { key: 'tFlight', label: 'Flight time', bytes: 2 },
];

export function loraPacketSize(cfg) {
  let n = 5; // 'P', seq, mask, hdr, crc
  if (cfg.callsign) n += 1 + cfg.callsign.length;
  for (const f of LORA_FIELDS) if (f.always || cfg.fields[f.key]) n += f.bytes;
  return n;
}

export function buildLora(cfg, t, seq) {
  const out = [];
  const u16 = (v) => out.push((v >> 8) & 0xff, v & 0xff);
  const i32 = (v) => out.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  const c = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
  let mask = 0;
  LORA_FIELDS.forEach((f, i) => { if (!f.always && cfg.fields[f.key]) mask |= 1 << (i - 1); });
  out.push(0x50, seq & 0xff, mask, cfg.callsign ? 1 : 0);
  if (cfg.callsign) {
    const cs = new TextEncoder().encode(cfg.callsign.slice(0, 10));
    out.push(cs.length, ...cs);
  }
  out.push(t.phase, t.flags);
  if (cfg.fields.alt) u16(c(t.alt + 1000, 0, 65535));
  if (cfg.fields.vspeed) u16(c(t.vspeed * 10, -32768, 32767) & 0xffff);
  if (cfg.fields.maxAlt) u16(c(t.maxAlt, 0, 65535));
  if (cfg.fields.gps) { i32(Math.round(t.lat * 1e7)); i32(Math.round(t.lon * 1e7)); out.push(c(t.sats, 0, 255)); }
  if (cfg.fields.vbat) u16(c(t.vbat * 100, 0, 65535));
  if (cfg.fields.rails) { let r = 0; t.rails.forEach((s, i) => (r |= (s & 3) << (i * 2))); u16(r); }
  if (cfg.fields.pyro) out.push((t.pyroCont & 0x0f) | ((t.pyroFired & 0x0f) << 4));
  if (cfg.fields.tFlight) u16(c(t.tFlight / 1000, 0, 65535));
  let crc = 0;
  for (const b of out) crc = crc8(crc, b);
  out.push(crc);
  return new Uint8Array(out);
}

export function decodeLora(b) {
  let o = 0;
  const u8 = () => b[o++];
  const u16 = () => ((b[o++] << 8) | b[o++]) >>> 0;
  const i32 = () => ((b[o++] << 24) | (b[o++] << 16) | (b[o++] << 8) | b[o++]);
  let crc = 0;
  for (let i = 0; i < b.length - 1; i++) crc = crc8(crc, b[i]);
  const crcOk = crc === b[b.length - 1];
  if (u8() !== 0x50) return { crcOk: false, values: [] };
  const seq = u8();
  const mask = u8();
  const hdr = u8();
  const v = [['Sequence', seq, '']];
  if (hdr & 1) {
    const n = u8();
    v.push(['Callsign', new TextDecoder().decode(b.subarray(o, o + n)), '']);
    o += n;
  }
  v.push(['Phase', u8(), ''], ['Flags', `0x${u8().toString(16).padStart(2, '0')}`, '']);
  const has = (key) => mask & (1 << (LORA_FIELDS.findIndex((f) => f.key === key) - 1));
  if (has('alt')) v.push(['Altitude', u16() - 1000, 'm']);
  if (has('vspeed')) { const r = u16(); v.push(['Vertical speed', ((r & 0x8000 ? r - 65536 : r) / 10).toFixed(1), 'm/s']); }
  if (has('maxAlt')) v.push(['Max altitude', u16(), 'm']);
  if (has('gps')) { const la = i32() / 1e7; const lo = i32() / 1e7; v.push(['Position', `${la.toFixed(6)}, ${lo.toFixed(6)}`, ''], ['Satellites', u8(), '']); }
  if (has('vbat')) v.push(['Battery', (u16() / 100).toFixed(2), 'V']);
  if (has('rails')) { const r = u16(); v.push(['Rails', Array.from({ length: 4 }, (_, i) => ['off', 'idle', 'on', '?'][(r >> (i * 2)) & 3]).join(' '), '']); }
  if (has('pyro')) { const p = u8(); v.push(['Pyro', `cont ${(p & 15).toString(2).padStart(4, '0')} fired ${(p >> 4).toString(2).padStart(4, '0')}`, '']); }
  if (has('tFlight')) v.push(['Flight time', u16(), 's']);
  return { crcOk, values: v };
}

// Semtech SX127x time-on-air (explicit header, CRC on, 8-symbol preamble).
export function loraAirtimeMs({ sf, bwKHz, cr }, payloadBytes) {
  const tSym = (2 ** sf) / (bwKHz * 1000) * 1000; // ms
  const de = tSym > 16 ? 1 : 0;
  const preamble = (8 + 4.25) * tSym;
  const n = 8 + Math.max(Math.ceil((8 * payloadBytes - 4 * sf + 28 + 16) / (4 * (sf - 2 * de))) * cr, 0);
  return preamble + n * tSym;
}

// ---- Uplink commands (ground -> FC over LoRa) ----------------------------------
//   'K' <seq u8> <cmd u8> <arg u8> <key u8> <crc8>
// Deliberately limited: nothing here can arm the FC or fire pyro. `key` is a
// per-craft byte so a second rocket on the same frequency ignores you; it is
// not security. The FC answers in its next telemetry packet (ack = seq).
// `elrs`: the Foxeer firmware's radio command (proto::Command, sent as a CRSF
// MSP_WRITE frame). The PRS LoRa radios (lora/) and the ELRS bridge both carry
// it; the FC answers with a CMD ACK / REFUSED event. `lora: false`: not in the
// old 'K' packet set. `hidden`: has its own button (Arm / Disarm).
export const GS_COMMANDS = [
  { id: 1, key: 'rec_start', label: 'Start recording', action: { cmd: 'record', state: 'start' }, elrs: { cmd: 10, arg: 1 } },
  { id: 2, key: 'rec_stop', label: 'Stop recording', action: { cmd: 'record', state: 'stop' }, elrs: { cmd: 10, arg: 0 } },
  { id: 3, key: 'beacon_on', label: 'Locator beeper on', action: { cmd: 'buzzer', pattern: 'beacon' }, elrs: { cmd: 5, arg: 1 } },
  { id: 4, key: 'beacon_off', label: 'Locator beeper off', action: { cmd: 'buzzer', pattern: 'off' }, elrs: { cmd: 5, arg: 0 } },
  { id: 5, key: 'vtx_pit', label: 'VTX pit mode', action: { cmd: 'vtx', mode: 'pit' } },
  { id: 6, key: 'vtx_run', label: 'VTX run', action: { cmd: 'vtx', mode: 'run' } },
  { id: 7, key: 'idle', label: 'System idle', action: { cmd: 'system_idle' } },
  { id: 8, key: 'wake', label: 'Wake system', action: { cmd: 'system_wake' } },
  { id: 9, key: 'osd', label: 'OSD profile', arg: true, action: { cmd: 'osd_profile' } },
  { id: 10, key: 'leds_strobe', label: 'LEDs strobe (find it)', action: { cmd: 'led', target: 'all', effect: 'strobe', color: '#ffffff' } },
  { id: 11, key: 'ping', label: 'Ping', action: null, elrs: { cmd: 1, arg: 0 } },
  { id: 12, key: 'zero_alt', label: 'Zero altitude', action: { cmd: 'zero_baro' }, elrs: { cmd: 2, arg: 0 }, lora: false },
  { id: 13, key: 'log_start', label: 'Force logging on', action: { cmd: 'log', state: 'start' }, elrs: { cmd: 3, arg: 0 }, lora: false },
  { id: 14, key: 'log_stop', label: 'Force logging off', action: { cmd: 'log', state: 'stop' }, elrs: { cmd: 4, arg: 0 }, lora: false },
  { id: 17, key: 'output', label: 'Power output', arg: true, action: { cmd: 'rail' }, elrs: { cmd: 11, arg: 0 }, lora: false, hidden: true },
  { id: 15, key: 'arm', label: 'Arm (launch ready)', action: { cmd: 'arm' }, elrs: { cmd: 8, arg: 1 }, lora: false, hidden: true },
  { id: 16, key: 'disarm', label: 'Disarm', action: { cmd: 'disarm' }, elrs: { cmd: 8, arg: 0 }, lora: false, hidden: true },
];

export function encodeCommand(cmdId, arg = 0, seq = 0, key = 0) {
  const b = [0x4b, seq & 0xff, cmdId & 0xff, arg & 0xff, key & 0xff];
  let crc = 0;
  for (const x of b) crc = crc8(crc, x);
  return new Uint8Array([...b, crc]);
}

export function decodeCommand(b) {
  if (b.length !== 6 || b[0] !== 0x4b) return null;
  let crc = 0;
  for (let i = 0; i < 5; i++) crc = crc8(crc, b[i]);
  if (crc !== b[5]) return null;
  // Only the 'K' packet set: never arm (ids 15/16 exist for the Foxeer radio path only)
  const def = GS_COMMANDS.find((c) => c.id === b[2] && c.lora !== false);
  return def ? { seq: b[1], cmd: def, arg: b[3], key: b[4] } : null;
}
