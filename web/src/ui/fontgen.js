// Generates a 12×18 analog OSD font from any typeface by rendering at 8× and
// sampling pixel coverage. Browser only (canvas).
import interUrl from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import { GW, GH, GLYPH_PX, SYMBOLS, LOGO_START, LOGO_COLS, LOGO_ROWS } from '../shared/osdfont.js';

const S = 8; // supersampling factor

export const BUNDLED_FAMILY = 'PRS Inter';

export const FONT_DEFAULTS = {
  family: BUNDLED_FAMILY,
  weight: 600,
  size: 16,
  width: 96,
  xOffset: 0,
  yOffset: 0,
  threshold: 46,
  outline: 'full',
  caps: false,
  zero: 'plain',
  symbolStroke: 1.6,
  logo: { mode: 'text', line1: 'PRS-FC', line2: '', weight: 800, size: 40, image: null, invert: false, threshold: 50, outline: true },
};

export const FONT_PRESETS = {
  clean: { label: 'Clean', desc: 'Medium weight, full outline', values: { weight: 600, size: 16, width: 96, threshold: 46, outline: 'full', symbolStroke: 1.6 } },
  bold: { label: 'Bold', desc: 'Heavy strokes for noisy analog video', values: { weight: 800, size: 16, width: 96, threshold: 42, outline: 'full', symbolStroke: 2 } },
  condensed: { label: 'Condensed', desc: 'Narrow letters with more space between them', values: { weight: 640, size: 16.5, width: 80, threshold: 46, outline: 'full', symbolStroke: 1.6 } },
  light: { label: 'Light', desc: 'Thin strokes, drop shadow only', values: { weight: 460, size: 15.5, width: 100, threshold: 40, outline: 'shadow', symbolStroke: 1.3 } },
  compact: { label: 'Compact', desc: 'Smaller capitals, the classic OSD size', values: { weight: 640, size: 13.5, width: 100, threshold: 42, outline: 'full', symbolStroke: 1.6 } },
};

export const SYSTEM_FAMILIES = ['Helvetica Neue', 'Helvetica', 'Arial', 'Roboto', 'Segoe UI', 'Verdana', 'DIN Alternate', 'Futura', 'Avenir Next', 'Menlo'];

let bundledLoaded = null;
export function loadBundledFont() {
  bundledLoaded ||= new FontFace(BUNDLED_FAMILY, `url(${interUrl})`, { weight: '100 900' }).load().then((f) => {
    document.fonts.add(f);
    return f;
  });
  return bundledLoaded;
}

export async function loadFontFile(file) {
  const name = `User ${file.name.replace(/\.\w+$/, '')}`.slice(0, 40);
  const face = await new FontFace(name, await file.arrayBuffer()).load();
  document.fonts.add(face);
  return name;
}

export function familyAvailable(family) {
  if (family === BUNDLED_FAMILY) return true;
  try {
    return document.fonts.check(`16px "${family}"`) && measureDiffers(family);
  } catch {
    return false;
  }
}

// document.fonts.check() returns true for unknown local fonts, so compare
// against a fallback to detect whether the family really exists.
function measureDiffers(family) {
  const c = document.createElement('canvas').getContext('2d');
  const probe = 'mmmWWWiii0123';
  c.font = '40px monospace';
  const a = c.measureText(probe).width;
  c.font = `40px "${family}", monospace`;
  return c.measureText(probe).width !== a;
}

// ---- pixel helpers -----------------------------------------------------------

function sample(ctx, w, h, threshold, ss = S) {
  const img = ctx.getImageData(0, 0, w * ss, h * ss).data;
  const out = new Uint8Array(w * h);
  const area = ss * ss * 255;
  const lim = threshold / 100;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = 0; dy < ss; dy++) {
        let o = ((y * ss + dy) * w * ss + x * ss) * 4 + 3;
        for (let dx = 0; dx < ss; dx++, o += 4) sum += img[o];
      }
      if (sum / area >= lim) out[y * w + x] = 2;
    }
  }
  return out;
}

