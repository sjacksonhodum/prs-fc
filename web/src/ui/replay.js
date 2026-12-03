// Flight replay for the log viewer: plays a log back through the 3D attitude
// view, live readouts and the event feed, moves the map marker and the chart
// cursors along with it.
import { h, text, fill } from './dom.js';
import { panel, button, segmented } from './components.js';
import { createAttitudeView } from './attitude3d.js';
import { PHASES, PHASE_LABEL } from '../shared/constants.js';

const SPEEDS = [[0.25, '¼×'], [1, '1×'], [2, '2×'], [5, '5×'], [10, '10×']];

// Index of the last sample at or before t (times ascending).
export function indexAt(ts, t) {
  let lo = 0, hi = ts.length - 1;
  if (t <= ts[0]) return 0;
  if (t >= ts[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) lo = mid; else hi = mid;
  }
  return lo;
}

// tMs: sample times in ms from the first sample (the log viewer's time axis).
export function createReplay(log, tMs, { charts, map }) {
  const col = log.columns;
  const t0 = log.time[0] || 0;
  const has = (f) => f in col;
  const dur = tMs.at(-1) || 0;
  let t = 0, playing = false, speed = 1, raf = 0, last = 0;

  const view = h('div', { style: { height: '260px' } });
  const ro = {
    time: h('b', { class: 'mono' }), phase: h('b'), alt: h('b', { class: 'mono' }), vs: h('b', { class: 'mono' }),
    acc: h('b', { class: 'mono' }), batt: h('b', { class: 'mono' }), gps: h('b', { class: 'mono' }),
  };
  const evNow = h('div', { class: 'small', style: { minHeight: '20px' } });
  const slider = h('input', { type: 'range', min: 0, max: dur, step: 10, value: 0, style: { flex: 1 } });
  const playBtn = button('Play', { small: true, variant: 'primary', icon: 'play', onClick: () => (playing ? pause() : play()) });
  const kv = (k, v) => h('div', { class: 'replay-kv' }, h('span', { class: 'tiny muted' }, k), v);

  const jumps = log.phases.map((p) => button(PHASE_LABEL[PHASES[p.phase]] || PHASES[p.phase], { small: true, variant: 'ghost', onClick: () => seek(p.t - t0 - 500) }));
  const el = panel('Replay', { sub: 'Play the flight back' },
    h('div', { class: 'replay' },
      has('q_w') ? view : h('div', { class: 'empty small muted' }, 'No attitude in this log'),
      h('div', { class: 'stack', style: { gap: '8px' } },
        h('div', { class: 'replay-readouts' }, kv('T', ro.time), kv('Phase', ro.phase), kv('Altitude', ro.alt), kv('Vertical speed', ro.vs), kv('Acceleration', ro.acc), kv('Battery', ro.batt), kv('GPS', ro.gps)),
        evNow)),
    h('div', { class: 'row', style: { gap: '8px', marginTop: '10px' } }, playBtn, slider,
      segmented({ value: speed, small: true, options: SPEEDS, onChange: (v) => { speed = v; } })),
    jumps.length > 0 && h('div', { class: 'row', style: { gap: '4px', marginTop: '6px' } }, h('span', { class: 'tiny muted' }, 'Jump to'), ...jumps));

  let att = null;
  if (has('q_w')) requestAnimationFrame(() => { att = createAttitudeView(view, { height: 260 }); show(); });
  slider.addEventListener('input', () => { seek(Number(slider.value)); });

  function show() {
    const i = indexAt(tMs, t);
    text(ro.time, `${(t / 1000).toFixed(2)} s`);
    if (has('phase')) text(ro.phase, PHASE_LABEL[PHASES[col.phase[i]]] || '—');
    if (has('alt')) text(ro.alt, `${col.alt[i].toFixed(1)} m`);
    if (has('vspeed')) text(ro.vs, `${col.vspeed[i].toFixed(1)} m/s`);
    if (has('acc_x')) text(ro.acc, `${Math.hypot(col.acc_x[i], col.acc_y[i], col.acc_z[i]).toFixed(2)} g`);
    if (has('vbat')) text(ro.batt, `${col.vbat[i].toFixed(2)} V`);
    if (has('sats')) text(ro.gps, `${col.sats[i]} sats`);
    if (att && has('q_w')) att.setQuaternion([col.q_w[i], col.q_x[i], col.q_y[i], col.q_z[i]]);
    const lat = col.lat?.[i], lon = col.lon?.[i];
    const m = map();
    if (m && (lat || lon)) m.setCraft(lat, lon);
    const tAbs = t0 + t;
    const ev = [...log.events].reverse().find((e) => e.t <= tAbs);
    fill(evNow, ev ? [h('span', { class: 'tiny muted mono' }, `T+${((ev.t - t0) / 1000).toFixed(1)} s `), ev.text] : '');
    for (const c of charts()) c.setCursor(t);
    slider.value = t;
  }

  function seek(x) {
    t = Math.max(0, Math.min(dur, x));
    show();
  }

  function frame(now) {
    if (!playing) return;
    t += (now - last) * speed;
    last = now;
    if (t >= dur) { t = dur; pause(); }
    show();
    raf = requestAnimationFrame(frame);
  }

  function play() {
    if (t >= dur) t = 0;
    playing = true;
    last = performance.now();
    fill(playBtn.querySelector('span:last-child'), 'Pause');
    raf = requestAnimationFrame(frame);
  }

  function pause() {
    playing = false;
    cancelAnimationFrame(raf);
    fill(playBtn.querySelector('span:last-child'), 'Play');
  }

  show();
  return {
    el,
    destroy() {
      pause();
      att?.dispose();
      for (const c of charts()) c.setCursor(null);
    },
  };
}
