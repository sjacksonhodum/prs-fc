import { h, text, fill } from '../ui/dom.js';
import { panel, field, select, toggle, segmented, button, number, textInput } from '../ui/components.js';
import { pageHeader, onTelemetry, notice } from '../ui/page.js';
import { confirmDialog, toast } from '../ui/toast.js';
import { OSD_SYSTEMS, OSD_PRESETS, OSD_SAMPLE, osdGrid, osdElements, elementWidth, elementText, applyPreset } from '../shared/osd.js';
import { FLAG, PHASES, PHASE_LABEL } from '../shared/constants.js';
import { fontStore } from '../ui/fontstore.js';
import { charCode } from '../shared/osdfont.js';
import { tabsBar } from '../ui/components.js';
import { mountFontView } from './osdfont-view.js';

export default {
  id: 'osd',
  title: 'OSD',
  icon: 'osd',
  group: 'Radio & video',
  section: 'osd',
  mount(root, ctx) {
    const { fc } = ctx;
    const ui = { live: false, grid: true, preview: 'active', selected: null, profile: fc.status?.osdProfile ?? 1 };

    const mode = () => fc.config.osd.mode;
    const grid = () => osdGrid(fc.config.osd);
    const profiles = () => fc.config.osd.profiles;
    const lpath = (m = mode(), p = ui.profile) => `osd.profiles.${p}.layouts.${m}`;
    const layout = () => fc.get(lpath()) || [];
    const setLayout = (l) => fc.set(lpath(), l);
    const elements = () => osdElements(fc.config.power.rails);
    const elById = () => Object.fromEntries(elements().map((e) => [e.id, e]));

    const renderCtx = () => ({
      units: fc.config.osd.units,
      name: fc.config.board.name,
      rails: fc.config.power.rails,
      pyro: fc.config.recovery.pyro,
      cells: fc.config.power.cells,
      warnCell: fc.config.power.warnCell,
      critCell: fc.config.power.critCell,
      home: fc.status?.home || (ui.live ? null : { lat: OSD_SAMPLE.lat - 0.001, lon: OSD_SAMPLE.lon - 0.0008 }),
      message: ui.live ? fc.status?.osdMessage : null,
      debug: fc.config.osd.debugInput,
    });

    const sampleData = () => {
      const d = structuredClone(OSD_SAMPLE);
      if (ui.preview === 'idle') {
        d.rails = fc.config.power.rails.map((r) => (r.idleMode === 'on' ? 2 : r.idleOnSystemIdle ? 1 : 2));
        d.flags = (d.flags | FLAG.SYSTEM_IDLE) & ~FLAG.RECORDING;
        d.recElapsed = 0;
        d.recRemain = 0;
      } else if (ui.preview === 'off') {
        d.rails = fc.config.power.rails.map(() => 0);
        d.flags &= ~FLAG.RECORDING;
      }
      return d;
    };
    const data = () => (ui.live && fc.telemetry ? fc.telemetry : sampleData());

    // ---------------------------------------------------------------- header
    const systemSel = h('span');
    const renderSystemSel = () => fill(systemSel, mode() === 'analog'
      ? select({ path: 'osd.analogSystem', options: OSD_SYSTEMS.analog.map((s) => [s.id, `${s.label} · ${s.cols}×${s.rows}`]), onChange: renderStage })
      : select({ path: 'osd.digitalSystem', options: OSD_SYSTEMS.digital.map((s) => [s.id, `${s.label} · ${s.cols}×${s.rows}`]), onChange: renderStage }));
    renderSystemSel();

    root.append(pageHeader('OSD', 'Drag to place. Arrow keys nudge, Delete removes.',
      segmented({ path: 'osd.mode', options: [['analog', 'Analog'], ['digital', 'Digital HD']], onChange: () => { ui.selected = null; renderSystemSel(); renderAll(); } }),
      systemSel));
    // Foxeer firmware: layouts, switching, mode, analog system and units save to the FC.
    if (fc.info?.writableKeys?.osd) {
      if (!fc.config.osd.layoutsSaved && fc.config.osd.analogChip !== false) {
        root.append(h('div', { class: 'row', style: { gap: '8px', margin: '0 0 10px' } },
          button('Save layouts to FC', { variant: 'primary', small: true, icon: 'check', onClick: async () => {
            try { await fc.saveSection('osd'); toast('OSD profiles saved: the FC now draws them', 'ok'); } catch (e) { toast(`Save failed: ${e.message}`, 'error'); }
          } }),
          h('span', { class: 'small muted' }, 'Sends these three profiles and the phase switching to the FC.')));
      }
      if (fc.info.writableKeys.osd.includes('canvas') && mode() === 'digital') {
        root.append(h('div', { class: 'row', style: { gap: '8px', margin: '0 0 10px', alignItems: 'center' } },
          h('span', { class: 'small dim' }, 'DJI canvas'),
          number({ path: 'osd.canvas.cols', min: 30, max: 60 }), h('span', { class: 'muted' }, '×'), number({ path: 'osd.canvas.rows', min: 13, max: 22 }),
          toggle({ path: 'osd.canvas.djiHd', label: 'HD (O3 / O4 / WTFOS)' }),
          h('span', { class: 'tiny muted' }, 'O3 / O4: 53 × 20. WTFOS Vista: 60 × 22. Stock Vista: HD off. Applies after a reboot.')));
      }
      // One click: the recommended Pad / Flight / Recovery layouts for this firmware, both modes.
      root.append(h('div', { class: 'row', style: { gap: '8px', margin: '0 0 10px' } },
        button('Use recommended layouts', { small: true, onClick: async () => {
          if (!(await confirmDialog({ title: 'Replace all three layouts?', body: 'Pad, Flight and Recovery get the recommended layouts for this board, for analog and digital. Then Save to FC.', confirm: 'Replace' }))) return;
          const els = elements();
          const ctx = { units: fc.config.osd.units, name: 'ROCKET', rails: fc.config.power.rails, cells: fc.config.power.cells };
          const presetFor = ['pad', 'flight', 'recovery'];
          fc.set('osd.profiles', profiles().map((p, i) => ({
            ...p, preset: presetFor[i] || p.preset,
            layouts: {
              analog: applyPreset(presetFor[i] || 'flight', OSD_SYSTEMS.analog[0], els, OSD_SAMPLE, ctx),
              digital: applyPreset(presetFor[i] || 'flight', OSD_SYSTEMS.digital[0], els, OSD_SAMPLE, ctx),
            },
          })));
          renderAll();
          toast('Recommended layouts applied: click Save to FC', 'info');
        } }),
        h('span', { class: 'small muted' }, 'Pad check · Flight · Recovery, tuned for this board.')));
      root.append(notice(fc.config.osd.analogChip === false
        ? 'Profiles, switching and units save to the FC (Save to FC). No analog OSD chip answered on this board, so only digital (DJI) works.'
        : [fc.config.osd.layoutsSaved ? 'The FC draws these profiles. ' : 'The FC shows its built-in rocket screen until you Save to FC once; after that it draws these profiles. ',
          'Profile 1–3 follow the flight phase (or a fixed profile; a TX switch isn\'t wired on this firmware, so it uses the phase map). "Show on FC" previews a profile on the goggles until the next arm.'].join(''), 'info'));
    }
    // ---------------------------------------------------------------- element list
    const listBody = h('div', { class: 'osd-list' });
    const renderList = () => {
      const on = new Set(layout().map((l) => l.id));
      const groups = {};
      for (const e of elements()) (groups[e.group] ||= []).push(e);
      fill(listBody, ...Object.entries(groups).flatMap(([g, els]) => [
        h('div', { class: 'osd-group-label' }, g),
        ...els.map((e) => {
          const cb = h('input', { type: 'checkbox', checked: on.has(e.id), 'aria-label': `Show ${e.label}` });
          cb.onclick = (ev) => {
            ev.stopPropagation();
            toggleElement(e.id, cb.checked);
          };
          return h('label', { class: ['osd-item', ui.selected === e.id && 'selected'], onclick: (ev) => { if (ev.target !== cb && on.has(e.id)) { ev.preventDefault(); select_(e.id); } } }, cb, h('span', { class: 'osd-item-label' }, e.label));
        }),
      ]));
    };

    function toggleElement(id, show) {
      const l = layout();
      if (show) {
        const g = grid();
        const el = elById()[id];
        const w = elementWidth(el, data(), renderCtx());
        const pos = findFree(l, w, g) || { x: Math.floor((g.cols - w) / 2), y: Math.floor(g.rows / 2) };
        setLayout([...l, { id, ...pos }]);
        ui.selected = id;
      } else {
        setLayout(l.filter((x) => x.id !== id));
        if (ui.selected === id) ui.selected = null;
      }
      renderAll();
    }

    function findFree(l, w, g) {
      const occ = occupancy(l);
      for (let y = 1; y < g.rows - 1; y++) {
        for (let x = 1; x + w < g.cols; x++) {
          let free = true;
          for (let k = 0; k < w && free; k++) if (occ.has(`${x + k},${y}`)) free = false;
          if (free) return { x, y };
        }
      }
      return null;
    }

    function occupancy(l, skip) {
      const occ = new Map();
      const byId = elById();
      for (const it of l) {
        if (it.id === skip || !byId[it.id]) continue;
        const w = elementWidth(byId[it.id], data(), renderCtx());
        for (let k = 0; k < w; k++) {
          const key = `${it.x + k},${it.y}`;
          occ.set(key, [...(occ.get(key) || []), it.id]);
        }
      }
      return occ;
    }

    // ---------------------------------------------------------------- stage
    const stage = h('div', { class: 'osd-stage show-grid', tabindex: 0 });
    const gridOverlay = h('div', { class: 'osd-grid' });
    const safe = h('div', { class: 'osd-safe' });
    const posLabel = h('span', { class: 'mono small muted' });
    let liveToggle;
    const toolbar = h('div', { class: 'osd-toolbar' },
      h('div', { class: 'row' },
        segmented({ value: ui.preview, small: true, options: [['active', 'Active'], ['idle', 'Idle'], ['off', 'Rails off']], onChange: (v) => { ui.preview = v; ui.live = false; liveToggle.querySelector('input').checked = false; renderStage(); } }),
        h('span', { class: 'muted small' }, 'preview state')),
      h('div', { class: 'row' },
        posLabel,
        (() => toggle({ value: ui.grid, label: 'Grid', onChange: (v) => { ui.grid = v; stage.classList.toggle('show-grid', v); } }))(),
        (liveToggle = toggle({ value: ui.live, label: 'Live values', onChange: (v) => { ui.live = v; renderStage(); } })),
        select({ path: 'osd.units', options: [['metric', 'Metric'], ['imperial', 'Imperial']], onChange: renderStage })));
    const stagePanel = panel(null, { cls: 'flush' }, toolbar, h('div', { class: 'osd-stage-wrap' }, stage));

    const elNodes = new Map();
    function renderStage() {
      const g = grid();
      const hd = mode() === 'digital';
      stage.classList.toggle('hd', hd);
      stage.style.aspectRatio = hd ? '16 / 9' : '4 / 3';
      fill(stage, gridOverlay, safe);
      elNodes.clear();
      const W = stage.clientWidth || 640;
      const H = W / (hd ? 16 / 9 : 4 / 3);
      const cw = W / g.cols;
      const ch = H / g.rows;
      stage.style.setProperty('--cw', `${cw}px`);
      gridOverlay.style.backgroundSize = `${cw}px ${ch}px`;
      const m = hd ? 0.04 : 0.06;
      Object.assign(safe.style, { left: `${m * 100}%`, right: `${m * 100}%`, top: `${m * 100}%`, bottom: `${m * 100}%` });
      const fontSize = Math.min(ch * 0.82, cw * 1.45);
      metrics = { cw, ch, glyph: !hd && !!fontStore.sprite };
      const d = data();
      const rc = renderCtx();
      const byId = elById();
      const occ = occupancy(layout());
      for (const it of layout()) {
        const e = byId[it.id];
        if (!e) continue;
        const { raw, text: s } = elementText(e, d, rc);
        const w = elementWidth(e, d, rc);
        const overlap = [...Array(w).keys()].some((k) => (occ.get(`${it.x + k},${it.y}`) || []).length > 1);
        const node = h('div', {
          class: ['osd-el', metrics.glyph && 'osd-el-glyph', ui.selected === it.id && 'selected', overlap && 'overlap', !raw && 'empty-val', !metrics.glyph && stateClass(it.id, d)],
          style: { left: `${it.x * cw}px`, top: `${it.y * ch}px`, height: `${ch}px`, fontSize: `${fontSize}px` },
          title: e.label,
          dataset: { id: it.id },
        }, [...s.padEnd(w)].map((c) => paintChar(h('span', { class: 'osd-ch', style: { width: `${cw}px` } }), c)));
        node.addEventListener('pointerdown', (ev) => startDrag(ev, it.id, cw, ch));
        stage.append(node);
        elNodes.set(it.id, node);
      }
      updatePos();
    }

    // Analog: draw each cell from the font sprite so the preview matches the chip pixel for pixel.
    let metrics = { cw: 1, ch: 1, glyph: false };
    function paintChar(span, c) {
      span.textContent = c;
      if (!metrics.glyph) return span;
      const code = charCode(c);
      const st = span.style;
      st.backgroundImage = `url(${fontStore.sprite})`;
      st.backgroundSize = `${16 * metrics.cw}px ${16 * metrics.ch}px`;
      st.backgroundPosition = `${-(code % 16) * metrics.cw}px ${-(code >> 4) * metrics.ch}px`;
      st.height = `${metrics.ch}px`;
      return span;
    }

    function stateClass(id, d) {
      const m = id.match(/^rail_(\d+)$/);
      if (!m) return id === 'system_state' && d.flags & FLAG.SYSTEM_IDLE ? 'state-idle' : null;
      const s = d.rails[Number(m[1]) - 1];
      return s === 1 ? 'state-idle' : s === 0 ? 'state-off' : null;
    }

    function refreshText() {
      const d = data();
      const rc = renderCtx();
      const byId = elById();
      for (const [id, node] of elNodes) {
        const e = byId[id];
        const { raw, text: str } = elementText(e, d, rc);
        const s = str.padEnd(node.children.length);
        [...node.children].forEach((c, i) => { if (c.textContent !== (s[i] ?? ' ')) paintChar(c, s[i] ?? ' '); });
        node.classList.toggle('empty-val', !raw);
        if (metrics.glyph) continue;
        node.classList.remove('state-idle', 'state-off');
        const sc = stateClass(id, d);
        if (sc) node.classList.add(sc);
      }
    }

    function startDrag(ev, id, cw, ch) {
      ev.preventDefault();
      stage.focus();
      select_(id, false);
      const node = elNodes.get(id);
      const it = layout().find((l) => l.id === id);
      const rect = stage.getBoundingClientRect();
      const offX = ev.clientX - rect.left - it.x * cw;
      const offY = ev.clientY - rect.top - it.y * ch;
      const g = grid();
      const w = node.children.length;
      let nx = it.x;
      let ny = it.y;
      node.setPointerCapture(ev.pointerId);
      node.classList.add('dragging');
      stage.classList.add('dragging');
      const move = (e) => {
        nx = Math.max(0, Math.min(g.cols - w, Math.round((e.clientX - rect.left - offX) / cw)));
        ny = Math.max(0, Math.min(g.rows - 1, Math.round((e.clientY - rect.top - offY) / ch)));
        node.style.left = `${nx * cw}px`;
        node.style.top = `${ny * ch}px`;
        text(posLabel, `x ${nx}  y ${ny}`);
      };
      const up = () => {
        node.removeEventListener('pointermove', move);
        node.removeEventListener('pointerup', up);
        node.classList.remove('dragging');
        stage.classList.remove('dragging');
        if (nx !== it.x || ny !== it.y) moveTo(id, nx, ny);
        else renderStage();
      };
      node.addEventListener('pointermove', move);
      node.addEventListener('pointerup', up);
    }

    function moveTo(id, x, y) {
      setLayout(layout().map((l) => (l.id === id ? { ...l, x, y } : l)));
      renderStage();
      renderSelected();
    }

    function select_(id, rerender = true) {
      ui.selected = id;
      for (const [nid, node] of elNodes) node.classList.toggle('selected', nid === id);
      renderList();
      renderSelected();
      updatePos();
      void rerender;
    }

    function updatePos() {
      const it = layout().find((l) => l.id === ui.selected);
      text(posLabel, it ? `x ${it.x}  y ${it.y}` : '');
    }

    stage.addEventListener('pointerdown', (e) => {
      if (e.target === stage || e.target === gridOverlay || e.target === safe) select_(null);
    });
    stage.addEventListener('keydown', (e) => {
      const it = layout().find((l) => l.id === ui.selected);
      if (!it) return;
      const g = grid();
      const w = elNodes.get(it.id)?.children.length || 1;
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (d) {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 1;
        moveTo(it.id, Math.max(0, Math.min(g.cols - w, it.x + d[0] * step)), Math.max(0, Math.min(g.rows - 1, it.y + d[1] * step)));
        stage.focus();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        toggleElement(it.id, false);
      }
    });

    // ---------------------------------------------------------------- right column
    const presetsEl = h('div', { class: 'osd-presets' });
    const renderPresets = () => fill(presetsEl, ...Object.entries(OSD_PRESETS).map(([id, p]) =>
      h('button', { type: 'button', class: ['osd-preset', profiles()[ui.profile]?.preset === id && 'active'], onclick: async () => {
        if (layout().length && !(await confirmDialog({ title: `Apply "${p.label}" preset?`, body: `Replaces the ${mode()} layout of the "${profiles()[ui.profile].name}" profile.`, confirm: 'Apply preset' }))) return;
        setLayout(applyPreset(id, grid(), elements(), sampleData(), renderCtx()));
        fc.set(`osd.profiles.${ui.profile}.preset`, id);
        ui.selected = null;
        renderAll();
        toast(`${p.label} preset applied`, 'ok');
      } }, h('b', p.label), h('span', p.desc))));

    const selectedEl = h('div');
    function renderSelected() {
      const it = layout().find((l) => l.id === ui.selected);
      if (!it) return fill(selectedEl, h('p', { class: 'small muted' }, 'Click an element on the preview to select it.'));
      const e = elById()[it.id];
      const idx = layout().findIndex((l) => l.id === it.id);
      const g = grid();
      fill(selectedEl, 
        h('div', { style: { fontWeight: 600, marginBottom: '10px' } }, e.label),
        it.id === 'debug_input' && h('div', { class: 'fields', style: { gridTemplateColumns: '60px 1fr', marginBottom: '10px' } },
          field('Input', select({ path: 'osd.debugInput.input', options: fc.config.io.inputs.map((x) => [x.id, `${x.name}${x.enabled ? '' : ' (off)'}`]), onChange: renderStage })),
          field('Label', textInput({ path: 'osd.debugInput.label', max: 7, upper: true, onChange: renderStage })),
          field('Shows', segmented({ path: 'osd.debugInput.style', small: true, options: [['text', 'HIGH/LOW'], ['dot', '● ○'], ['bit', '1 / 0']], onChange: renderStage }))),
        it.id === 'debug_input' && h('p', { class: 'tiny muted', style: { marginBottom: '10px' } }, 'Redrawn every video frame from an edge interrupt, independent of the normal OSD refresh. Short blips are stretched so they stay visible.'),
        h('div', { class: 'fields', style: { gridTemplateColumns: '60px 1fr' } },
          field('Column', number({ path: `${lpath()}.${idx}.x`, min: 0, max: g.cols - 1, onChange: renderStage })),
          field('Row', number({ path: `${lpath()}.${idx}.y`, min: 0, max: g.rows - 1, onChange: renderStage }))),
        h('div', { class: 'row', style: { marginTop: '12px' } },
          button('Centre', { small: true, onClick: () => {
            const w = elNodes.get(it.id)?.children.length || 1;
            moveTo(it.id, Math.floor((g.cols - w) / 2), it.y);
          } }),
          button('Remove', { small: true, variant: 'ghost', icon: 'trash', onClick: () => toggleElement(it.id, false) })));
    }

    const settings = panel('Settings', {},
      h('div', { class: 'fields', style: { gridTemplateColumns: '1fr auto' } },
        field('OSD enabled', toggle({ path: 'osd.enabled' })),
        field('Elements shown', h('span', { class: 'mono osd-count' }, '0'))),
      h('div', { class: 'row', style: { marginTop: '12px' } },
        button('Clear layout', { small: true, variant: 'ghost', onClick: async () => {
          if (!(await confirmDialog({ title: 'Remove every element?', body: `Clears the ${mode()} layout of "${profiles()[ui.profile].name}".`, confirm: 'Clear', danger: true }))) return;
          setLayout([]);
          ui.selected = null;
          renderAll();
        } }),
        button(`Copy layout to ${mode() === 'analog' ? 'digital' : 'analog'}`, { small: true, variant: 'ghost', onClick: () => {
          const other = mode() === 'analog' ? 'digital' : 'analog';
          const og = osdGrid({ ...fc.config.osd, mode: other });
          const sx = og.cols / grid().cols;
          const sy = og.rows / grid().rows;
          fc.set(lpath(other), layout().map((l) => ({ ...l, x: Math.min(og.cols - 1, Math.round(l.x * sx)), y: Math.min(og.rows - 1, Math.round(l.y * sy)) })));
          toast(`Layout copied to ${other}. Check it there for overlaps.`, 'ok');
        } })));
    const countEl = settings.querySelector('.osd-count');

    // ---------------------------------------------------------------- profiles
    const profileBar = h('div', { class: 'profile-bar', role: 'tablist' });
    const renderProfileBar = () => {
      const active = fc.status?.osdProfile;
      fill(profileBar, profiles().map((p, i) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': i === ui.profile, class: ['profile-tab', i === ui.profile && 'active'],
        onclick: () => { ui.profile = i; ui.selected = null; renderAll(); },
      }, h('span', { class: 'profile-num' }, i + 1), p.name, i === active && h('span', { class: 'live-tag', title: 'Shown on the FC now' }, 'LIVE'))));
    };

    const sw = 'osd.switching';
    const switchBody = h('div');
    const renderSwitching = () => {
      const src = fc.get(`${sw}.source`);
      const opts = profiles().map((p, i) => [i, `${i + 1} · ${p.name}`]);
      fill(switchBody,
        h('div', { style: { marginBottom: '12px' } }, segmented({ path: `${sw}.source`, small: true, options: [['phase', 'Flight phase'], ['switch', 'TX switch'], ['fixed', 'Fixed']], onChange: renderSwitching })),
        src === 'phase' && h('div', { class: 'phase-map' }, PHASES.map((ph) => h('label', { class: 'phase-map-row' },
          h('span', { class: 'small dim' }, PHASE_LABEL[ph]),
          select({ path: `${sw}.phase.${ph}`, options: opts })))),
        src === 'switch' && h('div', { class: 'fields', style: { gridTemplateColumns: '90px 1fr' } },
          field('Channel', select({ path: `${sw}.channel`, options: Array.from({ length: 12 }, (_, k) => [k + 5, `AUX ${k + 1} (ch ${k + 5})`]) })),
          field('Positions', h('span', { class: 'small dim' }, 'Low → 1, mid → 2, high → 3'))),
        src === 'fixed' && select({ path: `${sw}.fixed`, options: opts }),
        h('p', { class: 'small muted', style: { marginTop: '12px' } }, 'A trigger action can also switch profile, for example to show a big recovery layout when the timeout ends. It holds until the next arm.'));
    };
    renderSwitching();

    const benchBtn = button('Show on FC', { small: true, variant: 'ghost', onClick: async () => {
      if (fc.status?.osdOverride && fc.status.osdProfile === ui.profile) {
        await fc.command('osd_profile', { profile: null });
        toast('OSD profile back to automatic', 'info');
      } else {
        await fc.command('osd_profile', { profile: ui.profile });
        toast(`Goggles now show "${profiles()[ui.profile].name}" until you release it or arm`, 'info');
      }
      fc.refreshStatus();
    } });
    const renameInput = h('input', { class: 'input grow', maxlength: 12 });
    renameInput.onchange = () => {
      fc.set(`osd.profiles.${ui.profile}.name`, renameInput.value.trim() || `Profile ${ui.profile + 1}`);
      renderProfileBar();
      renderSwitching();
    };
    const profilePanel = panel('Profile', { actions: benchBtn },
      h('div', { class: 'row' }, h('span', { class: 'small dim', style: { width: '46px' } }, 'Name'), renameInput));

    const layoutView = h('div');
    const fontView = h('div', { hidden: true });
    let fontMounted = false;
    root.append(tabsBar([['layout', 'Layout'], ['font', 'Analog font']], 'layout', (v) => {
      layoutView.hidden = v !== 'layout';
      fontView.hidden = v !== 'font';
      if (v === 'font' && !fontMounted) {
        fontMounted = true;
        mountFontView(fontView, ctx);
      }
      if (v === 'layout') requestAnimationFrame(renderStage);
    }), layoutView, fontView);
    ctx.onDestroy(fontStore.on('change', () => mode() === 'analog' && renderStage()));

    layoutView.append(h('div', { class: 'osd-layout' },
      panel('Elements', { cls: 'flush' }, listBody),
      h('div', { class: 'stack' }, profileBar, stagePanel),
      h('div', { class: 'stack' }, profilePanel, panel('Profile switching', {}, switchBody), panel('Presets', { sub: 'Apply to this profile' }, presetsEl), panel('Selected element', {}, selectedEl), settings)));
    ctx.on('status', (st) => {
      if (ui.live && st.osdProfile != null && st.osdProfile !== ui.profile) {
        ui.profile = st.osdProfile;
        renderAll();
      } else renderProfileBar();
      text(benchBtn.querySelector('span:last-child'), st.osdOverride && st.osdProfile === ui.profile ? 'Release' : 'Show on FC');
    });

    function renderAll() {
      renderProfileBar();
      renameInput.value = profiles()[ui.profile]?.name || '';
      renderList();
      renderStage();
      renderPresets();
      renderSelected();
      text(countEl, `${layout().length}`);
    }
    requestAnimationFrame(renderAll);
    const ro = new ResizeObserver(() => renderStage());
    ro.observe(stage);
    ctx.onDestroy(() => ro.disconnect());

    onTelemetry(ctx, 5, () => {
      if (ui.live) refreshText();
    });
    // DEBUGLEDINPUT follows every telemetry frame, not the 5 Hz preview rate.
    let lastIo = -1;
    ctx.on('telemetry', (t) => {
      if (!ui.live || t.ioIn === lastIo || !elNodes.has('debug_input')) return;
      lastIo = t.ioIn;
      refreshText();
    });
  },
};