export function applyOutline(px, w, h, mode) {
  if (mode === 'none') return px;
  const out = px.slice();
  const offsets = mode === 'shadow' ? [[1, 1], [1, 0], [0, 1]]
    : mode === 'thin' ? [[1, 0], [-1, 0], [0, 1], [0, -1]]
      : [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[y * w + x] !== 2) continue;
      for (const [dx, dy] of offsets) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        if (out[ny * w + nx] === 0) out[ny * w + nx] = 1;
      }
    }
  }
  return out;
}

// ---- symbols: drawn in 12×18 cell units ---------------------------------------

const SYMBOL_DRAW = {
  0x01: (c) => { circle(c, 6, 9, 3.6); c.fill(); },
  0x02: (c) => { circle(c, 6, 9, 3.2); c.stroke(); },
  0x03: (c) => { circle(c, 6, 9, 3.2); c.stroke(); c.beginPath(); c.arc(6, 9, 3.2, Math.PI / 2, -Math.PI / 2); c.fill(); },
  0x04: (c) => { circle(c, 4.5, 4.5, 2); c.stroke(); },
  0x05: (c) => { line(c, 3, 6, 9, 12); line(c, 9, 6, 3, 12); },
  0x06: (c) => line(c, 0, 9, 12, 9),
  0x07: (c) => { line(c, 0, 9, 12, 9); line(c, 6, 4, 6, 14); },
  0x08: (c) => { line(c, 6, 4, 6, 14.5); poly(c, [[2.5, 7.8], [6, 4], [9.5, 7.8]], false); },
  0x09: (c) => { line(c, 6, 3.5, 6, 14); poly(c, [[2.5, 10.2], [6, 14], [9.5, 10.2]], false); },
  0x0a: (c) => { line(c, 1.5, 9, 10.5, 9); poly(c, [[7, 5.5], [10.5, 9], [7, 12.5]], false); },
  0x0b: (c) => { line(c, 1.5, 9, 10.5, 9); poly(c, [[5, 5.5], [1.5, 9], [5, 12.5]], false); },
  0x0c: (c) => { poly(c, [[6, 4], [11, 13], [1, 13]], true); c.fill(); },
  0x0d: (c) => battery(c, 1),
  0x0e: (c) => battery(c, 0.5),
  0x0f: (c) => battery(c, 0),
  0x10: (c) => { c.save(); c.translate(6, 9.5); c.rotate(-Math.PI / 4); c.fillRect(-1.6, -1.6, 3.2, 3.2); c.fillRect(-6, -1.1, 3.4, 2.2); c.fillRect(2.6, -1.1, 3.4, 2.2); c.restore(); c.beginPath(); c.arc(6, 9.5, 5.6, Math.PI * 1.05, Math.PI * 1.45); c.stroke(); },
  0x11: (c) => { line(c, 6, 9, 6, 15); c.beginPath(); c.arc(6, 9, 3, -Math.PI * 0.85, -Math.PI * 0.15); c.stroke(); c.beginPath(); c.arc(6, 9, 5.5, -Math.PI * 0.85, -Math.PI * 0.15); c.stroke(); },
  0x12: (c) => { circle(c, 6, 13.6, 2.9); c.fill(); c.fillRect(4.9, 3, 2.2, 10); c.fillRect(7.6, 5, 1.6, 1); c.fillRect(7.6, 7.5, 1.6, 1); },
  0x13: (c) => { circle(c, 6, 9, 4.6); c.stroke(); line(c, 6, 9, 6, 6); line(c, 6, 9, 8.4, 9); },
  0x14: (c) => { c.beginPath(); c.arc(6, 8, 5, Math.PI, 0); c.closePath(); c.fill(); line(c, 1.2, 8, 6, 15); line(c, 10.8, 8, 6, 15); line(c, 6, 8, 6, 15); },
  0x15: (c) => { poly(c, [[1.8, 9.2], [6, 5], [10.2, 9.2]], false); c.strokeRect(3, 9, 6, 5.2); },
  0x16: (c) => { poly(c, [[7.2, 2.5], [3, 10], [6, 10], [4.8, 15.5], [9, 8], [6, 8]], true); c.fill(); },
  0x17: (c) => { c.strokeRect(1.8, 6.3, 8.4, 6.6); circle(c, 6, 9.6, 1.8); c.stroke(); c.fillRect(3.5, 4.6, 3, 1.7); },
};

