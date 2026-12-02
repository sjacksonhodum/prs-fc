// Anonymous usage stats. Off when the user turns it off in Settings or the
// build has no VITE_STATS_URL. No personal data: a random browser id, a hashed
// board id, tab names, board/firmware names and coarse browser info.
import { pref, setPref, onPref } from '../ui/prefs.js';

const ENDPOINT = import.meta.env?.VITE_STATS_URL;
export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
const ANON_KEY = 'prs.anon';
const rid = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');

let queue = [];
let timer = null;
const session = rid();
const started = Date.now();
const tabsSeen = new Set();
const featuresSeen = new Set();
let lastTab = null;
let sent = 0;
const MAX_EVENTS = 200;      // per page load, keeps the free tier comfortable

export function statsAvailable() {
  return !!ENDPOINT;
}

export function enabled() {
  return statsAvailable() && pref('stats');
}

export function anonId() {
  let id;
  try { id = localStorage.getItem(ANON_KEY); } catch {}
  if (!id) {
    id = rid();
    try { localStorage.setItem(ANON_KEY, id); } catch {}
  }
  return id;
}

export function resetAnonId() {
  try { localStorage.removeItem(ANON_KEY); } catch {}
  return anonId();
}

export function track(type, name, props, device) {
  if (!enabled() || sent >= MAX_EVENTS) return;
  if (type === 'tab') {
    if (name === lastTab) return;
    lastTab = name;
    tabsSeen.add(name);
  }
  if (type === 'feature') {
    if (featuresSeen.has(name)) return;
    featuresSeen.add(name);
  }
  sent++;
  queue.push({ t: type, n: name, p: props, d: device, ts: Date.now() });
  if (queue.length >= 40) flush();
  else if (!timer) timer = setTimeout(flush, sent > queue.length ? 30000 : 5000);   // first batch soon
}

export function flush(final = false) {
  clearTimeout(timer);
  timer = null;
  if (!queue.length || !enabled()) return void (queue = []);
  const body = JSON.stringify({ anon: anonId(), session, app: APP_VERSION, events: queue.splice(0, 50) });
  const blob = new Blob([body], { type: 'text/plain' });
  if (final && navigator.sendBeacon?.(ENDPOINT, blob)) return;
  fetch(ENDPOINT, { method: 'POST', body: blob, keepalive: true, mode: 'cors' }).catch(() => {});
  if (queue.length) flush(final);
}

// Board uid -> short one-way hash, so boards can be counted but not identified.
export async function deviceHash(uid) {
  if (!uid || !crypto.subtle) return undefined;
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`prs-fc:${uid}`));
  return [...new Uint8Array(d).slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function browserInfo() {
  const ua = navigator.userAgent;
  const brands = navigator.userAgentData?.brands || [];
  const pick = (re) => brands.find((b) => re.test(b.brand));
  const b = pick(/Edge/) || pick(/Opera/) || pick(/Google Chrome/) || pick(/Chrom/);
  let browser = b ? `${b.brand.replace('Google ', '').replace('Microsoft ', '')} ${b.version}` : null;
  if (!browser) {
    const m = ua.match(/(Edg|OPR|Firefox|Chrome|Version)\/(\d+)/);
    const names = { Edg: 'Edge', OPR: 'Opera', Version: 'Safari' };
    browser = m ? `${names[m[1]] || m[1]} ${m[2]}` : 'Other';
  }
  const p = navigator.userAgentData?.platform || ua;
  const os = /Android/i.test(p) ? 'Android' : /iPhone|iPad|iOS/i.test(p) ? 'iOS' : /CrOS|Chrome OS/i.test(p) ? 'ChromeOS'
    : /Win/i.test(p) ? 'Windows' : /Mac/i.test(p) ? 'macOS' : /Linux/i.test(p) ? 'Linux' : 'Other';
  return { browser, os };
}

export function startSession(extra = {}) {
  let ref;
  try { ref = document.referrer && new URL(document.referrer).hostname; } catch {}
  if (ref === location.hostname) ref = undefined;
  let firstVisit = false;
  try { firstVisit = !localStorage.getItem(ANON_KEY); } catch {}
  const w = window.screen?.width || 0;
  track('session', undefined, {
    ...browserInfo(),
    lang: navigator.language?.slice(0, 5),
    screen: w >= 1920 ? 'large' : w >= 1280 ? 'desktop' : w >= 768 ? 'tablet' : 'phone',
    webSerial: 'serial' in navigator,
    webUsb: 'usb' in navigator,
    installed: window.matchMedia?.('(display-mode: standalone)').matches || false,
    referrer: ref,
    firstVisit,
    ...extra,
  });
  addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush(true);
  });
  addEventListener('pagehide', () => {
    track('session_end', undefined, { seconds: Math.round((Date.now() - started) / 1000), tabs: tabsSeen.size });
    flush(true);
  });
  let errors = 0;
  addEventListener('error', (e) => {
    if (errors++ < 5) track('error', String(e.message || 'error').replace(/\s+/g, ' ').slice(0, 64));
  });
  addEventListener('unhandledrejection', (e) => {
    if (errors++ < 5) track('error', String(e.reason?.message || e.reason || 'rejection').replace(/\s+/g, ' ').slice(0, 64));
  });
}

onPref((name, on) => {
  if (name === 'stats' && !on) queue = [];
});

export function markStatsNoticeSeen() {
  setPref('statsNoticeSeen', true);
}

// Board requests go to the stats server too (no GitHub account needed).
// Sent only when the user submits the form, whatever the stats setting.
export async function sendBoardRequest(req) {
  if (!ENDPOINT) throw new Error('No server configured');
  const url = ENDPOINT.replace(/\/e$/, '/board-request');
  const r = await fetch(url, { method: 'POST', body: new Blob([JSON.stringify({ ...req, app: APP_VERSION })], { type: 'text/plain' }) });
  if (!r.ok) throw new Error(`Server answered ${r.status}`);
}
