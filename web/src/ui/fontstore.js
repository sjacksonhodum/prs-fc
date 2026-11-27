// The user's analog OSD font: generator settings + hand edits (+ optional
// imported .mcm base), persisted in this browser.
import { Emitter } from '../core/emitter.js';
import { encodeMcm, decodeMcm, glyphToB64, b64ToGlyph, fontChecksum, GLYPH_PX } from '../shared/osdfont.js';
import { FONT_DEFAULTS, FONT_PRESETS, generateGlyphs, glyphSheet, loadBundledFont, preloadLogoImage } from './fontgen.js';

const KEY = 'prs.osdfont.v1';

class FontStore extends Emitter {
  constructor() {
    super();
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
    this.settings = { ...FONT_DEFAULTS, ...(saved.settings || {}), logo: { ...FONT_DEFAULTS.logo, ...(saved.settings?.logo || {}) } };
    this.edits = saved.edits || {};
    this.imported = saved.imported || null; // array of 256 base64 glyphs
    this.glyphs = Array.from({ length: 256 }, () => new Uint8Array(GLYPH_PX));
    this.sprite = null;
    this.ready = this.#regen();
  }

  #persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ settings: this.settings, edits: this.edits, imported: this.imported }));
    } catch {
      // image logos can exceed quota; drop the image rather than lose the font
      localStorage.setItem(KEY, JSON.stringify({ settings: { ...this.settings, logo: { ...this.settings.logo, image: null } }, edits: this.edits, imported: this.imported }));
    }
  }

  async #regen() {
    await loadBundledFont();
    try { await document.fonts.load(`${this.settings.weight} 40px "${this.settings.family}"`); } catch {}
    if (this.settings.logo.image) await preloadLogoImage(this.settings.logo.image);
    const base = this.imported ? this.imported.map(b64ToGlyph) : generateGlyphs(this.settings);
    for (const [code, b64] of Object.entries(this.edits)) base[Number(code)] = b64ToGlyph(b64);
    this.glyphs = base;
    this.sprite = glyphSheet(base, 1).toDataURL();
    this.checksum = fontChecksum(base);
    this.emit('change');
  }

  #timer = null;
  #schedule() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => (this.ready = this.#regen()), 40);
    this.#persist();
  }

  update(partial) {
    Object.assign(this.settings, partial);
    this.#schedule();
  }

  updateLogo(partial) {
    this.settings.logo = { ...this.settings.logo, ...partial };
    this.#schedule();
  }

  applyPreset(id) {
    this.update({ ...FONT_PRESETS[id].values, preset: id });
  }

  isEdited(code) {
    return code in this.edits;
  }

  setGlyph(code, glyph) {
    this.edits[code] = glyphToB64(glyph);
    this.glyphs[code] = glyph;
    this.#schedule();
  }

  resetGlyph(code) {
    delete this.edits[code];
    this.#schedule();
  }

  resetAllEdits() {
    this.edits = {};
    this.#schedule();
  }

  resetSettings() {
    this.settings = structuredClone(FONT_DEFAULTS);
    this.#schedule();
  }

  importMcm(text) {
    this.imported = decodeMcm(text).map(glyphToB64);
    this.edits = {};
    this.#schedule();
  }

  useGenerator() {
    this.imported = null;
    this.#schedule();
  }

  exportMcm() {
    return encodeMcm(this.glyphs);
  }
}

export const fontStore = new FontStore();
