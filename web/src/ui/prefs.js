// App preferences, stored per browser.
const KEY = 'prs.prefs';
const DEFAULTS = {
  autoReconnect: true,
  updateChannel: 'stable',
  stats: !navigator.globalPrivacyControl,
  statsNoticeSeen: false,
};

let cache;
const subs = new Set();

function load() {
  if (cache) return cache;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  return (cache = { ...DEFAULTS, ...saved });
}

export function pref(name) {
  return load()[name];
}

export function setPref(name, value) {
  load()[name] = value;
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch {}
  subs.forEach((fn) => fn(name, value));
}

export function onPref(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}
