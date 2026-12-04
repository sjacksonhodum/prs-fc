// The generic firmware (one per MCU) and its board config, through MSP.
//   make -C firmware/test/host generic
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const { FrameParser, DIR_ERROR, decodeJSON, decodeText } = await import(path.join(here, '../../../web/src/shared/msp.js'));
const out = execFileSync(path.join(here, 'msp_generic_test'), { encoding: 'utf8' });
const replies = {};
for (const line of out.trim().split('\n')) {
  const [label, hex = ''] = line.split(' ');
  if (!label.startsWith('g_')) continue;
  const frames = [];
  new FrameParser((f) => frames.push(f)).push(Uint8Array.from((hex.match(/../g) || []).map((x) => parseInt(x, 16))));
  replies[label] = frames[0];
}
const json = (k) => decodeJSON(replies[k].payload);

const info = json('g_info');
assert.equal(info.board, 'GENERIC_F405');
assert.equal(info.generic, true);
assert.equal(info.boardConfigured, false);
assert.ok(info.writableKeys.board.includes('pins'));
const p0 = json('g_config').board.pins;
assert.deepEqual([p0.editable, p0.configured, p0.imuCs, p0.uarts.length], [true, false, null, 0], 'starts with no pins');

assert.equal(replies.g_bad.dir, DIR_ERROR);
assert.match(decodeText(replies.g_bad.payload), /IMU needs SCK, MISO, MOSI and CS/);
assert.deepEqual(json('g_set'), { ok: true, reboot: true }, 'new pins apply after a reboot');
const p1 = json('g_config2').board.pins;
assert.equal(p1.id, 'TEST_F405', 'target ids are upper case');
assert.deepEqual([p1.imuCs, p1.imuAlign, p1.baroType, p1.flashCs, p1.beeperInverted, p1.gpsUart], ['PA4', 4, 'BMP280', 'PB3', true, 6]);
assert.deepEqual(p1.uarts, [{ id: 1, rx: 'PA10', tx: 'PA9' }, { id: 3, rx: 'PB11', tx: 'PB10' }, { id: 6, rx: 'PC7', tx: 'PC6' }]);
assert.deepEqual(p1.pads, [{ name: 'M1', pin: 'PB0' }, { name: 'LED', pin: 'PA8' }]);

const info2 = json('g_info2');
assert.deepEqual([info2.boardConfigured, info2.boardLabel, info2.target], [true, 'Test F405', 'TEST_F405']);
const uarts = json('g_ports').ports.uarts;
assert.deepEqual(uarts.map((u) => [u.id, u.function]), [[1, 'lora'], [3, 'none'], [6, 'gps']], 'UARTs from the board config; the radio link takes the first free one, GPS its own');
console.log('  ok  generic build: starts unconfigured, takes a board config, rejects incomplete buses, uses the new UARTs after a reboot');
