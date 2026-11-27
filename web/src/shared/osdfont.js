// Analog OSD font: 256 glyphs of 12×18 px for MAX7456 / AT7456E.
// A glyph is a Uint8Array(216), row-major: 0 = transparent, 1 = black, 2 = white.
//
// Character map (the firmware must use the same codes):
//   0x00        blank
//   0x01-0x1F   symbols (SYMBOLS below)
//   0x20-0x7E   ASCII
//   0x7F-0x9F   spare (user glyphs)
//   0xA0-0xFF   boot logo, 24 × 4 characters (288 × 72 px)

export const GW = 12;
export const GH = 18;
export const GLYPH_PX = GW * GH;
export const LOGO_START = 0xa0;
export const LOGO_COLS = 24;
export const LOGO_ROWS = 4;

export const SYMBOLS = [
  { code: 0x01, ch: '●', name: 'Dot (on / recording)' },
  { code: 0x02, ch: '○', name: 'Ring (off)' },
  { code: 0x03, ch: '◐', name: 'Half dot (idle)' },
  { code: 0x04, ch: '°', name: 'Degree' },
  { code: 0x05, ch: '×', name: 'Cross (fired)' },
  { code: 0x06, ch: '─', name: 'Crosshair arm' },
  { code: 0x07, ch: '┼', name: 'Crosshair centre' },
  { code: 0x08, ch: '↑', name: 'Arrow up' },
  { code: 0x09, ch: '↓', name: 'Arrow down' },
  { code: 0x0a, ch: '→', name: 'Arrow right' },
  { code: 0x0b, ch: '←', name: 'Arrow left' },
  { code: 0x0c, ch: '▲', name: 'Apogee' },
  { code: 0x0d, ch: '', name: 'Battery full' },
  { code: 0x0e, ch: '', name: 'Battery half' },
  { code: 0x0f, ch: '', name: 'Battery empty' },
  { code: 0x10, ch: '', name: 'Satellite' },
  { code: 0x11, ch: '', name: 'Antenna / link' },
  { code: 0x12, ch: '', name: 'Thermometer' },
  { code: 0x13, ch: '', name: 'Clock' },
  { code: 0x14, ch: '', name: 'Parachute' },
  { code: 0x15, ch: '', name: 'Pad / home' },
  { code: 0x16, ch: '', name: 'Bolt / power' },
  { code: 0x17, ch: '', name: 'Camera' },
];

const CHAR_TO_CODE = new Map(SYMBOLS.map((s) => [s.ch, s.code]));

export function charCode(ch) {
  if (CHAR_TO_CODE.has(ch)) return CHAR_TO_CODE.get(ch);
  const c = ch.codePointAt(0);
  if (c >= 0x20 && c <= 0x7e) return c;
  return 0x3f; // '?'
}

export function codeLabel(code) {
  if (code === 0) return 'Blank';
  const s = SYMBOLS.find((x) => x.code === code);
  if (s) return s.name;
  if (code >= 0x20 && code <= 0x7e) return code === 0x20 ? 'Space' : `"${String.fromCharCode(code)}"`;
  if (code >= LOGO_START) return `Logo ${code - LOGO_START + 1}/${LOGO_COLS * LOGO_ROWS}`;
  return 'Spare';
}

// ---- .mcm (MAX7456 character memory) ---------------------------------------
// Text file: "MAX7456" then 256 × 64 lines of 8 binary digits. Each glyph is
// 54 data bytes (4 px per byte, 2 bits each) + 10 padding bytes.
// Pixel bits: 00 black, 10 white, 01 transparent.

const PX_BITS = [0b01, 0b00, 0b10]; // transparent, black, white

export function glyphToBytes(g) {
  const out = new Uint8Array(54);
  for (let i = 0; i < GLYPH_PX; i++) out[i >> 2] |= PX_BITS[g[i]] << (6 - 2 * (i & 3));
  return out;
}

export function bytesToGlyph(b) {
  const g = new Uint8Array(GLYPH_PX);
  for (let i = 0; i < GLYPH_PX; i++) {
    const v = (b[i >> 2] >> (6 - 2 * (i & 3))) & 3;
    g[i] = v === 0b00 ? 1 : v === 0b10 ? 2 : 0;
  }
  return g;
}

export function encodeMcm(glyphs) {
  const lines = ['MAX7456'];
  for (let c = 0; c < 256; c++) {
    const bytes = glyphToBytes(glyphs[c] || new Uint8Array(GLYPH_PX));
    for (let i = 0; i < 64; i++) lines.push((i < 54 ? bytes[i] : 0x55).toString(2).padStart(8, '0'));
  }
  return lines.join('\r\n') + '\r\n';
}

export function decodeMcm(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0] !== 'MAX7456') throw new Error('Not an MCM font (missing MAX7456 header)');
  const data = lines.slice(1);
  if (data.length < 256 * 64) throw new Error(`Truncated font: ${Math.floor(data.length / 64)} of 256 characters`);
  const glyphs = [];
  for (let c = 0; c < 256; c++) {
    const b = new Uint8Array(54);
    for (let i = 0; i < 54; i++) {
      const line = data[c * 64 + i];
      if (!/^[01]{8}$/.test(line)) throw new Error(`Bad line in character ${c}`);
      b[i] = parseInt(line, 2);
    }
    glyphs.push(bytesToGlyph(b));
  }
  return glyphs;
}

export function fontChecksum(glyphs) {
  let h = 0x811c9dc5;
  for (const g of glyphs) for (const v of g) h = Math.imul(h ^ v, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

export const glyphToB64 = (g) => btoa(String.fromCharCode(...g));
export const b64ToGlyph = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
