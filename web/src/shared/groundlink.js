// Pure parsers for the ground-side radio links (testable in node).
//
// LoRa ground receiver (projectrocketship-2 GroundStation, or the PRS
// receiver sketch): one packet per line on USB serial.
//   "50 0F 7F ..."               bare hex (v2 ground station format)
//   "PRS -87 9.5 50 0F 7F ..."   hex with RSSI (dBm) and SNR (dB)
//   "# anything"                 comment / log line
// Uplink: write "TX:<hex>\n".
//
// ELRS: raw CRSF frames over the radio's USB serial, either from EdgeTX
// "Telemetry Mirror" or from the ProjectRocketship-3 bridge script
// (radio/SCRIPTS/FUNCTIONS/rktlnk.lua, USB-VCP = LUA), which also passes our
// command frames back up to the rocket.
import { decodeLora } from './lora.js';
import { decodeCrsf } from './crsf.js';
import { CRSF_CUSTOM, decodeCustom, customToFields } from './prs3.js';
import { crc8 } from './msp.js';

export function parseReceiverLine(line) {
  const s = line.trim();
  if (!s || s.startsWith('#')) return { comment: s.replace(/^#\s?/, '') };
  let rssi = null;
  let snr = null;
  let hex = s;
  const m = s.match(/^PRS\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(.+)$/i);
  if (m) {
    rssi = Number(m[1]);
    snr = Number(m[2]);
    hex = m[3];
  }
  const parts = hex.replace(/[^0-9a-f]/gi, ' ').trim().split(/\s+/);
  if (!parts.length || parts.some((p) => p.length !== 2)) return { comment: s };
  const bytes = new Uint8Array(parts.map((p) => parseInt(p, 16)));
  return { bytes, rssi, snr };
}

// LoRa telemetry packet -> fields for the ground station.
export function loraToFields(bytes) {
  const d = decodeLora(bytes);
  if (!d.values.length) return null;
  const v = Object.fromEntries(d.values.map(([k, val]) => [k, val]));
  const out = { crcOk: d.crcOk };
  if ('Phase' in v) out.phase = Number(v.Phase);
  if ('Flags' in v) out.flags = parseInt(String(v.Flags), 16);
  if ('Altitude' in v) out.alt = Number(v.Altitude);
  if ('Vertical speed' in v) out.vspeed = Number(v['Vertical speed']);
  if ('Max altitude' in v) out.maxAlt = Number(v['Max altitude']);
  if ('Position' in v) { const [la, lo] = String(v.Position).split(',').map(Number); out.lat = la; out.lon = lo; out.fix = 3; }
  if ('Satellites' in v) out.sats = Number(v.Satellites);
  if ('Battery' in v) out.vbat = Number(v.Battery);
  if ('Flight time' in v) out.tFlight = Number(v['Flight time']) * 1000;
  if ('Sequence' in v) out.seq = Number(v.Sequence);
  if ('Callsign' in v) out.callsign = v.Callsign;
  return out;
}

// CRSF sensor frame -> fields. Custom 0x80 frames from the Foxeer firmware
// (fast / status / event) are decoded too; an event comes back as { event }.
export function crsfToFields(frame) {
  if (frame[2] === CRSF_CUSTOM) {
    const len = frame[1];
    let c = 0;
    for (let i = 2; i < len + 1; i++) c = crc8(c, frame[i]);
    if (c !== frame[len + 1]) return null;
    const m = decodeCustom(frame.subarray(3, len + 1));
    if (m?.type === 'event') return { event: m };
    return customToFields(m);
  }
  const d = decodeCrsf(frame);
  if (!d.kind || !d.crcOk) return null;
  const v = Object.fromEntries(d.sensors.map(([k, val]) => [k, val]));
  const out = {};
  if (v.Alt != null) out.alt = Number(v.Alt);
  if (v.VSpd != null) out.vspeed = Number(v.VSpd);
  if (v.GPS) { const [la, lo] = v.GPS.split(',').map(Number); out.lat = la; out.lon = lo; out.fix = 3; }
  if (v.Sats != null) out.sats = Number(v.Sats);
  if (v.GSpd != null) out.gspeed = Number(v.GSpd) / 3.6;
  if (v.RxBt != null) out.vbat = Number(v.RxBt);
  if (v.Curr != null) out.current = Number(v.Curr);
  if (v.Capa != null) out.mah = Number(v.Capa);
  if (v.FM) {
    // Configurator sims send "PHASE" / "PHASE*" (disarmed); the Foxeer firmware
    // sends its own state names, with "*SIM" during a bench simulation.
    const name = v.FM.replace('*SIM', '').replace('*', '');
    const FOXEER = { BOOT: 0, CALIB: 0, DESCENT: 5 };
    const idx = name in FOXEER ? FOXEER[name] : ['SAFE', 'PAD', 'BOOST', 'COAST', 'APOGEE', 'DROGUE', 'MAIN', 'LANDED'].indexOf(name);
    if (idx >= 0) out.phase = idx;
    if (!v.FM.includes('*SIM')) out.armed = !v.FM.endsWith('*');
  }
  return out;
}

// Byte-stream parser for CRSF (addresses 0xC8 FC, 0xEA radio, 0xEE TX module).
export class CrsfStream {
  constructor(onFrame) {
    this.buf = [];
    this.onFrame = onFrame;
    this.errors = 0;
  }
  push(bytes) {
    for (const b of bytes) {
      this.buf.push(b);
      while (this.buf.length) {
        if (![0xc8, 0xea, 0xee].includes(this.buf[0])) { this.buf.shift(); continue; }
        if (this.buf.length < 2) break; // wait for more bytes, keep consuming this chunk
        const len = this.buf[1];
        if (len < 2 || len > 62) { this.buf.shift(); this.errors++; continue; }
        if (this.buf.length < len + 2) break;
        const frame = this.buf.splice(0, len + 2);
        let c = 0;
        for (let i = 2; i < len + 1; i++) c = crc8(c, frame[i]);
        if (c === frame[len + 1]) this.onFrame(new Uint8Array(frame));
        else this.errors++;
      }
    }
  }
}
