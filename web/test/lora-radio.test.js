// PRS LoRa radios (lora/): the ground radio's USB lines, the settings console
// and the flasher's image handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReceiverLine, CrsfStream, crsfToFields } from '../src/shared/groundlink.js';
import { parseCfg, cfgLine, espImageLayout, radioEstimate, RADIO_PRESETS } from '../src/flasher/esp.js';
import { buildCommandFrame } from '../src/shared/prs3.js';
import { GS_COMMANDS } from '../src/shared/lora.js';

// Real frames from the C++ encoder (see prs3.test.js)
const FAST = 'c82f8046c800286bee052381445702002aff24fa02007f3ec7cf0100204e9b4801005a2324402cfc9f1b61e40100ffff73';
const EVENT = 'c822804503090300000205d6ffffff41504f47454520313533344d20542b31342e32536e';

test('ground radio PRS line with several CRSF frames -> fields and events', () => {
  const hex = (FAST + EVENT).match(/../g).join(' ');
  const p = parseReceiverLine(`PRS -87 6.5 ${hex}`);
  assert.equal(p.rssi, -87);
  assert.equal(p.snr, 6.5);
  const out = [];
  new CrsfStream((f) => out.push(crsfToFields(f))).push(p.bytes);
  assert.equal(out.length, 2);
  assert.equal(out[0].alt, 1534.12);
  assert.equal(out[1].event.text, 'APOGEE 1534M T+14.2S');
  // STAT and comments are not packets
  assert.ok(parseReceiverLine('# PRS-LORA ground abc radio OK').comment);
});

test('settings console lines', () => {
  const c = parseCfg('# CFG f=915.000 sf=8 bw=500 cr=5 p=22 net=7 role=rocket fw=abc123');
  assert.deepEqual(c, { freqMHz: 915, sf: 8, bwKHz: 500, cr: 5, powerDbm: 22, net: 7, role: 'rocket', fw: 'abc123' });
  assert.equal(parseCfg('# CFG OK'), null);
  assert.equal(cfgLine({ freqMHz: 868.1, sf: 9, bwKHz: 250, cr: 5, powerDbm: 14, net: 3 }), 'CFG f=868.100 sf=9 bw=250 cr=5 p=14 net=3\n');
});

test('flasher: merged image at 0x0, plain app at 0x10000, junk refused', () => {
  const merged = new Uint8Array(0x20000);
  merged[0] = 0xe9;
  merged[0x8000] = 0xaa;
  merged[0x8001] = 0x50;
  assert.deepEqual(espImageLayout(merged), { address: 0, merged: true });
  const app = new Uint8Array(0x20000);
  app[0] = 0xe9;
  assert.deepEqual(espImageLayout(app), { address: 0x10000, merged: false });
  assert.throws(() => espImageLayout(new Uint8Array(0x20000)), /ESP32/);
});

test('radio presets: faster ones carry more data, slower ones reach further', () => {
  const e = RADIO_PRESETS.map((p) => radioEstimate({ ...p, cr: 5, powerDbm: 22, freqMHz: 915 }));
  for (let i = 1; i < e.length; i++) {
    assert.ok(e[i].bytesPerSec < e[i - 1].bytesPerSec);
    assert.ok(e[i].rangeKm > e[i - 1].rangeKm);
  }
  assert.ok(e[1].bytesPerSec > 700, 'balanced carries ~0.8 kB/s');
  assert.ok(e[1].fastHz > 10, 'balanced: > 10 flight updates per second');
});

test('every ground-station command has a radio command for the Foxeer firmware except sim-only ones', () => {
  const missing = GS_COMMANDS.filter((c) => !c.elrs).map((c) => c.key);
  assert.deepEqual(missing, ['vtx_pit', 'vtx_run', 'idle', 'wake', 'osd', 'leds_strobe']);
  // record start = proto::CMD_RECORD (10), arg 1
  const f = buildCommandFrame({ cmd: 10, arg: 1, seq: 5 });
  assert.equal(f[8], 10);
  assert.equal(f[11], 1);
});
