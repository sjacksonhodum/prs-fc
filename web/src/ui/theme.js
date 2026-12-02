// Theme: 'system' follows the OS, or a fixed 'light' / 'dark'.
const KEY = 'prs.theme';
const mq = window.matchMedia?.('(prefers-color-scheme: light)');

export function themeMode() {
  let m;
  try { m = localStorage.getItem(KEY); } catch {}
  return m === 'light' || m === 'dark' ? m : 'system';
}

export function currentTheme() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function applyTheme() {
  const m = themeMode();
  const t = m === 'system' ? (mq?.matches ? 'light' : 'dark') : m;
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'light' ? '#f4f5f6' : '#0e1012');
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', t);
  return t;
}

export function setThemeMode(mode) {
  try {
    if (mode === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, mode);
  } catch {}
  const t = applyTheme();
  document.dispatchEvent(new CustomEvent('prs-theme', { detail: t }));
  return t;
}

export function toggleTheme() {
  return setThemeMode(currentTheme() === 'dark' ? 'light' : 'dark');
}

mq?.addEventListener?.('change', () => {
  if (themeMode() === 'system') document.dispatchEvent(new CustomEvent('prs-theme', { detail: applyTheme() }));
});
