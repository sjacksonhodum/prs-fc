// Anonymous usage stats for the PRS-FC configurator.
//   POST /e            event batch from the configurator
//   POST /board-request a "please support this board" request
//   GET  /             dashboard (needs ?key=STATS_KEY)
//   GET  /api/summary  the same data as JSON (needs the key)
import { dashboard } from './dashboard.js';

export const TYPES = new Set([
  'session', 'session_end', 'tab', 'connect', 'connect_fail', 'disconnect',
  'flash', 'flash_start', 'flash_cancel', 'log_open', 'log_export', 'sim_launch', 'ground_connect', 'error', 'feature',
]);
const ID = /^[a-z0-9]{8,32}$/;
const DEVICE = /^[0-9a-f]{16}$/;
const KEEP_DAYS = 730;

// Returns rows ready to insert, or null if the batch is malformed.
export function parseBatch(body, now = Date.now()) {
  if (!body || typeof body !== 'object') return null;
  const { anon, session, app, events } = body;
  if (!ID.test(anon || '') || !ID.test(session || '') || !Array.isArray(events) || events.length > 50) return null;
  const rows = [];
  for (const e of events) {
    if (!e || !TYPES.has(e.t)) continue;
    const props = e.p && typeof e.p === 'object' ? JSON.stringify(e.p) : null;
    if (props && props.length > 1024) continue;
    const ts = Number.isFinite(e.ts) && Math.abs(now - e.ts) < 86400e3 ? Math.round(e.ts) : now;
    rows.push({
      ts,
      day: new Date(ts).toISOString().slice(0, 10),
      anon,
      session,
      app: typeof app === 'string' ? app.slice(0, 40) : null,
      type: e.t,
      name: typeof e.n === 'string' ? e.n.slice(0, 64) : null,
      device: DEVICE.test(e.d || '') ? e.d : null,
      props,
    });
  }
  return rows;
}

function allowed(origin, env) {
  return (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).includes(origin);
}

function authorized(req, env, url) {
  const key = url.searchParams.get('key') || req.headers.get('authorization')?.replace(/^Bearer /, '');
  return !!env.STATS_KEY && key === env.STATS_KEY;
}

