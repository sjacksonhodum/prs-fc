import { h } from './dom.js';
import { icon } from './icons.js';
import { PHASES } from '../shared/constants.js';

export function pageHeader(title, desc, ...actions) {
  return h('div', { class: 'page-h' },
    h('div', {}, h('h1', title), desc && h('p', desc)),
    actions.length > 0 && h('div', { class: 'page-actions' }, actions));
}

export function notice(textContent, kind = 'warn') {
  return h('div', { class: ['notice', kind !== 'warn' && `notice-${kind}`] }, icon(kind === 'info' ? 'rocket' : 'warn'), h('span', textContent));
}

export function sensorState(t, bit) {
  const m = 1 << bit;
  if (!(t.sensEnabled & m)) return 'off';
  if (!(t.sensPresent & m)) return 'err';
  if (!(t.sensOk & m)) return 'warn';
  return 'ok';
}

export const SENSOR_STATE_LABEL = { off: 'Not configured', err: 'Not detected', warn: 'Degraded', ok: 'Working' };
// What "degraded" means for each sensor, in plain words.
const WARN_TEXT = { GPS: 'No fix', RX: 'Link lost', PYRO: 'Open circuit', VTX: 'Pit mode', LOG: 'Full', CAM: 'Unpowered' };
export function sensorStateText(key, state) {
  return state === 'warn' ? WARN_TEXT[key] || SENSOR_STATE_LABEL.warn : SENSOR_STATE_LABEL[state];
}

// Event log panel body that follows fc events.
export function eventLog(ctx, { max = 200, filter } = {}) {
  const list = h('div', { class: 'events' });
  const row = (ev) => h('div', { class: ['ev', `ev-${ev.level}`] }, h('span', { class: 'ev-t' }, `${(ev.t / 1000).toFixed(1)}s`), h('span', ev.msg));
  const initial = ctx.fc.events.filter((e) => !filter || filter(e)).slice(-max);
  list.append(...initial.map(row));
  if (!initial.length) list.append(h('div', { class: 'ev ev-info' }, h('span'), h('span', { class: 'muted' }, 'No events yet')));
  ctx.on('event', (ev) => {
    if (filter && !filter(ev)) return;
    if (list.firstChild?.querySelector?.('.muted')) list.firstChild.remove();
    const stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 8;
    list.append(row(ev));
    while (list.children.length > max) list.firstChild.remove();
    if (stick) list.scrollTop = list.scrollHeight;
  });
  requestAnimationFrame(() => (list.scrollTop = list.scrollHeight));
  return list;
}

// Live telemetry subscription throttled to `hz`.
export function onTelemetry(ctx, hz, fn) {
  let last = 0;
  const minDt = 1000 / hz;
  ctx.on('telemetry', (t) => {
    const now = performance.now();
    if (now - last < minDt) return;
    last = now;
    fn(t);
  });
  if (ctx.fc.telemetry) fn(ctx.fc.telemetry);
}

export const phaseName = (i) => PHASES[i] || '—';

export function railStateEl(state) {
  const s = ['off', 'idle', 'on'][state] || 'off';
  return h('span', { class: ['rail-state', s] }, h('span', { class: ['dot', s === 'on' ? 'dot-ok' : s === 'idle' ? 'dot-idle' : 'dot-off'] }), s);
}
