import { PHASES, FLAG, RAIL_STATES } from './constants.js';

export const OSD_SYSTEMS = {
  analog: [
    { id: 'PAL', label: 'PAL', cols: 30, rows: 16 },
    { id: 'NTSC', label: 'NTSC', cols: 30, rows: 13 },
    { id: 'auto', label: 'Auto (follow the camera)', cols: 30, rows: 16 },
  ],
  digital: [
    { id: 'dji', label: 'DJI O3 / O4', cols: 53, rows: 20 },
    { id: 'walksnail', label: 'Walksnail Avatar', cols: 53, rows: 20 },
    { id: 'hdzero', label: 'HDZero', cols: 50, rows: 18 },
  ],
};

export function osdGrid(osd) {
  const list = OSD_SYSTEMS[osd.mode];
  const id = osd.mode === 'analog' ? osd.analogSystem : osd.digitalSystem;
  return list.find((s) => s.id === id) || list[0];
}

const pad2 = (n) => String(Math.max(0, Math.floor(n))).padStart(2, '0');
const mmss = (ms) => `${pad2(ms / 60000)}:${pad2((ms / 1000) % 60)}`;
const sign = (v) => (v >= 0 ? '+' : '-');

function unit(ctx, m) {
  return ctx.units === 'imperial' ? { v: m * 3.28084, u: 'FT' } : { v: m, u: 'M' };
}

function speed(ctx, ms) {
  return ctx.units === 'imperial' ? { v: ms * 2.23694, u: 'MPH' } : { v: ms * 3.6, u: 'KMH' };
}

function railGlyph(s) {
  return s === 2 ? '●' : s === 1 ? '◐' : '○';
}

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
export { haversine };

