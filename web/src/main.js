import './styles/app.css';
import './core/diagnostics.js';
import { maybePromptSubmit } from './ui/submitboard.js';
import { communityIds } from './tabs/flasher.js';
import { h, clear, text, fill } from './ui/dom.js';
import { icon } from './ui/icons.js';
import { toast } from './ui/toast.js';
import { button } from './ui/components.js';
import { fc } from './core/fc.js';
import { SerialTransport, SimTransport } from './core/transports.js';
import { SENSORS, FLAG, PHASES, PHASE_LABEL } from './shared/constants.js';
import { TABS, GROUPS, ALIASES, titleOf } from './tabs/index.js';
import { subKey } from './tabs/composite.js';
import { applyTheme, toggleTheme, currentTheme } from './ui/theme.js';
import { pref } from './ui/prefs.js';
import { track, startSession, deviceHash, enabled as statsOn, markStatsNoticeSeen, APP_VERSION } from './core/stats.js';
import { sensorState, sensorStateText } from './ui/page.js';
import { notificationCenter, issueBar } from './ui/notify.js';
import { installPalette } from './ui/palette.js';
import { confirmDialog } from './ui/toast.js';
import { openBoardRequest } from './ui/boardrequest.js';
import { openBugReport } from './ui/bugreport.js';
import { loadReleases, onReleases, updateFor, wantFlash } from './core/updates.js';
import { shortVersion } from './shared/version.js';
import { registerServiceWorker, onPwa, updateReady, applyUpdate } from './ui/pwa.js';
import { firstRun } from './ui/firstrun.js';

const state = { tab: null, cleanup: null, busy: false, auto: false, userDisconnect: false, connectedAt: 0 };

// Shell
applyTheme();
let themeBtn;
const paintThemeBtn = () => fill(themeBtn, icon(currentTheme() === 'dark' ? 'sun' : 'moon'));
const flagsEl = h('div', { class: 'header-flags', 'aria-label': 'Sensor status' });
const connInfo = h('div', { class: 'row' });
const connBtn = button('Connect', { variant: 'primary', icon: 'usb', onClick: () => connectSerial() });
const simBtn = button('Simulator', { icon: 'rocket', onClick: () => connectSim() });
const discBtn = button('Disconnect', { onClick: () => disconnect() });
const updateBtn = button('Update', { small: true, variant: 'primary', icon: 'download', onClick: () => {
  const u = fc.connected && updateFor(fc.info.board, fc.info.fw);
  if (u) wantFlash(fc.info.board, u.latest.version);
  navigate('flasher');
} });
updateBtn.hidden = true;
const appUpdateBtn = button('Update app', { small: true, icon: 'refresh', onClick: () => applyUpdate() });
appUpdateBtn.title = 'A new version of the configurator is ready. Reloads the page.';
appUpdateBtn.hidden = true;
onPwa(() => { appUpdateBtn.hidden = !updateReady(); });
function paintUpdate() {
  const u = fc.connected && !fc.sim && fc.info && updateFor(fc.info.board, fc.info.fw);
  updateBtn.hidden = !u;
  if (u) updateBtn.title = `Firmware ${shortVersion(u.latest.version)} is available (this board runs ${shortVersion(u.current)})`;
  return u;
}
onReleases(paintUpdate);
discBtn.hidden = true;

