import test from 'node:test';
import assert from 'node:assert/strict';
import { needsOutputNames, needsSensorCheck, shortFrom, PDB_OUTPUTS } from '../src/ui/firstrun.js';

const rails = (names) => names.map((name, i) => ({ id: i + 1, name, short: '', pin: ['PB1', 'PC2', 'PE0', 'PB4', 'PB5'][i] }));

test('output-name popup: only with the power board, only while every output is unnamed', () => {
  assert.equal(needsOutputNames({ power: { pdb: true, rails: rails(['', '', '', '', '']) } }), true);
  assert.equal(needsOutputNames({ power: { pdb: true, rails: rails(['', ' ', '', '', '']) } }), true, 'blank-only names count as unnamed');
  assert.equal(needsOutputNames({ power: { pdb: true, rails: rails(['', '', 'DVR', '', '']) } }), false);
  assert.equal(needsOutputNames({ power: { pdb: false, rails: rails(['', '', '', '', '']) } }), false, 'not on boards without the power board');
  assert.equal(needsOutputNames({ power: { pdb: true, rails: [{ id: 1, name: '', short: 'VTX' }] } }), false, 'a short label alone counts as named');
  assert.equal(needsOutputNames(null), false);
});

test('sensor-check popup: once per board and firmware version', () => {
  const mem = new Map();
  const store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const info = { uid: 'abc', fw: '1.4.0' };
  assert.equal(needsSensorCheck(info, store), true, 'first connect');
  store.setItem('prs.sensorCheck', JSON.stringify({ abc: '1.4.0' }));
  assert.equal(needsSensorCheck(info, store), false, 'already done for this firmware');
  assert.equal(needsSensorCheck({ uid: 'abc', fw: '1.5.0' }, store), true, 'new firmware flashed');
  assert.equal(needsSensorCheck({ uid: 'other', fw: '1.4.0' }, store), true, 'another board');
  store.setItem('prs.sensorCheck', 'not json');
  assert.equal(needsSensorCheck(info, store), true);
});

test('short labels and connector map', () => {
  assert.equal(shortFrom('Nose cam'), 'NOSE');
  assert.equal(shortFrom('v-tx 2'), 'VTX2');
  assert.deepEqual(Object.values(PDB_OUTPUTS).map((o) => o.conn), ['J10', 'J20', 'J30', 'J40', 'J50']);
});
