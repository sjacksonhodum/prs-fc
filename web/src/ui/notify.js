// Notification center (header bell) and per-tab issue bars.
import { h, fill, text } from './dom.js';
import { icon } from './icons.js';
import { toast, activity, onActivity, logActivity } from './toast.js';
import { fc } from '../core/fc.js';
import { lintConfig } from '../core/issues.js';
import { updateFor, wantFlash, onReleases } from '../core/updates.js';
import { shortVersion } from '../shared/version.js';

let issues = [];
const subs = new Set();

export function currentIssues() {
  return issues;
}

function updateIssues() {
  if (!fc.connected || fc.sim || !fc.info) return [];
  if (fc.info.generic && !fc.info.boardConfigured) {
    return [{
      id: 'board-pins', level: 'error', tab: 'pins',
      title: 'Set up this board\'s pins',
      detail: `It runs the generic ${fc.info.mcu || ''} firmware, which needs to know where the IMU, barometer, flash and UARTs are wired. Import them from Betaflight on Ports & modules → Board pins.`,
      fix: { label: 'Open', apply: () => { location.hash = '#/pins'; return 'Board pins'; } },
    }];
  }
  const u = updateFor(fc.info.board, fc.info.fw);
  if (!u) return [];
  const v = shortVersion(u.latest.version);
  return [{
    id: 'fw-update', level: 'info', tab: 'flasher',
    title: `Firmware ${v} is available`,
    detail: `This flight computer runs ${shortVersion(u.current)}.${u.notes.length ? ` New: ${u.notes.flatMap((e) => e.sections.Added || []).slice(0, 3).join('; ')}` : ''}`,
    fix: { label: 'Update', apply: () => { wantFlash(fc.info.board, u.latest.version); location.hash = '#/flasher'; return `Firmware ${v} selected in the flasher`; } },
  }];
}

export function refreshIssues() {
  issues = fc.config ? [...updateIssues(), ...lintConfig(fc.config)] : [];
  subs.forEach((fn) => fn(issues));
}

export function onIssues(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

let raf = null;
const schedule = () => (raf ??= requestAnimationFrame(() => { raf = null; refreshIssues(); }));
fc.on('connected', schedule);
fc.on('config', schedule);
fc.on('config-reset', schedule);
fc.on('disconnected', schedule);
onReleases(schedule);
fc.on('event', (ev) => {
  if (ev.level === 'warn' || ev.level === 'error') logActivity(ev.msg, ev.level === 'error' ? 'error' : 'warn', 'fc');
  else if (ev.level === 'event' || ev.level === 'trigger') logActivity(ev.msg, 'info', 'fc');
});

const LEVEL = { error: 'Error', warn: 'Warning', info: 'Note' };

function issueRow(i, { navigate, showTab }) {
  return h('div', { class: ['issue', `issue-${i.level}`] },
    h('span', { class: 'issue-mark', 'aria-label': LEVEL[i.level] }),
    h('div', { class: 'issue-body' },
      h('div', { class: 'issue-title' }, i.title),
      i.detail && h('div', { class: 'issue-detail' }, i.detail)),
    h('div', { class: 'issue-actions' },
      i.fix && h('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => {
        e.stopPropagation();
        const msg = i.fix.apply(fc);
        toast(msg || 'Fixed', 'ok');
      } }, i.fix.label),
      showTab && navigate && h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: () => navigate(i.tab) }, 'Open')));
}

// Compact list of the issues that belong to one tab, kept in sync.
export function issueBar(tab, ctx) {
  const el = h('div', { class: 'issue-bar' });
  const render = () => {
    const list = issues.filter((i) => [].concat(tab).includes(i.tab));
    el.hidden = !list.length;
    fill(el, list.map((i) => issueRow(i, ctx)));
  };
  render();
  ctx.onDestroy(onIssues(render));
  return el;
}

// Header bell + popover.
export function notificationCenter({ navigate, tabTitle }) {
  const badge = h('span', { class: 'bell-badge', hidden: true });
  const btn = h('button', { type: 'button', class: 'btn btn-ghost btn-icon bell', title: 'Notifications', 'aria-haspopup': 'dialog' }, icon('bell'), badge);
  const pop = h('div', { class: 'popover', hidden: true, role: 'dialog', 'aria-label': 'Notifications' });
  let view = 'issues';
  const wrap = h('div', { class: 'bell-wrap' }, btn, pop);

  const render = () => {
    const counted = issues.filter((i) => i.level !== 'info');
    const errs = issues.filter((i) => i.level === 'error').length;
    badge.hidden = !counted.length;
    text(badge, counted.length);
    badge.classList.toggle('bell-badge-err', errs > 0);
    if (pop.hidden) return;
    const head = h('div', { class: 'popover-h' },
      h('div', { class: 'seg seg-sm' },
        h('button', { type: 'button', class: ['seg-btn', view === 'issues' && 'active'], onclick: () => { view = 'issues'; render(); } }, `Setup issues${issues.length ? ` ${issues.length}` : ''}`),
        h('button', { type: 'button', class: ['seg-btn', view === 'activity' && 'active'], onclick: () => { view = 'activity'; render(); } }, 'Activity')),
      view === 'activity' && activity.length > 0 && h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: () => { activity.length = 0; render(); } }, 'Clear'));
    let body;
    if (view === 'issues') {
      if (!fc.connected) body = h('div', { class: 'popover-empty' }, 'Connect to check the configuration.');
      else if (!issues.length) body = h('div', { class: 'popover-empty' }, 'No setup issues.');
      else {
        const groups = {};
        for (const i of issues) (groups[i.tab] ||= []).push(i);
        body = Object.entries(groups).map(([tab, list]) => h('div', { class: 'issue-group' },
          h('div', { class: 'issue-group-h' }, tabTitle(tab)),
          list.map((i) => issueRow(i, { navigate: (t) => { close(); navigate(t); }, showTab: true }))));
      }
    } else {
      body = activity.length
        ? activity.slice(0, 80).map((a) => h('div', { class: ['act', `act-${a.kind}`] },
          h('span', { class: 'act-t' }, new Date(a.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })),
          h('span', { class: 'act-src' }, a.source === 'fc' ? 'FC' : ''),
          h('span', a.msg)))
        : h('div', { class: 'popover-empty' }, 'Nothing yet.');
    }
    fill(pop, head, h('div', { class: 'popover-b' }, body));
  };

  const onDoc = (e) => { if (!wrap.contains(e.target)) close(); };
  const onKey = (e) => e.key === 'Escape' && close();
  function close() {
    pop.hidden = true;
    document.removeEventListener('pointerdown', onDoc);
    document.removeEventListener('keydown', onKey);
  }
  btn.onclick = () => {
    if (!pop.hidden) return close();
    pop.hidden = false;
    view = issues.some((i) => i.level !== 'info') || !activity.length ? 'issues' : 'activity';
    render();
    document.addEventListener('pointerdown', onDoc);
    document.addEventListener('keydown', onKey);
  };
  onIssues(render);
  onActivity(() => !pop.hidden && view === 'activity' && render());
  return wrap;
}
