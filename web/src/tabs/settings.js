import { h, text } from '../ui/dom.js';
import { panel, field, toggle, segmented, button } from '../ui/components.js';
import { pageHeader } from '../ui/page.js';
import { pref, setPref } from '../ui/prefs.js';
import { themeMode, setThemeMode } from '../ui/theme.js';
import { statsAvailable, anonId, resetAnonId, APP_VERSION } from '../core/stats.js';
import { CHANGELOG } from '../core/updates.js';
import { shortVersion } from '../shared/version.js';
import { toast } from '../ui/toast.js';
import { openBoardRequest, REPO } from '../ui/boardrequest.js';
import { openBugReport } from '../ui/bugreport.js';
import { canInstall, install, offlineReady, onPwa, clearOfflineData } from '../ui/pwa.js';

// Changelog items may carry `code` spans.
function inline(s) {
  return s.split(/(`[^`]+`)/).map((p) => (p.startsWith('`') ? h('code', p.slice(1, -1)) : p));
}

function changelogSection([k, items]) {
  return h('div', {},
    h('div', { class: 'tiny muted changelog-k' }, k),
    h('ul', items.map((i) => h('li', inline(i)))));
}

export function whatsNew(entries = CHANGELOG) {
  return h('div', { class: 'changelog' }, entries.map((e) => h('section', {},
    h('h3', e.version === 'Unreleased' ? 'Next release (in development)' : e.version, e.date && h('span', { class: 'tiny muted' }, ` · ${e.date}`)),
    Object.entries(e.sections).map(changelogSection))));
}

export default {
  id: 'settings',
  title: 'Settings',
  icon: 'config',
  offline: true,
  mount(root, ctx) {
    root.append(pageHeader('Settings', 'Configurator preferences. Saved in this browser only.'));

    const appearance = panel('Appearance', {},
      h('div', { class: 'fields' },
        field('Theme', segmented({
          value: themeMode(),
          options: [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']],
          onChange: (m) => setThemeMode(m),
        }))));

    const connection = panel('Connection and updates', {},
      h('div', { class: 'fields' },
        field('Auto-reconnect', toggle({ value: pref('autoReconnect'), onChange: (v) => setPref('autoReconnect', v) }),
          { help: 'Connect automatically when a flight computer you have used before is plugged in, and on page load. Chrome remembers ports you picked once.' }),
        field('Firmware updates', segmented({
          value: pref('updateChannel'), small: true,
          options: [['stable', 'Stable releases'], ['dev', 'Include dev builds']],
          onChange: (v) => setPref('updateChannel', v),
        }), { help: 'Stable releases are tagged and tested. Dev builds are made from every change on main and may be broken.' })));

    const idEl = h('span', { class: 'mono small' }, anonId());
    const stats = panel('Anonymous usage stats', {},
      h('div', { class: 'fields' },
        field('Share usage stats', toggle({ value: pref('stats'), disabled: !statsAvailable(), onChange: (v) => { setPref('stats', v); setPref('statsNoticeSeen', true); } })),
        field('Browser ID', h('span', { class: 'row' }, idEl,
          button('New ID', { small: true, variant: 'ghost', onClick: () => { text(idEl, resetAnonId()); toast('New anonymous ID', 'ok'); } })),
          { help: 'Random, created in this browser. Not linked to you or your account.' })),
      h('p', { class: 'small dim' }, statsAvailable()
        ? 'Helps show how many people use PRS-FC and which parts matter. Sent: a random browser ID, tabs opened, board and firmware names, a one-way hash of the board ID, flash attempts and results, browser and OS name, and errors. Never sent: flight logs, GPS positions, settings, file names or your IP address.'
        : 'This build has no stats server configured, so nothing is sent.'));

    const help = panel('Help', {},
      h('div', { class: 'fields' },
        field('Version', h('span', { class: 'mono small' }, shortVersion(APP_VERSION))),
        field('Source', h('a', { href: REPO, target: '_blank', rel: 'noopener' }, REPO.replace('https://', ''))),
        field('Something broken?', button('Report a bug', { small: true, icon: 'warn', onClick: openBugReport })),
        field('Supported boards', h('span', { class: 'row' }, 'Foxeer H743', button('Request a board', { small: true, onClick: openBoardRequest })))));

    const offState = h('span', { class: 'small' });
    const installBtn = button('Install app', { small: true, icon: 'download', onClick: async () => { if (await install()) toast('Installed', 'ok'); } });
    const paintOffline = () => {
      text(offState, offlineReady() ? 'Ready: the app, your firmware downloads and viewed map tiles work without internet.' : 'Not yet: open the app online once (hosted site only).');
      installBtn.hidden = !canInstall();
    };
    const offline = panel('Offline use', {},
      h('div', { class: 'fields' },
        field('Status', offState),
        field('Install', h('span', { class: 'row' }, installBtn, h('span', { class: 'tiny muted' }, 'Opens in its own window, works at the field without internet. Chrome: also from the address bar.'))),
        field('Saved data', button('Clear offline data', { small: true, variant: 'ghost', onClick: async () => { await clearOfflineData(); toast('Offline data cleared', 'ok'); } }),
          { help: 'Removes the cached app, firmware files and map tiles. Settings and layouts stay.' })),
      h('p', { class: 'tiny muted' }, 'Map tiles are saved as you look at them. To have the launch site offline, zoom around it once while online.'));
    paintOffline();
    ctx.onDestroy(onPwa(paintOffline));
    const news = panel("What's new", { sub: 'Changes in each release' }, whatsNew());

    root.append(h('div', { class: 'cols-2' },
      h('div', { class: 'stack' }, appearance, connection, offline, help),
      h('div', { class: 'stack' }, news, stats)));
  },
};