// Each element renders telemetry `d` with context `ctx` = { units, name, rails, home, message }.
const BASE_ELEMENTS = [
  { id: 'craft_name', label: 'Craft name', group: 'System', render: (d, c) => (c.name || 'PRS-1').toUpperCase() },
  { id: 'armed', label: 'Arm status', group: 'System', render: (d) => (d.flags & FLAG.ARMED ? 'ARMED' : 'SAFE') },
  { id: 'phase', label: 'Flight phase', group: 'Flight', render: (d) => PHASES[d.phase] || 'SAFE' },
  { id: 'alt', label: 'Altitude', group: 'Flight', render: (d, c) => { const a = unit(c, d.alt); return `ALT ${a.v.toFixed(1)}${a.u}`; } },
  { id: 'vspeed', label: 'Vertical speed', group: 'Flight', render: (d, c) => { const a = unit(c, Math.abs(d.vspeed)); return `VS ${sign(d.vspeed)}${a.v.toFixed(1)}`; } },
  { id: 'max_alt', label: 'Max altitude', group: 'Flight', render: (d, c) => { const a = unit(c, d.maxAlt); return `MAX ${a.v.toFixed(0)}${a.u}`; } },
  { id: 'max_vel', label: 'Max velocity', group: 'Flight', render: (d, c) => { const s = speed(c, d.maxVel); return `VMAX ${s.v.toFixed(0)}${s.u}`; } },
  { id: 'acc', label: 'Acceleration', group: 'Flight', render: (d) => `ACC ${Math.hypot(...d.acc).toFixed(1)}G` },
  { id: 'tilt', label: 'Tilt from vertical', group: 'Flight', render: (d) => `TILT ${tiltDeg(d.q).toFixed(0)}°` },
  { id: 'flight_timer', label: 'Flight timer', group: 'Flight', render: (d) => `T+${mmss(d.tFlight)}` },
  { id: 'crosshair', label: 'Crosshair', group: 'Flight', render: () => '─┼─' },
  { id: 'vbat', label: 'Battery voltage', group: 'Power', render: (d) => `${d.vbat.toFixed(2)}V` },
  { id: 'cell', label: 'Cell voltage', group: 'Power', render: (d, c) => `${(d.vbat / (c.cells || 2)).toFixed(2)}V/C` },
  { id: 'current', label: 'Current draw', group: 'Power', render: (d) => `${d.current.toFixed(2)}A` },
  { id: 'mah', label: 'Consumed', group: 'Power', render: (d) => `${d.mah.toFixed(0)}MAH` },
  { id: 'system_state', label: 'Active / idle state', group: 'Power', render: (d) => (d.flags & FLAG.SYSTEM_IDLE ? 'SYS IDLE' : 'SYS ACTIVE') },
  {
    id: 'rails', label: 'Rail summary', group: 'Power',
    render: (d, c) => (c.rails || []).filter((r) => r.enabled).map((r) => `${r.short}${railGlyph(d.rails[r.id - 1])}`).join(' ') || 'NO RAILS',
  },
  { id: 'pyro', label: 'Pyro continuity', group: 'Recovery', render: (d, c) => (c.pyro || []).map((p, i) => `P${i + 1}${!p.enabled ? '-' : d.pyroFired & (1 << i) ? '×' : d.pyroCont & (1 << i) ? '●' : '○'}`).join(' ') },
  { id: 'rec', label: 'Recording', group: 'Recording', render: (d) => (d.flags & FLAG.RECORDING ? `●REC ${mmss(d.recElapsed)}` : 'REC OFF') },
  { id: 'rec_timeout', label: 'Timeout countdown', group: 'Recording', render: (d) => (d.recRemain ? `STOP IN ${mmss(d.recRemain)}` : 'NO TIMEOUT') },
  { id: 'log', label: 'Logging status', group: 'Recording', render: (d) => `LOG ${d.flags & FLAG.LOGGING ? 'ON ' : 'OFF'} ${d.logTotal ? Math.round((100 * d.logUsed) / d.logTotal) : 0}%` },
  { id: 'rssi', label: 'RSSI', group: 'Link', render: (d) => `${d.rssi}DBM` },
  { id: 'lq', label: 'Link quality', group: 'Link', render: (d) => `LQ ${String(d.lq).padStart(3)}` },
  { id: 'snr', label: 'SNR', group: 'Link', render: (d) => `SNR ${d.snr}` },
  { id: 'gps_sats', label: 'Satellites', group: 'GPS', render: (d) => `SAT ${String(d.sats).padStart(2)} ${d.fix >= 3 ? '3D' : d.fix === 2 ? '2D' : 'NO'}` },
  { id: 'gps_lat', label: 'Latitude', group: 'GPS', render: (d) => d.lat.toFixed(7) },
  { id: 'gps_lon', label: 'Longitude', group: 'GPS', render: (d) => d.lon.toFixed(7) },
  { id: 'home_dist', label: 'Distance to pad', group: 'GPS', render: (d, c) => { const m = c.home ? haversine(c.home.lat, c.home.lon, d.lat, d.lon) : 0; const a = unit(c, m); return `PAD ${a.v.toFixed(0)}${a.u}`; } },
  {
    // distance + compass direction from the pad: walk that way (recovery)
    id: 'pad_dir', label: 'Distance + direction to pad', group: 'GPS', placeholder: 'PAD 420M SW',
    render: (d, c) => {
      if (!c.home || !(d.lat || d.lon)) return 'PAD --';
      const m = haversine(c.home.lat, c.home.lon, d.lat, d.lon);
      const a = unit(c, m);
      const r = Math.PI / 180;
      const y = Math.sin((d.lon - c.home.lon) * r) * Math.cos(d.lat * r);
      const x = Math.cos(c.home.lat * r) * Math.sin(d.lat * r) - Math.sin(c.home.lat * r) * Math.cos(d.lat * r) * Math.cos((d.lon - c.home.lon) * r);
      const brg = (Math.atan2(y, x) / r + 360) % 360;
      return `PAD ${a.v.toFixed(0)}${a.u} ${['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(brg / 45) % 8]}`;
    },
  },
  {
    // shows once apogee is detected, then stays
    id: 'apogee', label: 'Apogee summary', group: 'Flight', placeholder: 'APOGEE 1161M @15.1S',
    render: (d, c) => { if (!d.apogeeMs) return ''; const a = unit(c, d.maxAlt); return `APOGEE ${a.v.toFixed(0)}${a.u} @${(d.apogeeMs / 1000).toFixed(1)}S`; },
  },
  { id: 'gspeed', label: 'Ground speed', group: 'GPS', render: (d, c) => { const s = speed(c, d.gspeed); return `SPD ${s.v.toFixed(0)}${s.u}`; } },
  { id: 'baro_temp', label: 'Baro temperature', group: 'System', render: (d) => `${d.baroTemp.toFixed(0)}°C` },
  { id: 'mcu_temp', label: 'MCU temperature', group: 'System', render: (d) => `MCU ${d.mcuTemp.toFixed(0)}°C` },
  { id: 'clock', label: 'Time since boot', group: 'System', render: (d) => `ON ${mmss(d.t)}` },
  { id: 'warnings', label: 'Warnings', group: 'System', render: (d, c) => warningText(d, c) || '' , placeholder: 'LOW BATTERY' },
  {
    // DEBUGLEDINPUT: live level of a GPIO input (e.g. a status LED wired to a pad).
    // Firmware redraws it every video frame from an edge interrupt, not at the OSD rate.
    id: 'debug_input', label: 'DEBUGLEDINPUT', group: 'GPIO', maxWidth: 12,
    render: (d, c) => {
      const di = c.debug || { input: 1, label: 'LED', style: 'text' };
      const high = (d.ioIn ?? 0) & (1 << ((di.input || 1) - 1));
      const label = (di.label || '').toUpperCase().slice(0, 7);
      const v = di.style === 'dot' ? (high ? '\u25CF' : '\u25CB') : di.style === 'bit' ? (high ? '1' : '0') : high ? 'HIGH' : 'LOW';
      return label ? `${label} ${v}` : v;
    },
  },
  { id: 'dvr_state', label: 'DVR state', group: 'Recording', maxWidth: 8, render: (d) => (d.dvr & 1 ? 'DVR \u25CF' : 'DVR \u25CB') },
  { id: 'message', label: 'Trigger messages', group: 'System', render: (d, c) => c.message || '', placeholder: 'REC TIMEOUT' },
];

