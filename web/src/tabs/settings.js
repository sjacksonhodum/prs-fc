import { h, text } from '../ui/dom.js';
import { panel, field, toggle, segmented, button } from '../ui/components.js';
import { pageHeader } from '../ui/page.js';
import { pref, setPref } from '../ui/prefs.js';
import { themeMode, setThemeMode } from '../ui/theme.js';
import { statsAvailable, anonId, resetAnonId, APP_VERSION } from '../core/stats.js';
import { toast } from '../ui/toast.js';
import { openBoardRequest, REPO } from '../ui/boardrequest.js';

export default {
  id: 'settings',
  title: 'Settings',
  icon: 'config',
  offline: true,
  mount(root) {
    root.append(pageHeader('Settings', 'Configurator preferences. Saved in this browser only.'));

    const appearance = panel('Appearance', {},
      h('div', { class: 'fields' },
        field('Theme', segmented({
          value: themeMode(),
          options: [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']],
          onChange: (m) => setThemeMode(m),
        }))));

    const connection = panel('Connection', {},
      h('div', { class: 'fields' },
        field('Auto-reconnect', toggle({ value: pref('autoReconnect'), onChange: (v) => setPref('autoReconnect', v) }),
          { help: 'Connect automatically when a flight computer you have used before is plugged in, and on page load. Chrome remembers ports you picked once.' })));

    const idEl = h('span', { class: 'mono small' }, anonId());
    const stats = panel('Anonymous usage stats', {},
      h('div', { class: 'fields' },
        field('Share usage stats', toggle({ value: pref('stats'), disabled: !statsAvailable(), onChange: (v) => { setPref('stats', v); setPref('statsNoticeSeen', true); } })),
        field('Browser ID', h('span', { class: 'row' }, idEl,
          button('New ID', { small: true, variant: 'ghost', onClick: () => { text(idEl, resetAnonId()); toast('New anonymous ID', 'ok'); } })),
          { help: 'Random, created in this browser. Not linked to you or your account.' })),
      h('p', { class: 'small dim' }, statsAvailable()
        ? 'Helps show how many people use PRS-FC and which parts matter. Sent: a random browser ID, tabs opened, board and firmware names, a one-way hash of the board ID, flash results, browser and OS name, and errors. Never sent: flight logs, GPS positions, settings, file names or your IP address.'
        : 'This build has no stats server configured, so nothing is sent.'));

    const about = panel('About', {},
      h('div', { class: 'fields' },
        field('Version', h('span', { class: 'mono small' }, APP_VERSION)),
        field('Source', h('a', { href: REPO, target: '_blank', rel: 'noopener' }, REPO.replace('https://', ''))),
        field('Supported boards', h('span', { class: 'row' }, 'Foxeer H743', button('Request a board', { small: true, onClick: openBoardRequest })))));

    root.append(h('div', { class: 'cols-2' }, h('div', { class: 'stack' }, appearance, connection, about), stats));
  },
};
