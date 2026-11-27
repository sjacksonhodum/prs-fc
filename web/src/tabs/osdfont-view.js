import { h, text, fill, download, pickFile } from '../ui/dom.js';
import { panel, field, select, toggle, segmented, button, number, textInput } from '../ui/components.js';
import { toast, confirmDialog } from '../ui/toast.js';
import { fontStore } from '../ui/fontstore.js';
import { FONT_PRESETS, SYSTEM_FAMILIES, BUNDLED_FAMILY, familyAvailable, loadFontFile, glyphSheet, preloadLogoImage } from '../ui/fontgen.js';
import { GW, GH, GLYPH_PX, LOGO_START, LOGO_COLS, LOGO_ROWS, charCode, codeLabel, glyphToBytes, fontChecksum } from '../shared/osdfont.js';

const SAMPLE = [
  'PRS-1        ●REC 01:23',
  'ALT 312.4M   VS ↑ 48.2',
  '▲ MAX 551M   T+00:09',
  'CAM● VTX● GPS◐ BCN○',
  '\u0010 14 3D  \u0011 LQ 100  7.86V',
  'Recovery 40.8812345 -119.12',
  '0123456789 °C × ←→',
];
// sample strings use real symbol characters; map placeholder control chars to symbols
const PLACEHOLDER = { '\u0010': 0x10, '\u0011': 0x11 };

const userFamilies = new Set();

function slider({ value, min, max, step = 1, unit = '', onInput }) {
  const out = h('span', { class: 'slider-val mono' }, `${value}${unit}`);
  const input = h('input', { type: 'range', min, max, step, value, class: 'grow' });
  input.oninput = () => {
    text(out, `${input.value}${unit}`);
    onInput(Number(input.value));
  };
  return h('span', { class: 'slider' }, input, out);
}

// Draw strings with the font onto a canvas, over a video-like background.
function drawStrings(canvas, glyphs, lines, scale) {
  const cols = Math.max(...lines.map((l) => [...l].length));
  canvas.width = cols * GW * scale + 2 * GW * scale;
  canvas.height = lines.length * GH * scale + GH * scale;
  const ctx = canvas.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, canvas.height);
  g.addColorStop(0, '#41566a');
  g.addColorStop(0.5, '#8a9aa3');
  g.addColorStop(0.52, '#6f6c5c');
  g.addColorStop(1, '#3c3c33');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  lines.forEach((line, row) => {
    [...line].forEach((ch, col) => {
      const code = PLACEHOLDER[ch] ?? charCode(ch);
      const glyph = glyphs[code];
      const ox = (col + 1) * GW * scale;
      const oy = (row + 0.5) * GH * scale;
      for (let y = 0; y < GH * scale; y++) {
        for (let x = 0; x < GW * scale; x++) {
          const v = glyph[Math.floor(y / scale) * GW + Math.floor(x / scale)];
          if (!v) continue;
          const o = ((Math.floor(oy) + y) * canvas.width + ox + x) * 4;
          const c = v === 2 ? 255 : 0;
          d[o] = d[o + 1] = d[o + 2] = c;
        }
      }
    });
  });
  ctx.putImageData(img, 0, 0);
}

