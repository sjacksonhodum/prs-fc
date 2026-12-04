// Searchable board picker for the flasher. Lists BOARD_TARGETS plus any target
// that only appears in releases.json.
import { h, fill } from './dom.js';
import { BOARD_TARGETS } from '../shared/constants.js';
import { openBoardRequest } from './boardrequest.js';

// community: board targets from targets.json ({ id, label, mcu, firmware, status }).
export function targetPicker({ value, releases = [], community = [], detected, onChange }) {
  const targets = [
    ...Object.entries(BOARD_TARGETS).filter(([, t]) => !t.generic).map(([id, t]) => ({ id, label: t.label, mcu: t.mcu, tag: 'built in' })),
    ...community.map((c) => ({ id: c.id, label: c.label, mcu: c.mcu, firmware: c.firmware, tag: c.status === 'verified' ? 'verified' : 'community' })),
    ...Object.entries(BOARD_TARGETS).filter(([, t]) => t.generic).map(([id, t]) => ({ id, label: `Base ${t.mcu}`, mcu: t.mcu, base: true, tag: 'any board with this MCU' })),
  ];
  for (const r of releases) {
    if (r.target.startsWith('HELTEC_') || targets.some((t) => t.id === r.target)) continue;
    targets.push({ id: r.target, label: r.target.replace(/_/g, ' '), mcu: '' });
  }
  const fw = (id) => targets.find((t) => t.id === id)?.firmware || id;
  const hasRelease = (id) => releases.some((r) => r.target === fw(id));
  const cur = targets.find((t) => t.id === value) || { id: value, label: value, mcu: '' };

  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search boards: name, MCU or Betaflight target', spellcheck: false });
  const list = h('div', { class: 'tp-list', role: 'listbox' });
  const pop = h('div', { class: 'tp-pop', hidden: true }, search, list,
    h('div', { class: 'tp-foot small dim' }, 'Not listed? ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); pop.hidden = true; openBoardRequest(); } }, 'Request a board')));
  const btn = h('button', { type: 'button', class: 'btn btn-sm', onclick: () => {
    pop.hidden = !pop.hidden;
    if (!pop.hidden) { search.value = ''; render(); search.focus(); }
  } }, 'Change');

  function render() {
    const q = search.value.trim().toLowerCase().replace(/[\s_-]+/g, '');
    const norm = (s) => (s || '').toLowerCase().replace(/[\s_-]+/g, '');
    const hits = targets.filter((t) => !q || norm(`${t.label} ${t.id} ${t.mcu}`).includes(q));
    const item = (t) => h('button', {
      type: 'button', role: 'option', class: ['tp-item', t.id === value && 'active'],
      onclick: () => { pop.hidden = true; if (t.id !== value) onChange(t.id); },
    }, h('b', t.label), h('span', { class: 'tiny muted mono' }, [t.id, t.mcu].filter(Boolean).join(' · ')),
      h('span', { class: 'tiny muted', style: { marginLeft: 'auto' } }, `${t.tag ? `${t.tag} · ` : ''}${hasRelease(t.id) ? 'release' : 'no release yet'}`));
    const boards = hits.filter((t) => !t.base), base = hits.filter((t) => t.base);
    fill(list, hits.length ? [
      boards.length && h('div', { class: 'tp-head tiny muted' }, 'Boards'), ...boards.map(item),
      base.length && h('div', { class: 'tp-head tiny muted' }, 'Base firmware: board not listed? Pick its MCU and set the pins yourself'), ...base.map(item),
    ].filter(Boolean)
      : [h('div', { class: 'tp-empty small dim' }, 'No board matches. ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); pop.hidden = true; openBoardRequest(); } }, 'Request it'))]);
  }
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') pop.hidden = true;
    if (e.key === 'Enter') list.querySelector('.tp-item')?.click();
  });
  document.addEventListener('pointerdown', (e) => { if (!wrap.contains(e.target)) pop.hidden = true; });

  const wrap = h('span', { class: 'tp' },
    h('span', `${cur.label}${cur.mcu ? ` · ${cur.mcu}` : ''}`),
    detected === value && h('span', { class: 'pill pill-ok', title: 'Matches the connected flight computer' }, 'detected'),
    btn, pop);
  return wrap;
}
