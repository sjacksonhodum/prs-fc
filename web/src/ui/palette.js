// ⌘K / Ctrl+K command palette: jump to a tab or run an action.
import { h, fill } from './dom.js';
import { icon } from './icons.js';

function score(q, s) {
  if (!q) return 1;
  q = q.toLowerCase();
  s = s.toLowerCase();
  if (s.startsWith(q)) return 100 - s.length;
  const i = s.indexOf(q);
  if (i >= 0) return 60 - i;
  let p = 0;
  for (const ch of q) {
    p = s.indexOf(ch, p);
    if (p < 0) return 0;
    p++;
  }
  return 10;
}

export function installPalette(getItems) {
  let overlay = null;

  function open() {
    if (overlay) return;
    const input = h('input', { class: 'palette-input', placeholder: 'Go to a tab or run a command…', 'aria-label': 'Command', spellcheck: false });
    const list = h('div', { class: 'palette-list', role: 'listbox' });
    overlay = h('div', { class: 'palette-overlay', onclick: (e) => e.target === overlay && close() },
      h('div', { class: 'palette', role: 'dialog', 'aria-label': 'Command palette' }, h('div', { class: 'palette-search' }, icon('search', 15), input), list,
        h('div', { class: 'palette-foot' }, h('span', h('kbd', '↑'), h('kbd', '↓'), ' move'), h('span', h('kbd', '↵'), ' open'), h('span', h('kbd', 'esc'), ' close'))));
    document.body.append(overlay);
    let sel = 0;
    let shown = [];
    const render = () => {
      const q = input.value.trim();
      shown = getItems()
        .filter((it) => !it.when || it.when())
        .map((it) => ({ it, s: Math.max(score(q, it.label), score(q, it.keywords || '') - 5) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || (a.it.kind === 'tab' ? -1 : 1))
        .slice(0, 12)
        .map((x) => x.it);
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      fill(list, shown.length
        ? shown.map((it, i) => h('div', {
          class: ['palette-item', i === sel && 'active'], role: 'option', 'aria-selected': i === sel,
          onmouseenter: () => { sel = i; render(); }, onclick: () => run(it),
        }, icon(it.icon || 'chevron', 15), h('span', { class: 'palette-label' }, it.label), h('span', { class: 'palette-kind' }, it.kind === 'tab' ? (it.hint || 'Tab') : it.hint || 'Action')))
        : h('div', { class: 'palette-empty' }, 'No matches'));
      list.children[sel]?.scrollIntoView({ block: 'nearest' });
    };
    const run = (it) => {
      close();
      it.run();
    };
    input.addEventListener('input', () => { sel = 0; render(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); render(); }
      else if (e.key === 'Enter' && shown[sel]) run(shown[sel]);
      else if (e.key === 'Escape') close();
    });
    render();
    input.focus();
  }

  function close() {
    overlay?.remove();
    overlay = null;
  }

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      overlay ? close() : open();
    }
  });
  return { open, close };
}
