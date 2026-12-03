// PRS-FC version strings: "0.2.0" (release) or "0.2.0-dev.5+abc1234" (main build).
export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-dev(?:\.(\d+))?)?/.exec(String(v || '').trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], dev: m[0].includes('-dev') ? +(m[4] || 0) : null };
}

// <0 if a is older than b. Unparseable versions sort first. A dev build of
// 0.2.0 is newer than 0.1.0 and older than the 0.2.0 release.
export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return x[k] - y[k];
  if (x.dev === null || y.dev === null) return (x.dev === null ? 1 : 0) - (y.dev === null ? 1 : 0);
  return x.dev - y.dev;
}

export const isDev = (v) => parseVersion(v)?.dev != null;
export const shortVersion = (v) => String(v || '').replace(/\+.*$/, '');