const header = h('header', { class: 'app-header' },
  h('div', { class: 'brand' },
    h('img', { class: 'brand-mark', src: './favicon.svg', alt: '' }),
    h('div', { class: 'brand-name' }, 'PRS-FC', h('span', 'Configurator'))),
  flagsEl,
  h('div', { class: 'header-right' },
    h('button', { type: 'button', class: 'kbd-hint', title: 'Command palette', onclick: () => palette.open() }, 'Search', h('kbd', navigator.platform.includes('Mac') ? '⌘K' : 'Ctrl K')),
    notificationCenter({ navigate: (id) => navigate(id), tabTitle: titleOf }),
    (themeBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-icon', title: 'Light / dark', 'aria-label': 'Toggle light or dark theme', onclick: () => toggleTheme() })),
    h('span', { class: 'header-sep' }),
    appUpdateBtn, updateBtn, connInfo, simBtn, connBtn, discBtn));

const nav = h('nav', { class: 'side', 'aria-label': 'Tabs' });
const main = h('main', { class: 'main' });
const savebarText = h('span', { class: 'savebar-text' });
const saveBtn = button('Save to FC', { variant: 'primary', small: true, icon: 'check', onClick: save });
const savebar = h('div', { class: 'savebar' },
  h('div', { class: 'savebar-inner' }, savebarText,
    button('Revert', { variant: 'ghost', small: true, onClick: () => fc.revert() }),
    saveBtn));
const statusbar = h('footer', { class: 'statusbar' });
document.getElementById('app').append(h('div', { class: 'app' }, header, nav, main, statusbar));

async function save() {
  try {
    const r = await fc.save();
    toast('Configuration saved', 'ok');
    if (r?.reboot && !fc.sim && (await confirmDialog({ title: 'Reboot the flight computer?', body: 'The UART, radio link or OSD canvas changes take effect after a reboot. The configurator reconnects by itself if auto-reconnect is on.', confirm: 'Reboot now' }))) {
      await fc.reboot(false).catch(() => {});
    }
  } catch (e) {
    toast(`Save failed: ${e.message}`, 'error');
  }
}

// Nav
function renderNav() {
  clear(nav);
  for (const g of GROUPS) {
    const items = TABS.filter((t) => t.group === g);
    nav.append(h('div', { class: 'nav-group' },
      h('div', { class: 'nav-group-label' }, g),
      items.map((t) => h('button', {
        class: ['nav-item', state.tab === t.id && 'active'],
        onclick: () => navigate(t.id),
        title: t.title,
      }, icon(t.icon), h('span', t.title), [].concat(t.section || []).some((x) => fc.dirty.has(x)) && h('span', { class: 'nav-badge', title: 'Unsaved changes' })))));
  }
}

// Old ids (gps, servos, setup, ...) open the merged tab on the right sub-tab.
function resolve(id) {
  const a = ALIASES[id];
  if (!a || TABS.some((t) => t.id === id)) return id;
  if (a.sub) try { sessionStorage.setItem(subKey(a.tab), a.sub); } catch {}
  return a.tab;
}

export function navigate(id) {
  id = resolve(id);
  if (location.hash !== `#/${id}`) location.hash = `#/${id}`;
  else mount(id);
}

function mount(id) {
  id = resolve(id);
  const tab = TABS.find((t) => t.id === id) || TABS.find((t) => t.id === 'preflight');
  state.cleanup?.();
  state.cleanup = null;
  state.tab = tab.id;
  if (!tab.subs) track('tab', tab.id);
  renderNav();
  clear(main);
  const page = h('div', { class: 'page' });
  main.append(page, savebar);
  main.scrollTop = 0;
  if (!fc.connected && !tab.offline) {
    page.classList.add('welcome');
    page.append(welcome(tab));
    return;
  }
  const subs = [];
  const ctx = {
    fc,
    navigate,
    on: (ev, fn) => subs.push(fc.on(ev, fn)),
    every: (ms, fn) => {
      const t = setInterval(fn, ms);
      subs.push(() => clearInterval(t));
    },
    onDestroy: (fn) => subs.push(fn),
    rerender: () => mount(tab.id),
  };
  try {
    tab.mount(page, ctx);
    const bar = issueBar(tab.issueTabs || tab.id, ctx);
    const head = page.querySelector('.page-h');
    head ? head.after(bar) : page.prepend(bar);
    const writableTab = [].concat(tab.section || []).some((x) => fc.canWrite(x));
    if (fc.readOnly && !tab.offline && !writableTab) bar.after(readOnlyNotice());
  } catch (e) {
    console.error(e);
    page.append(h('div', { class: 'notice notice-err' }, `This tab failed to load: ${e.message}`));
  }
  state.cleanup = () => subs.forEach((f) => f());
  updateSavebar();
}

window.addEventListener('hashchange', () => mount(location.hash.replace('#/', '')));
document.addEventListener('prs-theme', () => {
  paintThemeBtn();
  if (state.tab) mount(state.tab);
});

// The Foxeer H743 firmware keeps its settings in firmware/include/config.h.
function readOnlyNotice() {
  return h('div', { class: 'notice', style: { marginBottom: '12px' } }, icon('warn'),
    h('span', h('b', `${fc.info?.boardLabel || 'Foxeer H743'} firmware: `),
      'this page\'s settings are not adjustable in the firmware yet, so changes here are not saved to the board. Locked fields are greyed out. Live data and commands work.'));
}

// Welcome
function welcome(tab) {
  const supported = SerialTransport.supported();
  return h('div', {},
    !supported && h('div', { class: 'notice' }, icon('warn'),
      h('span', 'This browser does not support Web Serial. Use Chrome, Edge or Opera on desktop to connect to hardware. The simulator works in any browser.')),
    h('h1', 'Connect your flight computer'),
    h('p', { class: 'welcome-lede' },
      'PRS-FC turns a Foxeer H743 into a rocket flight computer: flight-phase detection, dual-deploy pyro, switched power rails, camera control and a blackbox, configured entirely from this page. Plug the board in over USB, or open the simulator to explore every tab with a live virtual rocket.'),
    h('div', { class: 'welcome-actions' },
      button('Connect over USB', { variant: 'primary', icon: 'usb', onClick: () => connectSerial(tab.id), disabled: !supported }),
      button('Open simulator', { icon: 'rocket', onClick: () => connectSim(tab.id) })),
    h('div', { class: 'welcome-grid' },
      h('div', { class: 'welcome-card' }, h('h3', icon('flasher'), 'Firmware flasher'), h('p', 'Flash PRS-FC firmware over USB DFU directly from the browser. No drivers or tools needed.'),
        button('Open flasher', { small: true, onClick: () => navigate('flasher') })),
      h('div', { class: 'welcome-card' }, h('h3', icon('logs'), 'Log viewer'), h('p', 'Open a downloaded .prslog file to plot it and export CSV, JSON or a KML flight track, offline.'),
        button('Open logs', { small: true, onClick: () => navigate('logs') })),
      h('div', { class: 'welcome-card' }, h('h3', icon('plug'), 'First connection'),
        h('ol', { class: 'steps small' }, h('li', 'Plug the FC in over USB'), h('li', 'Click Connect and pick the port'), h('li', 'Check status flags in the header'))),
      h('div', { class: 'welcome-card' }, h('h3', icon('flasher'), 'Other boards'), h('p', 'PRS-FC runs on the Foxeer H743 today, with more flight controllers planned. Tell us which one you want next.'),
        button('Request a board', { small: true, onClick: openBoardRequest }))));
}

// Connection
async function connectSerial(returnTo) {
  if (!SerialTransport.supported()) return toast('Web Serial is not available in this browser', 'error');
  let t;
  try {
    t = await SerialTransport.request();
  } catch (e) {
    if (e.name !== 'NotFoundError') toast(e.message, 'error');
    return;
  }
  await connect(t, returnTo);
}

async function connectSim(returnTo) {
  await connect(new SimTransport(), returnTo);
}

async function connect(transport, returnTo, auto = false) {
  if (state.busy) return;
  state.busy = true;
  state.auto = auto;
  try {
    connBtn.disabled = simBtn.disabled = true;
    await fc.connect(transport);
  } catch (e) {
    if (!auto) toast(e.message, 'error', 6000);
    track('connect_fail', transport.kind === 'sim' ? 'sim' : /No response/.test(e.message) ? 'no response' : e.name || 'error');
  } finally {
    connBtn.disabled = simBtn.disabled = false;
    state.busy = false;
  }
  if (fc.connected && returnTo) navigate(returnTo);
}

function disconnect() {
  state.userDisconnect = true;
  return fc.disconnect();
}

// Reconnect to a flight computer this browser has used before (STM32 USB).
async function autoConnect() {
  if (!pref('autoReconnect') || fc.connected || state.busy || !SerialTransport.supported()) return;
  const ports = (await navigator.serial.getPorts()).filter((p) => p.getInfo?.().usbVendorId === 0x0483 && !p.readable);
  for (const port of ports) {
    await connect(new SerialTransport(port), null, true);
    if (fc.connected) return;
  }
}
if (SerialTransport.supported()) navigator.serial.addEventListener('connect', () => setTimeout(autoConnect, 800));

fc.on('connected', (info) => {
  connBtn.hidden = simBtn.hidden = true;
  discBtn.hidden = false;
  fill(connInfo, 
    fc.sim && h('span', { class: 'pill pill-accent' }, 'SIMULATOR'),
    h('span', { class: 'small dim' }, info.name),
    h('span', { class: 'tiny muted mono' }, info.boardLabel || info.board));
  toast(`Connected to ${info.name} (${info.fw})`, 'ok');
  state.connectedAt = Date.now();
  state.userDisconnect = false;
  if (statsOn()) {
    deviceHash(fc.sim ? null : info.uid).then((d) => track('connect', undefined, {
      via: fc.sim ? 'sim' : 'usb', auto: state.auto, board: info.board, mcu: info.mcu, fw: info.fw, api: info.api,
    }, d));
  }
  mount(state.tab === 'flasher' && !state.auto ? 'preflight' : state.tab || 'preflight');
  applyPendingBoard(info).then(() => firstRun(fc)).then(() => maybePromptSubmit(fc, communityIds()));
  loadReleases().then(() => {
    const u = paintUpdate();
    if (u) toast(`Firmware ${shortVersion(u.latest.version)} is available for this board. Click Update in the header.`, 'info', 7000);
  });
});

// Just flashed a community target: give the generic firmware its pins.
async function applyPendingBoard(info) {
  let want;
  try { want = JSON.parse(localStorage.getItem('prs.pendingBoard')); } catch {}
  if (!want || fc.sim || !info.generic || info.board !== want.firmware) return;
  localStorage.removeItem('prs.pendingBoard');
  if (info.target === want.id) return;
  if (!(await confirmDialog({ title: `Set up as ${want.label}?`, body: `This board runs the generic ${want.mcu} firmware. Apply the ${want.label} pin map and reboot?`, confirm: 'Apply and reboot' }))) return;
  try {
    fc.set('board.pins', structuredClone(want.pins));
    await fc.saveSection('board');
    toast(`${want.label} pins saved. Rebooting…`, 'ok');
    await fc.reboot(false).catch(() => {});
  } catch (e) {
    toast(`Could not apply the pins: ${e.message}`, 'error', 6000);
  }
}

fc.on('disconnected', ({ dfu }) => {
  track('disconnect', dfu ? 'dfu' : state.userDisconnect ? 'user' : 'lost', { seconds: Math.round((Date.now() - state.connectedAt) / 1000) });
  connBtn.hidden = simBtn.hidden = false;
  discBtn.hidden = true;
  updateBtn.hidden = true;
  fill(connInfo);
  renderFlags(null);
  renderStatusbar();
  if (dfu) {
    toast('Board rebooted into the DFU bootloader', 'info');
    navigate('flasher');
  } else {
    toast('Disconnected', 'info');
    mount(state.tab);
  }
});

fc.on('dirty', () => {
  updateSavebar();
  renderNav();
});
fc.on('config-reset', () => mount(state.tab));

function updateSavebar() {
  const n = fc.dirty.size;
  savebar.classList.toggle('show', n > 0);
  // Foxeer firmware: settings are compiled in, so there is nothing to save to.
  const savable = [...fc.dirty].filter((s) => fc.canWrite(s));
  const local = [...fc.dirty].filter((s) => !fc.canWrite(s));
  saveBtn.hidden = !savable.length;
  if (!fc.readOnly) fill(savebarText, 'Unsaved changes in ', h('b', [...fc.dirty].join(', ')));
  else fill(savebarText,
    savable.length ? ['Unsaved changes in ', h('b', savable.join(', ')), '. '] : '',
    local.length ? ['Changed here only (', h('b', local.join(', ')), '): not adjustable in this firmware.'] : '');
}

window.addEventListener('beforeunload', (e) => {
  if (fc.connected && fc.dirty.size) e.preventDefault();
});

// Status flags
const FLAG_HELP = {
  off: 'not configured',
  err: 'configured but not detected',
  warn: 'detected, not healthy',
  ok: 'working',
};

const flagEls = SENSORS.map((s) => h('span', { class: 'flag flag-off' }, s.key));
flagsEl.append(...flagEls);
const armEl = h('span', { class: 'pill', hidden: true });
const phaseEl = h('span', { class: 'pill', hidden: true });
const recEl = h('span', { class: 'pill pill-err', hidden: true }, h('span', { class: 'dot dot-err rec-dot' }), 'REC');
flagsEl.append(h('span', { style: { width: '8px' } }), armEl, phaseEl, recEl);

function renderFlags(t) {
  SENSORS.forEach((s, i) => {
    const st = t ? sensorState(t, s.bit) : 'off';
    const el = flagEls[i];
    const cls = `flag flag-${st}`;
    if (el.className !== cls) el.className = cls;
    el.title = `${s.label}: ${st === 'warn' ? sensorStateText(s.key, st).toLowerCase() : FLAG_HELP[st]}`;
  });
  armEl.hidden = phaseEl.hidden = !t;
  recEl.hidden = !t || !(t.flags & FLAG.RECORDING);
  if (!t) return;
  const armed = t.flags & FLAG.ARMED;
  text(armEl, armed ? 'ARMED' : 'DISARMED');
  armEl.className = `pill ${armed ? 'pill-solid-err' : ''}`;
  text(phaseEl, PHASE_LABEL[PHASES[t.phase]]);
  phaseEl.className = `pill ${t.phase >= 2 && t.phase <= 6 ? 'pill-accent' : ''}`;
}

let lastFlags = 0;
fc.on('telemetry', (t) => {
  const now = performance.now();
  if (now - lastFlags < 200) return;
  lastFlags = now;
  renderFlags(t);
});

// Statusbar
function renderStatusbar() {
  const t = fc.telemetry;
  const s = fc.stats;
  const items = fc.connected
    ? [
        ['Port', fc.transport?.label],
        ['Packets', `${s.rate}/s`],
        ['Errors', s.errors],
        ['CPU', t ? `${t.cpu}%` : '—'],
        ['Loop', t ? `${t.loopHz} Hz` : '—'],
        ['Battery', t ? `${t.vbat.toFixed(2)} V` : '—'],
      ]
    : [['Port', 'not connected']];
  const right = fc.connected ? [['Firmware', fc.info.fw], ['Board', fc.info.board], ['API', fc.info.api]] : [['Configurator', APP_VERSION]];
  fill(statusbar, 
    ...items.map(([k, v]) => h('span', `${k} `, h('b', String(v ?? '—')))),
    h('span', { class: 'spacer' }),
    ...right.map(([k, v]) => h('span', `${k} `, h('b', String(v)))));
}
fc.on('stats', renderStatusbar);
renderStatusbar();

// Command palette
const palette = installPalette(() => {
  const tabs = [
    ...TABS.map((t) => ({ kind: 'tab', label: t.title, keywords: `${t.group} ${t.id}`, icon: t.icon, run: () => navigate(t.id) })),
    ...Object.entries(ALIASES).filter(([, a]) => a.sub && a.title).map(([sid, a]) => ({ kind: 'tab', label: a.title, keywords: `${a.parent} ${sid}`, hint: a.parent, icon: a.icon, run: () => navigate(sid) })),
  ];
  const c = () => fc.connected;
  const armed = () => !!(fc.telemetry?.flags & FLAG.ARMED);
  const act = (label, run, when, iconName = 'chevron', keywords = '') => ({ kind: 'action', label, run, when, icon: iconName, keywords });
  return [
    ...tabs,
    act('Connect over USB', () => connectSerial(), () => !c(), 'usb'),
    act('Open simulator', () => connectSim(), () => !c(), 'rocket', 'demo'),
    act('Disconnect', () => disconnect(), c, 'plug'),
    act('Save to FC', save, () => c() && fc.dirty.size > 0, 'check', 'write eeprom'),
    act('Revert unsaved changes', () => fc.revert(), () => c() && fc.dirty.size > 0, 'refresh'),
    act('Arm', async () => {
      if (!(await confirmDialog({ title: 'Arm flight computer?', body: 'Pyro channels become live and launch detection starts.', confirm: 'Arm', danger: true, hold: 900 }))) return;
      const r = await fc.command('arm');
      toast(r.msg, r.ok ? 'warn' : 'error');
    }, () => c() && !armed(), 'warn'),
    act('Disarm', async () => { const r = await fc.command('disarm'); toast(r.msg, r.ok ? 'ok' : 'error'); }, () => c() && armed(), 'stop'),
    act('Start recording', () => fc.command('record', { state: 'start' }), () => c() && !(fc.telemetry?.flags & FLAG.RECORDING), 'recording', 'camera'),
    act('Stop recording', () => fc.command('record', { state: 'stop' }), () => c() && !!(fc.telemetry?.flags & FLAG.RECORDING), 'stop', 'camera'),
    act('Idle system', () => fc.command('system_idle'), c, 'power', 'sleep rails'),
    act('Wake system', () => fc.command('system_wake'), c, 'power', 'rails'),
    act('DVR: toggle recording', async () => { const r = await fc.command('dvr', { state: 'toggle' }); if (!r.ok) toast(r.msg, 'error'); }, () => c() && fc.config.recording.dvr.enabled, 'recording', 'dvr runcam'),
    act('LEDs: rainbow test', () => fc.command('led', { target: 'all', effect: 'rainbow', seconds: 5 }), c, 'led', 'neopixel'),
    act('LEDs: back to auto', () => fc.command('led', { target: 'all', effect: 'auto' }), c, 'led', 'neopixel'),
    act('Report a bug', openBugReport, null, 'warn', 'issue problem help'),
    act("What's new", () => navigate('settings'), null, 'bell', 'changelog release notes version'),
    act('Request a board', openBoardRequest, null, 'plus', 'new flight controller support port'),
    act('Toggle light / dark theme', () => toggleTheme(), null, 'sun', 'theme mode'),
    act('Locator beeper on', () => fc.command('buzzer', { pattern: 'beacon' }), c, 'chevron', 'buzzer'),
    act('Locator beeper off', () => fc.command('buzzer', { pattern: 'off' }), c, 'chevron', 'buzzer'),
    act('Simulator: launch', async () => { track('sim_launch'); const r = await fc.simControl('launch'); toast(r.msg, r.ok ? 'info' : 'error'); }, () => fc.sim, 'rocket', 'ignite'),
    act('Simulator: reset flight', () => fc.simControl('reset'), () => fc.sim, 'refresh'),
  ];
});

// Boot
if (import.meta.env.DEV) window.__prs = { fc };
paintThemeBtn();
startSession({ theme: currentTheme(), autoReconnect: pref('autoReconnect') });
mount(location.hash.replace('#/', '') || 'preflight');
autoConnect();
loadReleases();
registerServiceWorker();
if (statsOn() && !pref('statsNoticeSeen')) {
  setTimeout(() => toast('PRS-FC sends anonymous usage stats (no logs or personal data). You can turn this off in Settings.', 'info', 9000), 1500);
  markStatsNoticeSeen();
}
