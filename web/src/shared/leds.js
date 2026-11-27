// NeoPixel (WS2812) colour engine. Shared by the simulator and the
// configurator preview; firmware/src/io/leds.cpp is a line-by-line port.
//
// Each LED has a role (what it shows). Overlays (armed warning, landed
// beacon, low battery) and Programmer effects can take over all or some
// LEDs. Colours are full-scale here; brightness and channel order are
// applied at output.

const TAU = Math.PI * 2;
const wave = (now, period) => (Math.sin(((now % period) / period) * TAU) + 1) / 2; // 0..1

export function hexToRgb(hex) {
  const v = parseInt((hex || '#000000').replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
export const rgbToHex = ([r, g, b]) => `#${[r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;
const scale = ([r, g, b], k) => [r * k, g * k, b * k];

function hsv(h) {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const q = 1 - f;
  return [[1, f, 0], [q, 1, 0], [0, 1, f], [0, q, 1], [f, 0, 1], [1, 0, q]][i % 6].map((x) => x * 255);
}

export const PHASE_COLORS = ['#909090', '#ffa000', '#ff3000', '#ffe000', '#ffffff', '#2060ff', '#00d0ff', '#00ff40'];

export function effectColor(effect, color, now, index, count) {
  const c = hexToRgb(color);
  switch (effect) {
    case 'solid': return c;
    case 'blink': return now % 500 < 250 ? c : [0, 0, 0];
    case 'breathe': return scale(c, 0.08 + 0.92 * wave(now, 1600));
    case 'strobe': return now % 600 < 40 || (now % 600 > 120 && now % 600 < 160) ? c : [0, 0, 0];
    case 'rainbow': return hsv(((now / 2500) + index / Math.max(1, count)) % 1);
    case 'chase': return Math.floor(now / 120) % Math.max(1, count) === index ? c : scale(c, 0.05);
    case 'off': return [0, 0, 0];
    default: return null; // 'auto': no override
  }
}

// s: { gpsFix, gpsSearching, recording, logging, flashOk, pyroFired, pyroLive,
//      imuOk, baroOk, linkUp, phase, vbatFrac, rails[], inputs, dvr, armed, lowBattery }
function roleColor(px, s, now, cfg) {
  switch (px.role) {
    case 'off': return [0, 0, 0];
    case 'solid': return hexToRgb(px.color);
    case 'gps':
      if (s.gpsFix) return [30, 255, 40];
      if (s.gpsSearching) { const k = 0.15 + 0.85 * wave(now, 1400); return [0, 64 * k, 255 * k]; }
      return [0, 0, 40];
    case 'logging':
      if (s.recording || s.logging) { const k = 0.2 + 0.8 * wave(now, 420); return [255 * k, 20, 0]; }
      return s.flashOk ? [30, 120, 0] : [80, 0, 0];
    case 'pyro':
      if (s.pyroFired) return [255, 0, 0];
      if (s.pyroLive) return [255, 110, 0];
      if (s.imuOk && s.baroOk) return [0, 160, 60];
      if (s.baroOk) return [60, 150, 0];
      return [90, 0, 0];
    case 'heartbeat': {
      const k = 0.2 + 0.8 * wave(now, 1600);
      return [s.linkUp ? 0 : 60, 200 * k, 70 * k];
    }
    case 'phase': return hexToRgb(PHASE_COLORS[s.phase] || PHASE_COLORS[0]);
    case 'battery': {
      const f = Math.max(0, Math.min(1, s.vbatFrac));
      return f > 0.5 ? [255 * (1 - f) * 2, 255, 0] : [255, 255 * f * 2, 0];
    }
    case 'rail': {
      const st = s.rails[(px.rail || 1) - 1];
      return st === 2 ? [0, 255, 40] : st === 1 ? [255, 140, 0] : [12, 12, 12];
    }
    case 'input': return s.inputs & (1 << ((px.input || 1) - 1)) ? hexToRgb(px.color || '#ffffff') : [0, 0, 0];
    case 'dvr': return s.dvr ? [255, 0, 0] : [16, 0, 0];
    default: return [0, 0, 0];
  }
}

export function computeLeds(cfg, s, now, overrides = []) {
  const n = Math.max(0, Math.min(64, cfg.count));
  const out = [];
  const ov = cfg.overlays || {};
  for (let i = 0; i < n; i++) {
    const px = cfg.pixels[i] || { role: 'off' };
    let c = roleColor(px, s, now, cfg);
    // overlays, lowest priority first
    if (ov.lowBattery && s.lowBattery && !(s.phase >= 2 && s.phase <= 6)) c = now % 1000 < 500 ? [255, 120, 0] : [0, 0, 0];
    if (ov.armedWarning && s.armed && s.phase === 1) c = now % 500 < 250 ? [255, 0, 0] : [0, 0, 0];
    if (ov.landedBeacon && s.phase === 7) c = effectColor('strobe', '#ffffff', now, i, n);
    // Programmer effects win
    for (const o of overrides) {
      if (o.until && now > o.until) continue;
      if (o.target !== 'all' && Number(o.target) !== i + 1) continue;
      const e = effectColor(o.effect, o.color, now, i, n);
      if (e) c = e;
    }
    out.push(c.map((v) => Math.max(0, Math.min(255, v))));
  }
  return out;
}

// Gentle fade toward the target, like the v1 firmware (approachChannel).
export function fadeToward(current, target, up = 60, down = 40) {
  return current.map((c, i) => {
    const t = target[i];
    return c < t ? Math.min(t, c + up) : c > t ? Math.max(t, c - down) : c;
  });
}

export const LED_PRESETS = {
  status: { label: 'Status (v1 layout)', desc: 'GPS · logging · pyro · heartbeat', pixels: ['gps', 'logging', 'pyro', 'heartbeat'] },
  phase: { label: 'Flight phase', desc: 'All LEDs show the phase colour', pixels: ['phase'] },
  recovery: { label: 'Off until landed', desc: 'All off; the Landed program strobes them', pixels: ['off'] },
  minimal: { label: 'Minimal', desc: 'Heartbeat on the first LED only', pixels: ['heartbeat', 'off'] },
};

// Telemetry (+ config) -> engine state. Used by the configurator preview; the
// firmware fills the same struct from its own variables.
export function ledStateFromTelemetry(t, cfg) {
  const bit = (mask, n) => !!(mask & (1 << n));
  const cells = cfg.power.cells || 1;
  const perCell = t.vbat / cells;
  return {
    gpsFix: t.fix >= 3,
    gpsSearching: bit(t.sensPresent, 4) && t.fix < 3,
    recording: bit(t.flags, 2),
    logging: bit(t.flags, 3),
    flashOk: bit(t.sensOk, 7),
    pyroFired: t.pyroFired > 0,
    pyroLive: bit(t.flags, 0) && t.pyroCont > 0,
    imuOk: bit(t.sensOk, 0),
    baroOk: bit(t.sensOk, 2),
    linkUp: bit(t.sensOk, 5) && !bit(t.flags, 1),
    phase: t.phase,
    vbatFrac: (perCell - 3.3) / 0.9,
    rails: t.rails,
    inputs: t.ioIn ?? 0,
    dvr: !!((t.dvr ?? 0) & 1),
    armed: bit(t.flags, 0),
    lowBattery: t.vbat > 1 && perCell < cfg.power.warnCell,
  };
}
