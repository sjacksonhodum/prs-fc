import { h } from './dom.js';

let host;
const live = new Map(); // message -> element, for de-duplication
export const activity = [];
const listeners = new Set();
export const onActivity = (fn) => (listeners.add(fn), () => listeners.delete(fn));

export function logActivity(msg, kind = 'info', source = 'app') {
  activity.unshift({ msg, kind, source, at: Date.now() });
  if (activity.length > 200) activity.pop();
  listeners.forEach((fn) => fn());
}

// Short-lived confirmation of something the user just did. At most three on
// screen; a repeated message refreshes the existing toast instead of stacking.
export function toast(msg, kind = 'info', ms = 3200) {
  logActivity(msg, kind);
  host ||= document.body.appendChild(h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }));
  const existing = live.get(msg);
  if (existing) {
    clearTimeout(existing.timer);
    existing.timer = setTimeout(() => dismiss(msg), ms);
    existing.el.classList.remove('bump');
    void existing.el.offsetWidth;
    existing.el.classList.add('bump');
    return;
  }
  const el = h('div', { class: ['toast', `toast-${kind}`] }, h('span', { class: 'toast-bar' }), h('span', msg));
  el.onclick = () => dismiss(msg);
  host.append(el);
  live.set(msg, { el, timer: setTimeout(() => dismiss(msg), kind === 'error' ? ms * 2 : ms) });
  while (live.size > 3) dismiss(live.keys().next().value);
  requestAnimationFrame(() => el.classList.add('in'));
}

function dismiss(msg) {
  const t = live.get(msg);
  if (!t) return;
  live.delete(msg);
  clearTimeout(t.timer);
  t.el.classList.remove('in');
  setTimeout(() => t.el.remove(), 200);
}

export function confirmDialog({ title, body, confirm = 'Confirm', danger = false, hold = 0 }) {
  return new Promise((resolve) => {
    const close = (v) => {
      overlay.remove();
      resolve(v);
    };
    const okBtn = h('button', { class: ['btn', danger ? 'btn-danger' : 'btn-primary'] }, confirm);
    if (hold) {
      okBtn.classList.add('btn-hold');
      okBtn.textContent = `Hold to ${confirm.toLowerCase()}`;
      let t;
      const start = () => {
        okBtn.style.setProperty('--hold', `${hold}ms`);
        okBtn.classList.add('holding');
        t = setTimeout(() => close(true), hold);
      };
      const cancel = () => {
        okBtn.classList.remove('holding');
        clearTimeout(t);
      };
      okBtn.addEventListener('pointerdown', start);
      okBtn.addEventListener('pointerup', cancel);
      okBtn.addEventListener('pointerleave', cancel);
    } else okBtn.addEventListener('click', () => close(true));
    const overlay = h('div', { class: 'modal-overlay', onclick: (e) => e.target === overlay && close(false) },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
        h('h3', title),
        typeof body === 'string' ? h('p', body) : body,
        h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => close(false) }, 'Cancel'), okBtn)));
    document.body.append(overlay);
    okBtn.focus();
    overlay.addEventListener('keydown', (e) => e.key === 'Escape' && close(false));
  });
}

// A dialog with your own body and buttons. Each action: { label, variant,
// onClick }; onClick may be async and returns false to keep the dialog open.
// Resolves with the label of the action that closed it (null for Escape / outside).
export function modal({ title, body, actions = [], wide = false, dismissable = true }) {
  let resolveFn;
  const done = new Promise((r) => { resolveFn = r; });
  const close = (v) => {
    overlay.remove();
    resolveFn(v);
  };
  const btns = actions.map((a) => {
    const b = h('button', { class: ['btn', a.variant && `btn-${a.variant}`] }, a.label);
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        if ((await a.onClick?.()) === false) return;
        close(a.label);
      } finally { b.disabled = false; }
    });
    return b;
  });
  const overlay = h('div', { class: 'modal-overlay', onclick: (e) => dismissable && e.target === overlay && close(null) },
    h('div', { class: ['modal', wide && 'modal-wide'], role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('h3', title), body, h('div', { class: 'modal-actions' }, btns)));
  overlay.addEventListener('keydown', (e) => dismissable && e.key === 'Escape' && close(null));
  document.body.append(overlay);
  btns.at(-1)?.focus();
  return { done, close };
}
