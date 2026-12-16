import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { parseBatch, summary } from '../src/index.js';

// Minimal D1 stand-in over node:sqlite.
function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const prep = (sql) => {
    const s = { args: [] };
    s.bind = (...a) => ({ ...s, args: a });
    s.all = async function () { return { results: db.prepare(sql).all(...this.args) }; };
    s.first = async function () { return db.prepare(sql).get(...this.args) ?? null; };
    s.run = async function () { return db.prepare(sql).run(...this.args); };
    return s;
  };
  return { prepare: prep, batch: async (list) => Promise.all(list.map((s) => s.run())), raw: db };
}

const env = () => ({ DB: d1(), ALLOWED_ORIGINS: 'https://example.github.io', STATS_KEY: 'k' });
const post = (e, body, origin = 'https://example.github.io') =>
  worker.fetch(new Request('https://stats.test/e', { method: 'POST', headers: { origin, 'content-type': 'text/plain' }, body: JSON.stringify(body) }), e);
const batch = (anon, session, events) => ({ anon, session, app: '1.0', events });

test('parseBatch rejects bad ids and unknown types', () => {
  assert.equal(parseBatch({ anon: 'x', session: 'abcdefgh', events: [] }), null);
  const rows = parseBatch(batch('abcdefgh12', 'sess0001', [{ t: 'tab', n: 'osd' }, { t: 'hack' }, { t: 'connect', d: 'NOTHEX', p: { board: 'X' } }]));
  assert.equal(rows.length, 2);
  assert.equal(rows[1].device, null);
});

test('ingest checks origin, then summary counts users, sessions and boards', async () => {
  const e = env();
  assert.equal((await post(e, batch('user000001', 'sess0001', []), 'https://evil.example')).status, 403);
  const dev = 'a1b2c3d4e5f60718';
  assert.equal((await post(e, batch('user000001', 'sess0001', [
    { t: 'session', p: { browser: 'Chrome 140', os: 'macOS' } },
    { t: 'tab', n: 'osd' }, { t: 'tab', n: 'logs' }, { t: 'tab', n: 'osd' },
    { t: 'connect', d: dev, p: { board: 'FOXEER_H743', fw: 'PRS3 abc', via: 'usb' } },
    { t: 'flash', n: 'fc', p: { method: 'dfu', ok: true } },
  ]))).status, 204);
  await post(e, batch('user000001', 'sess0002', [{ t: 'session', p: { browser: 'Chrome 140', os: 'macOS' } }, { t: 'connect', d: dev, p: { board: 'FOXEER_H743', fw: 'PRS3 abc', via: 'usb' } }]));
  await post(e, batch('user000002', 'sess0003', [{ t: 'session', p: { browser: 'Edge 140', os: 'Windows' } }, { t: 'session_end', p: { seconds: 120 } }]));

  const s = await summary(e.DB, 30);
  assert.deepEqual({ ...s.range }, { users: 2, sessions: 3, devices: 1, events: 10 });
  assert.equal(s.newUsers, 2);
  assert.equal(s.avgSessionS, 120);
  assert.deepEqual({ ...s.tabs[0] }, { k: 'osd', n: 2 });
  assert.deepEqual({ ...s.boards[0] }, { k: 'FOXEER_H743', n: 1 });
  assert.deepEqual({ ...s.flashes[0] }, { target: 'fc', via: 'dfu', started: 0, cancelled: 0, ok: 1, failed: 0 });
});

test('flash attempts count starts, cancels and results per target', async () => {
  const e = env();
  await post(e, batch('user000001', 'sess0001', [
    { t: 'flash_start', n: 'fc', p: { method: 'dfu' } }, { t: 'flash_cancel', n: 'fc', p: { method: 'dfu' } },
    { t: 'flash_start', n: 'fc', p: { method: 'dfu' } }, { t: 'flash', n: 'fc', p: { method: 'dfu', ok: false } },
    { t: 'flash_start', n: 'fc', p: { method: 'dfu' } }, { t: 'flash', n: 'fc', p: { method: 'dfu', ok: true } },
    { t: 'flash_start', n: 'rocket', p: { method: 'fc' } }, { t: 'flash', n: 'rocket', p: { method: 'fc-bridge', ok: true } },
  ]));
  const rows = (await summary(e.DB, 30)).flashes.map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { target: 'fc', via: 'dfu', started: 3, cancelled: 1, ok: 1, failed: 1 },
    { target: 'rocket', via: 'through FC', started: 1, cancelled: 0, ok: 1, failed: 0 },
  ]);
});

test('dashboard and summary need the key', async () => {
  const e = env();
  assert.equal((await worker.fetch(new Request('https://stats.test/'), e)).status, 401);
  assert.equal((await worker.fetch(new Request('https://stats.test/?key=k'), e)).status, 200);
  const r = await worker.fetch(new Request('https://stats.test/api/summary?key=k&days=7'), e);
  assert.equal((await r.json()).days, 7);
});

test('board requests are stored and summarised', async () => {
  const e = env();
  const send = (body, origin = 'https://example.github.io') =>
    worker.fetch(new Request('https://stats.test/board-request', { method: 'POST', headers: { origin }, body: JSON.stringify(body) }), e);
  assert.equal((await send({ board: '' })).status, 400);
  assert.equal((await send({ board: 'X' }, 'https://evil.example')).status, 403);
  assert.equal((await send({ board: 'SpeedyBee F405 V4', mcu: 'STM32F405 / F411', tester: true })).status, 204);
  assert.equal((await send({ board: 'speedybee f405 v4' })).status, 204);
  const s = await summary(e.DB, 30);
  assert.equal(s.boardsWanted[0].n, 2);
  assert.equal(s.boardsWanted[0].testers, 1);
  assert.equal(s.recentRequests.length, 2);
});