function circle(c, x, y, r) {
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
}
function line(c, x1, y1, x2, y2) {
  c.beginPath();
  c.moveTo(x1, y1);
  c.lineTo(x2, y2);
  c.stroke();
}
function poly(c, pts, close) {
  c.beginPath();
  pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  if (close) c.closePath();
  else c.stroke();
}
function battery(c, frac) {
  c.strokeRect(3, 4.2, 6, 11);
  c.fillRect(4.8, 2.6, 2.4, 1.6);
  if (frac > 0) c.fillRect(4.4, 5.6 + 8.2 * (1 - frac), 3.2, 8.2 * frac);
}

// ---- generation -------------------------------------------------------------------

export function generateGlyphs(opts) {
  const o = { ...FONT_DEFAULTS, ...opts };
  const canvas = document.createElement('canvas');
  canvas.width = GW * S;
  canvas.height = GH * S;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const glyphs = Array.from({ length: 256 }, () => new Uint8Array(GLYPH_PX));
  const font = `${o.weight} ${o.size * S}px "${o.family}", "${BUNDLED_FAMILY}", sans-serif`;
  ctx.font = font;
  const capAscent = ctx.measureText('H').actualBoundingBoxAscent;
  const baseline = Math.round((GH * S + capAscent) / 2 + o.yOffset * S);
  const sx = o.width / 100;

  for (let code = 0x21; code <= 0x7e; code++) {
    let ch = String.fromCharCode(code);
    if (o.caps) ch = ch.toUpperCase();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = font;
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#fff';
    const m = ctx.measureText(ch);
    const left = m.actualBoundingBoxLeft;
    // Wide letters (M, W, %) are squeezed to fit the cell, leaving room for the outline.
    const room = (GW - (o.outline === 'none' ? 0 : o.outline === 'shadow' ? 1 : 2)) * S;
    const gx = Math.min(sx, room / Math.max(1, left + m.actualBoundingBoxRight));
    const inkW = (left + m.actualBoundingBoxRight) * gx;
    const x0 = (GW * S - inkW) / 2 + left * gx + o.xOffset * S;
    ctx.setTransform(gx, 0, 0, 1, x0, 0);
    ctx.fillText(ch, 0, baseline);
    if (ch === '0' && o.zero !== 'plain') {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const cx = GW * S / 2 + o.xOffset * S;
      const cy = baseline - capAscent / 2;
      if (o.zero === 'dotted') {
        ctx.beginPath();
        ctx.ellipse(cx, cy, inkW * 0.12, capAscent * 0.1, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.lineWidth = o.size * S * (o.weight / 900) * 0.13;
        line(ctx, cx + inkW * 0.22, cy - capAscent * 0.3, cx - inkW * 0.22, cy + capAscent * 0.3);
      }
    }
    glyphs[code] = applyOutline(sample(ctx, GW, GH, o.threshold), GW, GH, o.outline);
  }

  for (const s of SYMBOLS) {
    const draw = SYMBOL_DRAW[s.code];
    if (!draw) continue;
    ctx.setTransform(S, 0, 0, S, 0, 0);
    ctx.clearRect(0, 0, GW, GH);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = o.symbolStroke;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    draw(ctx);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    glyphs[s.code] = applyOutline(sample(ctx, GW, GH, 45), GW, GH, o.outline);
  }

  const logo = renderLogo(o.logo, o.family);
  for (let r = 0; r < LOGO_ROWS; r++) {
    for (let c = 0; c < LOGO_COLS; c++) {
      const g = new Uint8Array(GLYPH_PX);
      for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) g[y * GW + x] = logo[(r * GH + y) * LOGO_COLS * GW + c * GW + x];
      glyphs[LOGO_START + r * LOGO_COLS + c] = g;
    }
  }
  return glyphs;
}

