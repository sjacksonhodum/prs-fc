// Form controls. Pass `path` to bind to fc config (auto dirty tracking), or
// `value` + `onChange` for local state.
import { h, fill } from './dom.js';
import { icon } from './icons.js';
import { fc } from '../core/fc.js';

// On real firmware, fields it can't change are shown but locked.
export function lockedPath(path) {
  if (!path || !fc.connected || fc.sim || !fc.readOnly) return false;
  const [section, key] = path.split('.');
  if (!fc.canWrite(section)) return true;
  const keys = fc.info?.writableKeys?.[section];
  return !!keys && !keys.includes(key);
}
const LOCKED_TITLE = 'Not adjustable in this firmware';

function bindValue(opts) {
  if (lockedPath(opts.path)) opts.disabled = true;
  const get = () => (opts.path ? fc.get(opts.path) : opts.value);
  const set = (v) => {
    if (opts.path) fc.set(opts.path, v);
    else opts.value = v; // local state: remember it so controls re-render correctly
    opts.onChange?.(v);
  };
  return { get, set };
}

export function panel(title, { actions, cls, sub, id } = {}, ...body) {
  return h('section', { class: ['panel', cls], id },
    title != null && h('header', { class: 'panel-h' },
      h('div', { class: 'panel-title' }, h('h2', title), sub && h('span', { class: 'panel-sub' }, sub)),
      actions && h('div', { class: 'panel-actions' }, actions)),
    h('div', { class: 'panel-b' }, body));
}

export function field(label, control, { help, unitHint, wide, inline } = {}) {
  return h('label', { class: ['field', wide && 'field-wide', inline && 'field-inline'] },
    h('span', { class: 'field-label' },
      h('span', { class: 'field-label-text' }, label,
        help && h('span', { class: 'help', tabindex: 0, role: 'note', 'aria-label': help, 'data-tip': help, onclick: (e) => e.preventDefault() }, '?')),
      unitHint && h('span', { class: 'field-hint' }, unitHint)),
    h('span', { class: 'field-control' }, control));
}

export function number(opts) {
  const { get, set } = bindValue(opts);
  const input = h('input', {
    type: 'number', class: 'input input-num', step: opts.step ?? 1, min: opts.min, max: opts.max,
    value: opts.scale ? get() / opts.scale : get(), disabled: opts.disabled, title: lockedPath(opts.path) ? LOCKED_TITLE : undefined,
  });
  input.addEventListener('change', () => {
    let v = Number(input.value);
    if (!Number.isFinite(v)) return (input.value = get());
    if (opts.min != null) v = Math.max(opts.min, v);
    if (opts.max != null) v = Math.min(opts.max, v);
    input.value = v;
    set(opts.scale ? v * opts.scale : v);
  });
  return opts.unit ? h('span', { class: 'input-group' }, input, h('span', { class: 'input-unit' }, opts.unit)) : input;
}

export function textInput(opts) {
  const { get, set } = bindValue(opts);
  const input = h('input', { type: 'text', class: 'input', value: get() ?? '', maxlength: opts.max, placeholder: opts.placeholder, spellcheck: false, disabled: opts.disabled, title: lockedPath(opts.path) ? LOCKED_TITLE : undefined });
  input.addEventListener('change', () => set(opts.upper ? input.value.toUpperCase() : input.value));
  if (opts.mono) input.classList.add('mono');
  return input;
}

export function select(opts) {
  const { get, set } = bindValue(opts);
  const cur = get();
  const options = opts.options.map((o) => (Array.isArray(o) ? o : typeof o === 'object' ? [o.id, o.label] : [o, o]));
  const el = h('select', { class: 'input select', disabled: opts.disabled, title: lockedPath(opts.path) ? LOCKED_TITLE : undefined },
    options.map(([v, l]) => h('option', { value: String(v), selected: String(v) === String(cur) }, l)));
  el.addEventListener('change', () => {
    const raw = options.find(([v]) => String(v) === el.value)[0];
    set(raw);
  });
  return el;
}

export function toggle(opts) {
  const { get, set } = bindValue(opts);
  const input = h('input', { type: 'checkbox', checked: !!get(), disabled: opts.disabled });
  input.addEventListener('change', () => set(input.checked));
  return h('span', { class: 'switch', title: lockedPath(opts.path) ? LOCKED_TITLE : undefined }, input, h('span', { class: 'switch-track' }), opts.label && h('span', { class: 'switch-label' }, opts.label));
}

export function segmented(opts) {
  const { get, set } = bindValue(opts);
  const wrap = h('div', { class: ['seg', opts.small && 'seg-sm', opts.disabled && 'seg-disabled'], role: 'radiogroup', title: lockedPath(opts.path) ? LOCKED_TITLE : undefined });
  const render = () => {
    fill(wrap, ...opts.options.map((o) => {
      const [v, l] = Array.isArray(o) ? o : [o, o];
      const active = String(get()) === String(v);
      return h('button', { type: 'button', class: ['seg-btn', active && 'active'], role: 'radio', 'aria-checked': active, disabled: opts.disabled, onclick: () => { set(v); render(); } }, l);
    }));
  };
  render();
  return wrap;
}

export function button(label, { variant, icon: ic, onClick, disabled, title, small } = {}) {
  const b = h('button', { type: 'button', class: ['btn', variant && `btn-${variant}`, small && 'btn-sm', !label && 'btn-icon'], disabled, title, 'aria-label': title || undefined },
    ic && icon(ic, small ? 14 : 16), label && h('span', label));
  if (onClick) {
    b.addEventListener('click', async (e) => {
      if (b.classList.contains('busy')) return;
      const r = onClick(e);
      if (r?.then) {
        b.classList.add('busy');
        try { await r; } finally { b.classList.remove('busy'); }
      }
    });
  }
  return b;
}

export function metric(label, { unit, big, id, sub } = {}) {
  const v = h('span', { class: 'metric-v' }, '—');
  const el = h('div', { class: ['metric', big && 'metric-big'], id },
    h('span', { class: 'metric-k' }, label),
    h('span', { class: 'metric-row' }, v, unit && h('span', { class: 'metric-u' }, unit)),
    sub && h('span', { class: 'metric-sub' }, sub));
  el.set = (s) => {
    s = String(s);
    if (v.textContent !== s) v.textContent = s;
  };
  return el;
}

export function pill(textContent, kind = 'neutral') {
  return h('span', { class: ['pill', `pill-${kind}`] }, textContent);
}

export function dot(kind) {
  return h('span', { class: ['dot', `dot-${kind}`], 'aria-hidden': 'true' });
}

export function emptyState(title, body, action) {
  return h('div', { class: 'empty' }, h('div', { class: 'empty-title' }, title), body && h('p', body), action);
}

export function grid(cols, ...children) {
  return h('div', { class: 'grid', style: { gridTemplateColumns: cols } }, children);
}

export function bar(frac, kind = 'accent') {
  const barFill = h('span', { class: ['bar-fill', `bar-${kind}`] });
  const el = h('span', { class: 'bar' }, barFill);
  el.set = (f) => (barFill.style.width = `${Math.max(0, Math.min(1, f)) * 100}%`);
  el.set(frac);
  return el;
}

export function tabsBar(items, active, onSelect) {
  const wrap = h('div', { class: 'subtabs', role: 'tablist' });
  const render = (cur) => fill(wrap, ...items.map(([id, label]) =>
    h('button', { type: 'button', role: 'tab', 'aria-selected': id === cur, class: ['subtab', id === cur && 'active'], onclick: () => { render(id); onSelect(id); } }, label)));
  render(active);
  return wrap;
}
