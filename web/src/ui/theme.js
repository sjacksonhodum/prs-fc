// Light / dark theme. Saved per browser; first visit follows the OS.
const KEY = 'prs.theme';

export function currentTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function applyTheme(theme) {
  let t = theme;
  if (!t) {
    try { t = localStorage.getItem(KEY); } catch {}
  }
  if (t !== 'light' && t !== 'dark') t = window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'light' ? '#f4f5f6' : '#0e1012');
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', t);
  return t;
}

export function toggleTheme() {
  const t = currentTheme() === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(KEY, t); } catch {}
  return applyTheme(t);
}