const logoImages = new Map();

// 288 × 72 px logo from text or an uploaded image.
export function renderLogo(l, family) {
  const W = LOGO_COLS * GW;
  const H = LOGO_ROWS * GH;
  const ss = 4;
  const canvas = document.createElement('canvas');
  canvas.width = W * ss;
  canvas.height = H * ss;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let px;
  if (l.mode === 'image' && l.image && logoImages.get(l.image)?.complete) {
    const img = logoImages.get(l.image);
    const k = Math.min((W * ss) / img.width, (H * ss) / img.height);
    const w = img.width * k;
    const h = img.height * k;
    ctx.drawImage(img, (W * ss - w) / 2, (H * ss - h) / 2, w, h);
    const d = ctx.getImageData(0, 0, W * ss, H * ss).data;
    // luminance (or its inverse) becomes coverage
    for (let i = 0; i < d.length; i += 4) {
      const lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
      const v = l.invert ? 1 - lum : lum;
      d[i + 3] = d[i + 3] * v;
    }
    ctx.putImageData(new ImageData(d, W * ss, H * ss), 0, 0);
    px = sample(ctx, W, H, l.threshold, ss);
  } else {
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const big = `${l.weight} ${l.size * ss}px "${family}", "${BUNDLED_FAMILY}", sans-serif`;
    if (l.line2) {
      ctx.font = big;
      ctx.fillText(l.line1, (W * ss) / 2, H * ss * 0.38);
      ctx.font = `${Math.max(400, l.weight - 200)} ${l.size * 0.42 * ss}px "${family}", "${BUNDLED_FAMILY}", sans-serif`;
      ctx.fillText(l.line2, (W * ss) / 2, H * ss * 0.8);
    } else {
      ctx.font = big;
      ctx.fillText(l.line1, (W * ss) / 2, (H * ss) / 2);
    }
    px = sample(ctx, W, H, 45, ss);
  }
  return l.outline ? applyOutline(px, W, H, 'full') : px;
}

export function preloadLogoImage(dataUrl) {
  return new Promise((resolve) => {
    if (logoImages.get(dataUrl)?.complete) return resolve();
    const img = new Image();
    img.onload = () => resolve();
    img.onerror = () => resolve();
    img.src = dataUrl;
    logoImages.set(dataUrl, img);
  });
}

// 16×16 sprite sheet (one glyph per cell) at the given pixel scale.
export function glyphSheet(glyphs, scale = 1, { checker = false } = {}) {
  const c = document.createElement('canvas');
  c.width = 16 * GW * scale;
  c.height = 16 * GH * scale;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(c.width, c.height);
  const d = img.data;
  for (let code = 0; code < 256; code++) {
    const g = glyphs[code];
    const ox = (code % 16) * GW * scale;
    const oy = Math.floor(code / 16) * GH * scale;
    for (let y = 0; y < GH * scale; y++) {
      for (let x = 0; x < GW * scale; x++) {
        const v = g[Math.floor(y / scale) * GW + Math.floor(x / scale)];
        const o = ((oy + y) * c.width + ox + x) * 4;
        if (v === 2) { d[o] = d[o + 1] = d[o + 2] = 255; d[o + 3] = 255; }
        else if (v === 1) { d[o + 3] = 255; }
        else if (checker) { const k = ((x >> 2) + (y >> 2)) & 1 ? 70 : 58; d[o] = d[o + 1] = d[o + 2] = k; d[o + 3] = 255; }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