export function mountFontView(root, ctx) {
  const { fc } = ctx;
  const s = () => fontStore.settings;
  let selected = 0x41; // 'A'
  let tool = 2; // paint white

  // ---------------------------------------------------------------- style panel
  const families = () => [
    [BUNDLED_FAMILY, 'Inter (bundled, Helvetica-style)'],
    ...SYSTEM_FAMILIES.filter(familyAvailable).map((f) => [f, f]),
    ...[...userFamilies].map((f) => [f, f.replace(/^User /, '') + ' (uploaded)']),
  ];
  const familyBox = h('span', { class: 'row', style: { flexWrap: 'nowrap' } });
  const renderFamily = () => fill(familyBox,
    select({ value: s().family, options: families(), onChange: (v) => fontStore.update({ family: v }) }),
    button('', { icon: 'upload', small: true, variant: 'ghost', title: 'Load a font file (.ttf, .otf, .woff2)', onClick: async () => {
      const f = await pickFile('.ttf,.otf,.woff,.woff2');
      if (!f) return;
      try {
        const name = await loadFontFile(f);
        userFamilies.add(name);
        fontStore.update({ family: name });
        renderFamily();
        toast(`Loaded ${f.name}. Uploaded fonts last until you reload the page.`, 'ok');
      } catch (e) {
        toast(`Could not load font: ${e.message}`, 'error');
      }
    } }));

  const presetRow = h('div', { class: 'preset-chips' });
  const renderPresets = () => fill(presetRow, Object.entries(FONT_PRESETS).map(([id, p]) =>
    h('button', { type: 'button', class: ['chip-toggle', s().preset === id && 'on'], title: p.desc, onclick: () => { fontStore.applyPreset(id); rebuildControls(); } }, p.label)));

  const controls = h('div', { class: 'fields fields-compact' });
  function rebuildControls() {
    renderPresets();
    renderFamily();
    const st = s();
    fill(controls,
      field('Typeface', familyBox),
      field('Weight', slider({ value: st.weight, min: 300, max: 900, step: 10, onInput: (v) => fontStore.update({ weight: v, preset: null }) })),
      field('Size', slider({ value: st.size, min: 10, max: 19, step: 0.5, unit: ' px', onInput: (v) => fontStore.update({ size: v, preset: null }) }), { help: 'Cap height grows with size. The cell is 12 × 18 pixels.' }),
      field('Width', slider({ value: st.width, min: 65, max: 120, step: 1, unit: '%', onInput: (v) => fontStore.update({ width: v, preset: null }) })),
      field('Stroke', slider({ value: st.threshold, min: 20, max: 75, step: 1, unit: '%', onInput: (v) => fontStore.update({ threshold: v, preset: null }) }), { help: 'How much of a pixel must be covered to turn white. Lower is bolder.' }),
      field('Outline', segmented({ value: st.outline, small: true, options: [['none', 'None'], ['thin', 'Thin'], ['full', 'Full'], ['shadow', 'Shadow']], onChange: (v) => fontStore.update({ outline: v }) }), { help: 'Black edge that keeps text readable over bright sky.' }),
      field('Offset', h('span', { class: 'row' },
        number({ value: st.xOffset, min: -3, max: 3, step: 0.5, unit: 'x', onChange: (v) => fontStore.update({ xOffset: v }) }),
        number({ value: st.yOffset, min: -4, max: 4, step: 0.5, unit: 'y', onChange: (v) => fontStore.update({ yOffset: v }) }))),
      field('Lowercase', segmented({ value: st.caps ? 'caps' : 'mixed', small: true, options: [['mixed', 'Real lowercase'], ['caps', 'Small caps']], onChange: (v) => fontStore.update({ caps: v === 'caps' }) })),
      field('Zero', segmented({ value: st.zero, small: true, options: [['plain', '0'], ['slashed', 'Slashed'], ['dotted', 'Dotted']], onChange: (v) => fontStore.update({ zero: v }) }), { help: 'Tells 0 from O at a glance.' }),
      field('Symbol stroke', slider({ value: st.symbolStroke, min: 1, max: 3, step: 0.1, unit: ' px', onInput: (v) => fontStore.update({ symbolStroke: v }) })));
    renderLogoControls();
  }

  // ---------------------------------------------------------------- logo panel
  const logoControls = h('div', { class: 'fields fields-compact' });
  function renderLogoControls() {
    const l = s().logo;
    fill(logoControls,
      field('Source', segmented({ value: l.mode, small: true, options: [['text', 'Text'], ['image', 'Image']], onChange: (v) => { fontStore.updateLogo({ mode: v }); renderLogoControls(); } })),
      l.mode === 'text' && field('Line 1', textInput({ value: l.line1, max: 16, onChange: (v) => fontStore.updateLogo({ line1: v }) })),
      l.mode === 'text' && field('Line 2', textInput({ value: l.line2, max: 32, placeholder: 'optional', onChange: (v) => fontStore.updateLogo({ line2: v }) })),
      l.mode === 'text' && field('Size', slider({ value: l.size, min: 20, max: 64, step: 1, unit: ' px', onInput: (v) => fontStore.updateLogo({ size: v }) })),
      l.mode === 'text' && field('Weight', slider({ value: l.weight, min: 400, max: 900, step: 50, onInput: (v) => fontStore.updateLogo({ weight: v }) })),
      l.mode === 'image' && field('Image', button(l.image ? 'Replace image' : 'Choose image', { small: true, icon: 'upload', onClick: async () => {
        const f = await pickFile('image/*');
        if (!f) return;
        const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
        await preloadLogoImage(url);
        fontStore.updateLogo({ image: url });
        renderLogoControls();
      } }), { help: 'Scaled to fit 288 × 72 px. Bright areas become white.' }),
      l.mode === 'image' && field('Invert', toggle({ value: l.invert, onChange: (v) => fontStore.updateLogo({ invert: v }) }), { help: 'Use for dark logos on a light background.' }),
      l.mode === 'image' && field('Threshold', slider({ value: l.threshold, min: 10, max: 90, unit: '%', onInput: (v) => fontStore.updateLogo({ threshold: v }) })),
      field('Outline', toggle({ value: l.outline, onChange: (v) => fontStore.updateLogo({ outline: v }) })));
  }

  // ---------------------------------------------------------------- preview + charset
  const previewCanvas = h('canvas', { class: 'font-preview' });
  const logoCanvas = h('canvas', { class: 'font-preview' });
  const previewPanel = panel('Preview', {
    sub: 'Pixel-exact, as the OSD chip draws it',
  }, h('div', { class: 'font-preview-wrap' }, previewCanvas), h('div', { class: 'small dim', style: { margin: '12px 0 6px' } }, 'Boot logo'), h('div', { class: 'font-preview-wrap' }, logoCanvas));

  const charCanvas = h('canvas', { class: 'charset', tabindex: 0, 'aria-label': 'Character map' });
  const hoverInfo = h('span', { class: 'panel-sub mono' });
  const charPanel = panel('Character map', { actions: hoverInfo }, h('div', { class: 'charset-wrap' }, charCanvas),
    h('div', { class: 'row small muted', style: { marginTop: '8px', gap: '14px' } },
      h('span', '01–17 symbols'), h('span', '20–7E text'), h('span', '7F–9F spare'), h('span', 'A0–FF logo'),
      h('span', { class: 'row' }, h('span', { class: 'edited-mark' }), 'edited by hand')));
  const CS = 3; // charset pixel scale
  const cellW = GW * CS + 2;
  const cellH = GH * CS + 2;

  function renderCharset() {
    const sheet = glyphSheet(fontStore.glyphs, CS, { checker: true });
    charCanvas.width = 16 * cellW;
    charCanvas.height = 16 * cellH;
    const c = charCanvas.getContext('2d');
    c.fillStyle = '#0e1012';
    c.fillRect(0, 0, charCanvas.width, charCanvas.height);
    for (let code = 0; code < 256; code++) {
      const col = code % 16;
      const row = code >> 4;
      c.drawImage(sheet, col * GW * CS, row * GH * CS, GW * CS, GH * CS, col * cellW + 1, row * cellH + 1, GW * CS, GH * CS);
      if (fontStore.isEdited(code)) {
        c.fillStyle = '#ff7a1a';
        c.beginPath();
        c.moveTo(col * cellW + cellW - 9, row * cellH + 1);
        c.lineTo(col * cellW + cellW - 1, row * cellH + 1);
        c.lineTo(col * cellW + cellW - 1, row * cellH + 9);
        c.fill();
      }
    }
    c.strokeStyle = '#ff7a1a';
    c.lineWidth = 2;
    c.strokeRect((selected % 16) * cellW + 1, (selected >> 4) * cellH + 1, cellW - 2, cellH - 2);
  }
  const codeAt = (e) => {
    const r = charCanvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * 16);
    const y = Math.floor(((e.clientY - r.top) / r.height) * 16);
    return Math.max(0, Math.min(255, y * 16 + x));
  };
  charCanvas.addEventListener('pointermove', (e) => {
    const code = codeAt(e);
    text(hoverInfo, `0x${code.toString(16).toUpperCase().padStart(2, '0')} ${codeLabel(code)}`);
  });
  charCanvas.addEventListener('pointerleave', () => text(hoverInfo, ''));
  charCanvas.addEventListener('click', (e) => { selected = codeAt(e); renderCharset(); renderEditor(); });
  charCanvas.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -16, ArrowDown: 16 }[e.key];
    if (d == null) return;
    e.preventDefault();
    selected = (selected + d + 256) % 256;
    renderCharset();
    renderEditor();
  });

  function renderPreview() {
    drawStrings(previewCanvas, fontStore.glyphs, SAMPLE, 1);
    const scale = 1;
    logoCanvas.width = (LOGO_COLS + 2) * GW * scale;
    logoCanvas.height = (LOGO_ROWS + 1) * GH * scale;
    const rows = Array.from({ length: LOGO_ROWS }, (_, r) => Array.from({ length: LOGO_COLS }, (_, c) => String.fromCharCode(LOGO_START + r * LOGO_COLS + c)).join(''));
    drawLogo(logoCanvas, fontStore.glyphs, rows, scale);
  }
  function drawLogo(canvas, glyphs, lines, scale) {
    // like drawStrings but codes are raw (above ASCII)
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#2b333a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    lines.forEach((line, row) => [...line].forEach((ch, col) => {
      const g = glyphs[ch.charCodeAt(0)];
      for (let y = 0; y < GH * scale; y++) for (let x = 0; x < GW * scale; x++) {
        const v = g[Math.floor(y / scale) * GW + Math.floor(x / scale)];
        if (!v) continue;
        const o = ((Math.floor((row + 0.5) * GH * scale) + y) * canvas.width + (col + 1) * GW * scale + x) * 4;
        d[o] = d[o + 1] = d[o + 2] = v === 2 ? 255 : 0;
      }
    }));
    ctx.putImageData(img, 0, 0);
  }

  // ---------------------------------------------------------------- glyph editor
  const PX = 18;
  const editCanvas = h('canvas', { class: 'glyph-editor', width: GW * PX, height: GH * PX });
  const editTitle = h('div', { class: 'glyph-title' });
  const editActions = h('div', { class: 'row', style: { gap: '4px', marginTop: '10px' } });
  let working = null;
  function renderEditor() {
    working = fontStore.glyphs[selected].slice();
    const edited = fontStore.isEdited(selected);
    fill(editTitle, h('span', { class: 'mono' }, `0x${selected.toString(16).toUpperCase().padStart(2, '0')}`), h('span', codeLabel(selected)), edited && h('span', { class: 'pill pill-accent' }, 'edited'));
    fill(editActions,
      ...[['←', -1, 0], ['→', 1, 0], ['↑', 0, -1], ['↓', 0, 1]].map(([l, dx, dy]) => button(l, { small: true, variant: 'ghost', title: 'Shift glyph', onClick: () => commit(shift(working, dx, dy)) })),
      button('Invert', { small: true, variant: 'ghost', onClick: () => commit(working.map((v) => (v === 2 ? 0 : v === 0 ? 2 : 1))) }),
      button('Outline', { small: true, variant: 'ghost', title: 'Add black outline around white pixels', onClick: () => commit(outline(working)) }),
      button('Clear', { small: true, variant: 'ghost', onClick: () => commit(new Uint8Array(GLYPH_PX)) }),
      edited && button('Reset', { small: true, onClick: () => fontStore.resetGlyph(selected) }));
    paintEditor();
  }
  function paintEditor() {
    const c = editCanvas.getContext('2d');
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      const v = working[y * GW + x];
      c.fillStyle = v === 2 ? '#ffffff' : v === 1 ? '#000000' : ((x + y) & 1 ? '#3b4249' : '#333a40');
      c.fillRect(x * PX, y * PX, PX, PX);
    }
    c.strokeStyle = 'rgba(255,255,255,0.06)';
    c.lineWidth = 1;
    for (let x = 0; x <= GW; x++) { c.beginPath(); c.moveTo(x * PX + 0.5, 0); c.lineTo(x * PX + 0.5, GH * PX); c.stroke(); }
    for (let y = 0; y <= GH; y++) { c.beginPath(); c.moveTo(0, y * PX + 0.5); c.lineTo(GW * PX, y * PX + 0.5); c.stroke(); }
  }
  const commit = (g) => {
    working = g;
    fontStore.setGlyph(selected, g);
    paintEditor();
  };
  let painting = null;
  const pxAt = (e) => {
    const r = editCanvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * GW);
    const y = Math.floor(((e.clientY - r.top) / r.height) * GH);
    return x >= 0 && y >= 0 && x < GW && y < GH ? y * GW + x : -1;
  };
  editCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
  editCanvas.addEventListener('pointerdown', (e) => {
    editCanvas.setPointerCapture(e.pointerId);
    painting = e.button === 2 ? 0 : tool;
    const i = pxAt(e);
    if (i >= 0) { working[i] = painting; paintEditor(); }
  });
  editCanvas.addEventListener('pointermove', (e) => {
    if (painting == null) return;
    const i = pxAt(e);
    if (i >= 0 && working[i] !== painting) { working[i] = painting; paintEditor(); }
  });
  editCanvas.addEventListener('pointerup', () => {
    if (painting == null) return;
    painting = null;
    commit(working);
  });
  const toolSeg = segmented({ value: tool, small: true, options: [[2, 'White'], [1, 'Black'], [0, 'Clear']], onChange: (v) => (tool = v) });
  const editorPanel = panel('Glyph', { actions: toolSeg },
    editTitle,
    h('div', { class: 'glyph-editor-wrap' }, editCanvas),
    h('div', { class: 'tiny muted', style: { marginTop: '6px' } }, 'Left-drag paints, right-drag clears.'),
    editActions);

  // ---------------------------------------------------------------- file / upload
  const fcState = h('div', { class: 'small' });
  const progress = h('div', { class: 'progress', hidden: true }, h('div', { class: 'progress-fill' }));
  const sourceInfo = h('div', { class: 'small dim' });
  const uploadBtn = button('Upload to FC', { variant: 'primary', icon: 'upload', onClick: async () => {
    if (!(await confirmDialog({ title: 'Write font to the OSD chip?', body: 'All 256 characters are written to the chip\'s memory. It takes about 5 seconds and the OSD flickers while it runs. The FC must be disarmed.', confirm: 'Upload' }))) return;
    progress.hidden = false;
    const bar = progress.firstChild;
    try {
      await fc.writeFont(fontStore.glyphs.map(glyphToBytes), (f) => (bar.style.width = `${f * 100}%`));
      await fc.refreshStatus();
      toast('Font written to the OSD chip', 'ok');
    } catch (e) {
      toast(`Upload failed: ${e.message}`, 'error');
    } finally {
      setTimeout(() => (progress.hidden = true), 600);
    }
  } });
  const filePanel = panel('Font file', {},
    sourceInfo,
    h('div', { class: 'row', style: { gap: '6px', margin: '10px 0' } },
      button('Export .mcm', { small: true, icon: 'download', onClick: () => download(`${fc.config?.board.name || 'prs'}-osd-font.mcm`, fontStore.exportMcm(), 'text/plain') }),
      button('Import .mcm', { small: true, icon: 'upload', onClick: async () => {
        const f = await pickFile('.mcm');
        if (!f) return;
        try {
          fontStore.importMcm(await f.text());
          toast(`Imported ${f.name}`, 'ok');
        } catch (e) {
          toast(e.message, 'error');
        }
      } })),
    h('div', { class: 'hr' }),
    fcState,
    h('div', { style: { margin: '10px 0' } }, progress),
    uploadBtn);

  function renderFileInfo() {
    const n = Object.keys(fontStore.edits).length;
    fill(sourceInfo,
      fontStore.imported ? 'Imported .mcm' : `Generated from ${s().family === BUNDLED_FAMILY ? 'Inter' : s().family.replace(/^User /, '')}`,
      n ? ` · ${n} hand-edited glyph${n > 1 ? 's' : ''}` : '',
      h('div', { class: 'row', style: { gap: '4px', marginTop: '6px' } },
        fontStore.imported && button('Back to generator', { small: true, variant: 'ghost', onClick: () => fontStore.useGenerator() }),
        n > 0 && button('Discard edits', { small: true, variant: 'ghost', onClick: async () => {
          if (await confirmDialog({ title: 'Discard hand edits?', body: `${n} edited glyph${n > 1 ? 's' : ''} return to the generated version.`, confirm: 'Discard', danger: true })) fontStore.resetAllEdits();
        } }),
        button('Default style', { small: true, variant: 'ghost', onClick: () => { fontStore.resetSettings(); rebuildControls(); } })));
    renderFcState();
  }
  function renderFcState() {
    if (!fc.connected) return fill(fcState, h('span', { class: 'muted' }, 'Connect to upload.'));
    const onFc = fc.status?.osdFont;
    const mine = fontChecksum(fontStore.glyphs);
    uploadBtn.disabled = fc.config.osd.mode !== 'analog';
    fill(fcState,
      fc.config.osd.mode !== 'analog' ? h('span', { class: 'muted' }, 'Digital OSD uses the goggles\' own font. Switch the OSD to analog to upload.')
        : onFc?.checksum === mine ? h('span', { class: 'row' }, h('span', { class: 'dot dot-ok' }), 'This font is on the OSD chip')
          : h('span', { class: 'row' }, h('span', { class: 'dot dot-warn' }), 'The OSD chip has a different font'));
  }

  // ---------------------------------------------------------------- layout
  root.append(h('div', { class: 'font-layout' },
    h('div', { class: 'stack' },
      panel('Style', {}, presetRow, h('div', { style: { height: '12px' } }), controls),
      panel('Boot logo', { sub: `${LOGO_COLS} × ${LOGO_ROWS} characters` }, logoControls)),
    h('div', { class: 'stack' }, previewPanel, charPanel),
    h('div', { class: 'stack' }, editorPanel, filePanel)));
  rebuildControls();

  const refresh = () => {
    renderPreview();
    renderCharset();
    renderEditor();
    renderFileInfo();
  };
  ctx.onDestroy(fontStore.on('change', refresh));
  ctx.on('status', renderFcState);
  fontStore.ready.then(refresh);
}

function shift(g, dx, dy) {
  const out = new Uint8Array(GLYPH_PX);
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
    const sx = x - dx;
    const sy = y - dy;
    if (sx >= 0 && sy >= 0 && sx < GW && sy < GH) out[y * GW + x] = g[sy * GW + sx];
  }
  return out;
}

function outline(g) {
  const out = g.slice();
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
    if (g[y * GW + x] !== 2) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < GW && ny < GH && out[ny * GW + nx] === 0) out[ny * GW + nx] = 1;
    }
  }
  return out;
}
