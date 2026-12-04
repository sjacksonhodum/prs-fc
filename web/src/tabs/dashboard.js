// Ground station: a widget grid you can rearrange, fed by the ground hub
// (USB, the LoRa ground radio or a MAVLink radio). Works without an FC connected.
import { h, text, fill } from '../ui/dom.js';
import { button, select } from '../ui/components.js';
import { pageHeader } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { icon } from '../ui/icons.js';
import { gs } from '../core/gshub.js';
import { COLS, resolve, compact, clampItem, findSpot } from '../shared/gridlayout.js';
import { WIDGETS } from './gs-widgets.js';

const KEY = 'prs.gs.layout.v2';   // v2: everyone starts again from the Flight layout
const ROW = 64;
const GAP = 12;

const L = (type, x, y, w, h) => ({ i: `${type}-${x}-${y}`, type, x, y, w, h });
export const PRESETS = {
  flight: { label: 'Flight', items: [L('hero', 0, 0, 12, 2), L('phase', 0, 2, 12, 1),
    L('alt_chart', 0, 3, 7, 4), L('vs_chart', 0, 7, 7, 3), L('map', 0, 10, 7, 5), L('sim', 0, 15, 7, 3), L('attitude', 0, 18, 7, 4),
    L('link', 7, 3, 5, 4), L('control', 7, 7, 5, 11), L('commands', 7, 18, 5, 4), L('recovery', 7, 22, 5, 3), L('gps', 7, 25, 5, 3), L('power', 7, 28, 5, 3), L('events', 0, 22, 7, 3)] },
  video: { label: 'Video', items: [L('video', 0, 0, 8, 7), L('hero', 8, 0, 4, 4), L('link', 8, 4, 4, 3), L('phase', 0, 7, 12, 1), L('alt_chart', 0, 8, 6, 3), L('control', 6, 8, 6, 11), L('commands', 6, 19, 6, 4), L('map', 0, 11, 6, 4)] },
  recovery: { label: 'Recovery', items: [L('map', 0, 0, 8, 7), L('gps', 8, 0, 4, 3), L('link', 8, 3, 4, 4), L('control', 0, 7, 6, 11), L('commands', 0, 18, 6, 4), L('recovery', 6, 7, 6, 3), L('power', 6, 10, 6, 3)] },
  range: { label: 'Range test', items: [L('range', 0, 0, 7, 5), L('link', 7, 0, 5, 4), L('map', 0, 5, 7, 5), L('gps', 7, 4, 5, 3), L('hero', 0, 10, 12, 2)] },
  bench: { label: 'Bench', items: [L('sim', 0, 0, 5, 4), L('attitude', 5, 0, 7, 4), L('hero', 0, 4, 12, 2), L('alt_chart', 0, 6, 6, 3), L('acc_chart', 6, 6, 6, 3), L('events', 0, 9, 6, 3), L('control', 6, 9, 6, 11), L('commands', 6, 20, 6, 4)] },
};

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s?.items?.length) {
      const items = s.items.filter((it) => WIDGETS[it.type]);
      // Saved before the Rocket control widget existed: add it once, below the rest.
      if (!s.hasControl && !items.some((it) => it.type === 'control')) {
        const y = Math.max(0, ...items.map((it) => it.y + it.h));
        items.push(L('control', 0, y, 5, 11));
      }
      localStorage.setItem(KEY, JSON.stringify({ items, hasControl: true }));
      return items;
    }
  } catch {}
  return structuredClone(PRESETS.flight.items);
}
const persist = (items) => { try { localStorage.setItem(KEY, JSON.stringify({ items, hasControl: true })); } catch {} };