export function warningText(d, c) {
  const cells = c.cells || 2;
  if (d.flags & FLAG.FAILSAFE) return 'RX LOST';
  if (d.vbat > 1 && d.vbat / cells < (c.critCell || 3.3)) return 'BATT CRITICAL';
  if (d.vbat > 1 && d.vbat / cells < (c.warnCell || 3.5)) return 'LOW BATTERY';
  if (d.flags & FLAG.TIMEOUT_WARN) return 'REC ENDING';
  if (d.fix < 3 && d.phase <= 1) return 'NO GPS FIX';
  return '';
}

export function tiltDeg(q) {
  const [w, x, y, z] = q;
  // angle between body Z and world Z
  const bz = 1 - 2 * (x * x + y * y);
  return (Math.acos(Math.max(-1, Math.min(1, bz))) * 180) / Math.PI;
}

// Reserved field widths (characters) so live values never spill into neighbours.
const MAX_WIDTH = {
  craft_name: 16, armed: 6, phase: 6, alt: 11, vspeed: 9, max_alt: 10, max_vel: 12, acc: 9, tilt: 9, flight_timer: 8,
  vbat: 6, cell: 8, current: 6, mah: 7, system_state: 10, rec: 10, rec_timeout: 13, log: 12, rssi: 7, lq: 6, snr: 7,
  gps_sats: 9, gps_lat: 11, gps_lon: 12, home_dist: 10, pad_dir: 14, apogee: 20, gspeed: 10, baro_temp: 5, mcu_temp: 8, clock: 8, warnings: 13, message: 16,
};
for (const e of BASE_ELEMENTS) if (MAX_WIDTH[e.id]) e.maxWidth = MAX_WIDTH[e.id];

// Per-rail elements: "CAM ON" / "CAM IDLE" / "CAM OFF".
export function osdElements(rails = []) {
  const railEls = rails
    .filter((r) => r.enabled)
    .map((r) => ({
      id: `rail_${r.id}`,
      label: `${r.name} state`,
      group: 'Power',
      render: (d) => `${r.short} ${RAIL_STATES[d.rails[r.id - 1]]?.toUpperCase() ?? 'OFF'}`,
      maxWidth: r.short.length + 5,
    }));
  return [...BASE_ELEMENTS, ...railEls];
}

export function elementWidth(el, d, ctx) {
  if (el.maxWidth) return el.maxWidth;
  const s = el.render(d, ctx) || el.placeholder || '';
  return Math.max([...s].length, 1);
}

// Text clipped / padded to the element's reserved width.
export function elementText(el, d, ctx) {
  const raw = el.render(d, ctx) || '';
  const s = raw || el.placeholder || '';
  return { raw, text: [...s].slice(0, elementWidth(el, d, ctx)).join('') };
}