async function ingest(req, env) {
  const origin = req.headers.get('origin') || '';
  if (!allowed(origin, env)) return new Response('forbidden', { status: 403 });
  const text = await req.text();
  if (text.length > 32768) return new Response('too large', { status: 413 });
  let body;
  try { body = JSON.parse(text); } catch { return new Response('bad json', { status: 400 }); }
  const rows = parseBatch(body);
  if (!rows) return new Response('bad batch', { status: 400 });
  const country = req.cf?.country || null;
  if (rows.length) {
    const stmt = env.DB.prepare('INSERT INTO events (ts, day, anon, session, app, type, name, device, country, props) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    await env.DB.batch(rows.map((r) => stmt.bind(r.ts, r.day, r.anon, r.session, r.app, r.type, r.name, r.device, country, r.props)));
  }
  return new Response(null, { status: 204, headers: { 'access-control-allow-origin': origin } });
}

const clip = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

export function parseBoardRequest(body) {
  const board = clip(body?.board, 80);
  if (!board) return null;
  return {
    board, mcu: clip(body.mcu, 40), target: clip(body.target, 60), link: clip(body.link, 200),
    notes: clip(body.notes, 1000), tester: body.tester === true ? 1 : 0, app: clip(body.app, 40),
  };
}

async function boardRequest(req, env) {
  const origin = req.headers.get('origin') || '';
  if (!allowed(origin, env)) return new Response('forbidden', { status: 403 });
  const text = await req.text();
  if (text.length > 4096) return new Response('too large', { status: 413 });
  let r;
  try { r = parseBoardRequest(JSON.parse(text)); } catch {}
  if (!r) return new Response('bad request', { status: 400, headers: { 'access-control-allow-origin': origin } });
  await env.DB.prepare('INSERT INTO board_requests (ts, board, mcu, target, link, notes, tester, app, country) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(Date.now(), r.board, r.mcu, r.target, r.link, r.notes, r.tester, r.app, req.cf?.country || null).run();
  return new Response(null, { status: 204, headers: { 'access-control-allow-origin': origin } });
}

export async function summary(db, days) {
  const since = new Date(Date.now() - days * 86400e3).toISOString().slice(0, 10);
  const all = (sql, ...args) => db.prepare(sql).bind(...args).all().then((r) => r.results);
  const one = (sql, ...args) => db.prepare(sql).bind(...args).first();
  const prop = (k) => `json_extract(props, '$.${k}')`;
  const top = (type, expr, count = 'COUNT(*)', limit = 25) =>
    all(`SELECT ${expr} AS k, ${count} AS n FROM events WHERE type = ? AND day >= ? AND k IS NOT NULL GROUP BY k HAVING n > 0 ORDER BY n DESC LIMIT ${limit}`, type, since);

  const [range, allTime, newUsers, avgLen, daily, tabs, boards, firmware, transports, flashes, browsers, os, countries, apps, ground, features, errors, fails] = await Promise.all([
    one(`SELECT COUNT(DISTINCT anon) AS users, COUNT(DISTINCT session) AS sessions, COUNT(DISTINCT device) AS devices, COUNT(*) AS events FROM events WHERE day >= ?`, since),
    one(`SELECT COUNT(DISTINCT anon) AS users, COUNT(DISTINCT session) AS sessions, COUNT(DISTINCT device) AS devices FROM events`),
    one(`SELECT COUNT(*) AS n FROM (SELECT anon FROM events GROUP BY anon HAVING MIN(day) >= ?)`, since),
    one(`SELECT ROUND(AVG(${prop('seconds')})) AS s FROM events WHERE type = 'session_end' AND day >= ?`, since),
    all(`SELECT day, COUNT(DISTINCT anon) AS users, COUNT(DISTINCT session) AS sessions, COUNT(DISTINCT device) AS devices FROM events WHERE day >= ? GROUP BY day ORDER BY day`, since),
    top('tab', 'name'),
    top('connect', prop('board'), 'COUNT(DISTINCT device)'),
    top('connect', prop('fw'), 'COUNT(DISTINCT device)'),
    top('connect', prop('via')),
    all(`SELECT name AS target, CASE WHEN ${prop('method')} LIKE 'fc%' THEN 'through FC' ELSE ${prop('method')} END AS via,
      SUM(type = 'flash_start') AS started, SUM(type = 'flash_cancel') AS cancelled,
      SUM(type = 'flash' AND ${prop('ok')} = 1) AS ok, SUM(type = 'flash' AND ${prop('ok')} = 0) AS failed
      FROM events WHERE type IN ('flash', 'flash_start', 'flash_cancel') AND day >= ? GROUP BY target, via ORDER BY COUNT(*) DESC`, since),
    top('session', prop('browser'), 'COUNT(DISTINCT anon)'),
    top('session', prop('os'), 'COUNT(DISTINCT anon)'),
    top('session', 'country', 'COUNT(DISTINCT anon)'),
    top('session', 'app', 'COUNT(DISTINCT anon)'),
    top('ground_connect', 'name', 'COUNT(DISTINCT anon)'),
    top('feature', 'name'),
    top('error', 'name', 'COUNT(*)', 15),
    top('connect_fail', 'name', 'COUNT(*)', 10),
  ]);
  const boardsWanted = await all(`SELECT board AS k, COUNT(*) AS n, SUM(tester) AS testers FROM board_requests GROUP BY lower(board) ORDER BY n DESC LIMIT 30`);
  const recentRequests = await all(`SELECT ts, board, mcu, target, link, notes, tester, country FROM board_requests ORDER BY ts DESC LIMIT 25`);
  return { days, since, range, allTime, newUsers: newUsers?.n || 0, avgSessionS: avgLen?.s || 0, daily, tabs, boards, firmware, transports, flashes, browsers, os, countries, apps, ground, features, errors, fails, boardsWanted, recentRequests };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'POST' && url.pathname === '/e') return ingest(req, env);
    if (req.method === 'POST' && url.pathname === '/board-request') return boardRequest(req, env);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/api/summary')) {
      if (!authorized(req, env, url)) return new Response('Add ?key=… to the URL', { status: 401 });
      if (url.pathname === '/') return new Response(dashboard(), { headers: { 'content-type': 'text/html; charset=utf-8' } });
      const days = Math.min(3650, Math.max(1, Number(url.searchParams.get('days')) || 30));
      return Response.json(await summary(env.DB, days), { headers: { 'cache-control': 'no-store' } });
    }
    return new Response('not found', { status: 404 });
  },

  async scheduled(_ev, env) {
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86400e3).toISOString().slice(0, 10);
    await env.DB.prepare('DELETE FROM events WHERE day < ?').bind(cutoff).run();
  },
};
