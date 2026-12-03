// Firmware update check: compares what the FC (or a radio) runs with the
// newest release in firmware/releases.json on the chosen channel.
import { compareVersions, shortVersion } from '../shared/version.js';
import { parseChangelog } from '../shared/changelog.js';
import { pref } from '../ui/prefs.js';
import changelogMd from '../../../CHANGELOG.md?raw';

export const CHANGELOG = parseChangelog(changelogMd);
let releases = null;
let loading = null;
const subs = new Set();

export function loadReleases() {
  loading ??= fetch('./firmware/releases.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : [])).catch(() => [])
    .then((list) => { releases = list; subs.forEach((fn) => fn()); return list; });
  return loading;
}

export const onReleases = (fn) => (subs.add(fn), () => subs.delete(fn));

// Newest release for a target on the user's channel ('stable', or 'dev' which
// also includes stable).
export function latestFor(target, list = releases) {
  const ch = pref('updateChannel') || 'stable';
  const mine = (list || []).filter((r) => r.target === target && (ch === 'dev' || r.channel === 'stable'));
  return mine.sort((a, b) => compareVersions(b.version, a.version))[0] || null;
}

// { current, latest, notes } when `current` is older than the newest release.
export function updateFor(target, current, list = releases) {
  const latest = latestFor(target, list);
  if (!latest || !current || compareVersions(current, latest.version) >= 0) return null;
  return { current, latest, notes: notesBetween(current, latest.version) };
}

// Changelog entries newer than `from`, up to and including `to`.
export function notesBetween(from, to) {
  return CHANGELOG.filter((e) => /^\d/.test(e.version) && compareVersions(e.version, from) > 0 && compareVersions(e.version, shortVersion(to)) <= 0);
}

// The flasher picks this release when it opens.
export function wantFlash(target, version) {
  try { sessionStorage.setItem('prs.flashWant', JSON.stringify({ target, version })); } catch {}
}
export function takeFlashWant() {
  try {
    const w = JSON.parse(sessionStorage.getItem('prs.flashWant'));
    sessionStorage.removeItem('prs.flashWant');
    return w;
  } catch { return null; }
}