// ---- Presets ---------------------------------------------------------------
// Positions are anchored so the same preset fits PAL, NTSC and HD grids.
// [id, anchor, row offset]
export const OSD_PRESETS = {
  minimal: {
    label: 'Minimal',
    desc: 'Altitude, battery and recording only.',
    items: [['alt', 'tl', 0], ['vspeed', 'tl', 1], ['rec', 'tr', 0], ['vbat', 'br', 0], ['phase', 'bc', 0], ['warnings', 'mc', 2]],
  },
  flight: {
    label: 'Flight',
    desc: 'Altitude, speed, g and timer around the edges, clear centre. Apogee summary appears at the top.',
    items: [
      ['phase', 'tl', 0], ['rec', 'tr', 0], ['apogee', 'tc', 1],
      ['alt', 'ml', -1], ['vspeed', 'ml', 0], ['acc', 'ml', 1],
      ['max_alt', 'mr', -1], ['flight_timer', 'mr', 0], ['tilt', 'mr', 1],
      ['warnings', 'mc', 3], ['message', 'mc', 4],
      ['vbat', 'bl', 0], ['lq', 'br', 0], ['gps_sats', 'bc', 0],
    ],
  },
  pad: {
    label: 'Pad check',
    desc: 'Before launch: armed, GPS, ground link, battery, log space, outputs.',
    items: [
      ['craft_name', 'tl', 0], ['rec', 'tr', 0], ['gps_sats', 'tr', 1], ['lq', 'tr', 2], ['rssi', 'tr', 3],
      ['armed', 'mc', -2], ['warnings', 'mc', 0],
      ['rails', 'bc', 2],
      ['cell', 'bl', 1], ['vbat', 'bl', 0], ['log', 'br', 1], ['clock', 'br', 0], ['phase', 'bc', 0],
    ],
  },
  recovery: {
    label: 'Recovery',
    desc: 'Walk to it: distance + direction from the pad, coordinates, apogee.',
    items: [
      ['phase', 'tc', 0], ['rec', 'tr', 0], ['apogee', 'tc', 1], ['flight_timer', 'tl', 0],
      ['pad_dir', 'mc', -1], ['message', 'mc', 1],
      ['gps_lat', 'bl', 1], ['gps_lon', 'bl', 0], ['gps_sats', 'br', 1], ['vbat', 'br', 0],
    ],
  },
  power: {
    label: 'Power monitor',
    desc: 'Each rail state, draw and the active / idle system state.',
    items: [
      ['system_state', 'tc', 0], ['vbat', 'tl', 0], ['current', 'tl', 1], ['mah', 'tl', 2],
      ['rail_1', 'tr', 0], ['rail_2', 'tr', 1], ['rail_3', 'tr', 2], ['rail_4', 'tr', 3],
      ['rec', 'bl', 0], ['rec_timeout', 'bl', 1], ['warnings', 'mc', 0],
    ],
  },
};

export function applyPreset(presetId, grid, elements, d, ctx) {
  const preset = OSD_PRESETS[presetId];
  const byId = Object.fromEntries(elements.map((e) => [e.id, e]));
  const out = [];
  const margin = grid.cols > 40 ? 2 : 1;
  const midRow = Math.floor(grid.rows / 2);
  for (const [id, anchor, dy] of preset.items) {
    const el = byId[id];
    if (!el) continue;
    const w = elementWidth(el, d, ctx);
    const [v, h] = anchor;
    const x = h === 'l' ? margin : h === 'r' ? grid.cols - w - margin : Math.floor((grid.cols - w) / 2);
    const y = v === 't' ? 1 + dy : v === 'b' ? grid.rows - 2 - dy : midRow + dy;
    out.push({ id, x: clamp(x, 0, grid.cols - w), y: clamp(y, 0, grid.rows - 1) });
  }
  return out;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Representative values for editing offline.
export const OSD_SAMPLE = {
  t: 754000, phase: 3, flags: FLAG.ARMED | FLAG.RECORDING | FLAG.LOGGING,
  q: [0.998, 0.035, 0.02, 0], acc: [0.1, 0.05, -0.4], alt: 312.4, vspeed: 48.2, maxAlt: 312.4, maxVel: 112,
  vbat: 7.86, current: 1.24, mah: 182, rails: [2, 2, 1, 0, 0, 0, 0, 0], pyroCont: 0b0011, pyroFired: 0,
  recElapsed: 83000, recRemain: 217000, logUsed: 2.1e6, logTotal: 16.7e6,
  rssi: -64, lq: 100, snr: 9, sats: 14, fix: 3, lat: 40.8812345, lon: -119.1212345, gspeed: 6.1,
  baroTemp: 23.6, mcuTemp: 41.2, tFlight: 9400, ioIn: 1, ioOut: 0, dvr: 1, apogeeMs: 15100,
};