export default {
  id: 'dashboard',
  title: 'Ground station',
  icon: 'dashboard',
  offline: true,
  mount(root, ctx) {
    const { fc } = ctx;
    let items = compact(load());
    let editing = false;

    // ---- header ---------------------------------------------------------------
    const srcChips = h('div', { class: 'gs-srcs' });
    const paintSrc = () => fill(srcChips, [['usb', 'USB'], ['lora', 'LoRa'], ['mavlink', 'MAVLink']].map(([k, l]) => {
      const up = gs.linkUp(k);
      const age = k === 'usb' ? 0 : gs.links[k].lastAt ? performance.now() - gs.links[k].lastAt : Infinity;
      return h('span', { class: ['gs-chip', up && (age < 3000 ? 'ok' : 'warn')], title: up ? `${l} connected` : `${l} not connected` }, h('span', { class: 'dot' }), l);
    }));
    paintSrc();
    const editBtn = button('Edit layout', { icon: 'grip', onClick: () => setEditing(!editing) });
    const editBar = h('div', { class: 'gs-editbar', hidden: true },
      h('span', { class: 'small dim' }, 'Drag a header to move, the corner to resize.'),
      h('span', { class: 'grow' }),
      select({ value: '', options: [['', 'Add widget…'], ...Object.entries(WIDGETS).map(([k, w]) => [k, w.title])], onChange: (v) => { if (v) add(v); } }),
      select({ value: '', options: [['', 'Preset…'], ...Object.entries(PRESETS).map(([k, p]) => [k, p.label])], onChange: (v) => { if (!v) return; items = structuredClone(PRESETS[v].items); commit(); build(); toast(`${PRESETS[v].label} layout`, 'ok'); } }),
      button('Done', { variant: 'primary', small: true, onClick: () => setEditing(false) }));
    const fsBtn = button('', { icon: 'expand', title: 'Full screen', onClick: () => document.querySelector('.app').classList.toggle('dash-fullscreen') });
    ctx.onDestroy(() => document.querySelector('.app').classList.remove('dash-fullscreen'));
    root.append(pageHeader('Ground station', null, srcChips, button('Clear track', { variant: 'ghost', onClick: () => { gs.clearFlight(); emitLocal('cleared'); } }), editBtn, fsBtn), editBar);

    // ---- grid -------------------------------------------------------------------
    const grid = h('div', { class: 'gs-grid' });
    root.append(grid);
    const nodes = new Map();
    const localSubs = {};
    const emitLocal = (ev) => (localSubs[ev] || []).forEach((f) => f());

    function metrics() {
      const W = grid.clientWidth || 1000;
      return { colW: (W - GAP * (COLS - 1)) / COLS, narrow: W < 700 };
    }

    function place() {
      const { colW, narrow } = metrics();
      let maxY = 0;
      let stackY = 0;
      for (const it of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
        const n = nodes.get(it.i);
        if (!n) continue;
        const hpx = it.h * ROW + (it.h - 1) * GAP;
        if (narrow) {
          Object.assign(n.el.style, { left: '0px', top: `${stackY}px`, width: '100%', height: `${hpx}px` });
          stackY += hpx + GAP;
        } else {
          Object.assign(n.el.style, { left: `${it.x * (colW + GAP)}px`, top: `${it.y * (ROW + GAP)}px`, width: `${it.w * colW + (it.w - 1) * GAP}px`, height: `${hpx}px` });
        }
        maxY = Math.max(maxY, it.y + it.h);
      }
      grid.style.height = `${narrow ? stackY : maxY * (ROW + GAP)}px`;
      nodes.forEach((n) => n.resize?.());
    }

    function makeApi(n) {
      const subs = [];
      const api = {
        ctx, fc, gs,
        onState: (fn) => { n.stateFns.push(fn); fn(gs); },
        onSample: (fn) => subs.push(gs.on('update', fn)),
        on: (ev, fn) => { if (ev === 'cleared') (localSubs.cleared ||= []).push(fn); else subs.push(gs.on(ev, fn)); },
        onResize: (fn) => (n.resize = fn),
        onDestroy: (fn) => subs.push(fn),
      };
      n.cleanup = () => subs.forEach((f) => f());
      return api;
    }

    function widgetNode(it) {
      const def = WIDGETS[it.type];
      const body = h('div', { class: ['gsw-b', def.flush && 'flush'] });
      const rm = h('button', { type: 'button', class: 'gsw-x', title: 'Remove widget', 'aria-label': `Remove ${def.title}`, onclick: () => { items = items.filter((x) => x.i !== it.i); commit(); build(); } }, icon('x', 13));
      const head = h('div', { class: 'gsw-h' }, h('span', { class: 'gsw-grip' }, icon('grip', 13)), h('span', { class: 'gsw-t' }, def.title), rm);
      const rz = h('div', { class: 'gsw-rz', title: 'Resize' });
      const el = h('section', { class: ['gsw', def.bare && 'bare'], dataset: { i: it.i } }, head, body, rz);
      const n = { el, body, stateFns: [] };
      head.addEventListener('pointerdown', (e) => editing && !e.target.closest('button') && drag(e, it.i, 'move'));
      rz.addEventListener('pointerdown', (e) => editing && drag(e, it.i, 'resize'));
      grid.append(el);
      nodes.set(it.i, n);
      requestAnimationFrame(() => {
        if (def.usbOnly && !fc.connected) return body.append(h('p', { class: 'small muted', style: { padding: '10px 2px' } }, 'Needs the USB link.'));
        try { def.render(body, makeApi(n)); } catch (e) { console.error(e); body.append(h('p', { class: 'small muted' }, `Widget error: ${e.message}`)); }
      });
      return n;
    }

    function build() {
      nodes.forEach((n) => { n.cleanup?.(); n.el.remove(); });
      nodes.clear();
      localSubs.cleared = [];
      items.forEach(widgetNode);
      requestAnimationFrame(place);
    }

    function commit() {
      items = compact(items.map((it) => clampItem(it, WIDGETS[it.type]?.min)));
      persist(items);
    }

    function add(type) {
      const def = WIDGETS[type];
      const it = { i: `${type}-${Date.now().toString(36)}`, type, ...findSpot(items, def.w, def.h), w: def.w, h: def.h };
      items = [...items, it];
      commit();
      widgetNode(it);
      requestAnimationFrame(() => { place(); nodes.get(it.i)?.el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
    }

    function setEditing(v) {
      editing = v;
      grid.classList.toggle('editing', v);
      editBar.hidden = !v;
      text(editBtn.querySelector('span:last-child'), v ? 'Editing…' : 'Edit layout');
      if (metrics().narrow && v) toast('Layout editing works on wider screens', 'info');
    }

    function drag(e, id, mode) {
      if (metrics().narrow) return;
      e.preventDefault();
      const n = nodes.get(id);
      const it = items.find((x) => x.i === id);
      const def = WIDGETS[it.type];
      const { colW } = metrics();
      const start = { x: e.clientX, y: e.clientY, it: { ...it } };
      const ghost = h('div', { class: 'gs-ghost' });
      grid.append(ghost);
      n.el.classList.add('dragging');
      n.el.setPointerCapture(e.pointerId);
      let next = items;
      const px = (c) => ({ left: `${c.x * (colW + GAP)}px`, top: `${c.y * (ROW + GAP)}px`, width: `${c.w * colW + (c.w - 1) * GAP}px`, height: `${c.h * ROW + (c.h - 1) * GAP}px` });
      const move = (ev) => {
        const dx = ev.clientX - start.x;
        const dy = ev.clientY - start.y;
        let cand;
        if (mode === 'move') {
          cand = clampItem({ ...start.it, x: start.it.x + dx / (colW + GAP), y: start.it.y + dy / (ROW + GAP) }, def.min);
          n.el.style.transform = `translate(${dx}px, ${dy}px)`;
        } else {
          cand = clampItem({ ...start.it, w: start.it.w + dx / (colW + GAP), h: start.it.h + dy / (ROW + GAP) }, def.min);
          const p = px(cand);
          n.el.style.width = p.width;
          n.el.style.height = p.height;
          n.resize?.();
        }
        next = resolve(items.map((x) => (x.i === id ? cand : x)), id);
        Object.assign(ghost.style, px(cand));
        for (const o of next) {
          if (o.i === id) continue;
          const on = nodes.get(o.i);
          if (on) Object.assign(on.el.style, { left: px(o).left, top: px(o).top });
        }
      };
      const up = () => {
        n.el.removeEventListener('pointermove', move);
        n.el.removeEventListener('pointerup', up);
        n.el.classList.remove('dragging');
        n.el.style.transform = '';
        ghost.remove();
        items = next;
        commit();
        place();
      };
      n.el.addEventListener('pointermove', move);
      n.el.addEventListener('pointerup', up);
    }

    build();
    const ro = new ResizeObserver(() => place());
    ro.observe(grid);
    ctx.onDestroy(() => { ro.disconnect(); nodes.forEach((n) => n.cleanup?.()); });

    // state fan-out at ~10 Hz
    let pending = false;
    const flush = () => {
      pending = false;
      nodes.forEach((n) => n.stateFns.forEach((fn) => { try { fn(gs); } catch (e) { console.error(e); } }));
    };
    const offU = gs.on('update', () => { if (!pending) { pending = true; setTimeout(flush, 100); } });
    const offT = gs.on('tick', () => { paintSrc(); flush(); });
    const offL = gs.on('links', paintSrc);
    ctx.onDestroy(() => { offU(); offT(); offL(); });
  },
};
