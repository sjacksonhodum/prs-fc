// Offline app: service worker registration, "new version" prompt, install.
let installEvent = null;
let waiting = null;
const subs = new Set();
const notify = () => subs.forEach((fn) => fn());

export const onPwa = (fn) => (subs.add(fn), () => subs.delete(fn));
export const canInstall = () => !!installEvent;
export const updateReady = () => !!waiting;
export const offlineReady = () => !!navigator.serviceWorker?.controller;

addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
  notify();
});
addEventListener('appinstalled', () => { installEvent = null; notify(); });

export async function install() {
  if (!installEvent) return false;
  installEvent.prompt();
  const r = await installEvent.userChoice;
  installEvent = null;
  notify();
  return r.outcome === 'accepted';
}

// Switch to the new version (reloads the page).
export function applyUpdate() {
  if (!waiting) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  waiting.postMessage('skipWaiting');
}

export async function clearOfflineData() {
  for (const k of await caches.keys()) if (k.startsWith('prs-')) await caches.delete(k);
}

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !import.meta.env?.PROD) return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    const track = (w) => w?.addEventListener('statechange', () => {
      if (w.state === 'installed' && navigator.serviceWorker.controller) { waiting = w; notify(); }
    });
    if (reg.waiting && navigator.serviceWorker.controller) { waiting = reg.waiting; notify(); }
    reg.addEventListener('updatefound', () => track(reg.installing));
    // Look for a new version now and then while the app stays open.
    setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
    navigator.serviceWorker.ready.then(notify);
  }).catch(() => {});
}
