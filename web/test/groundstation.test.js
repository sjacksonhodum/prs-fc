import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReceiverLine, loraToFields, crsfToFields, CrsfStream } from '../src/shared/groundlink.js';
import { buildLora, encodeCommand, decodeCommand, GS_COMMANDS } from '../src/shared/lora.js';
import { buildCrsf } from '../src/shared/crsf.js';
import { resolve, compact, overlaps, findSpot, clampItem } from '../src/shared/gridlayout.js';
import { OSD_SAMPLE } from '../src/shared/osd.js';
import { FLAG } from '../src/shared/constants.js';

const t = { ...OSD_SAMPLE, gpsAlt: 1500, course: 10, gyro: [0, 0, 0], phase: 3, flags: FLAG.ARMED | FLAG.RECORDING };
const cfg = { callsign: '', fields: { alt: true, vspeed: true, maxAlt: true, gps: true, vbat: true, rails: true, pyro: true, tFlight: true } };

test('receiver lines: v2 bare hex, PRS with RSSI, comments', () => {
  const pkt = buildLora(cfg, t, 3);
  const hex = [...pkt].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
  const a = parseReceiverLine(hex);
  assert.deepEqual([...a.bytes], [...pkt]);
  assert.equal(a.rssi, null);
  const b = parseReceiverLine(`PRS -91 7.5 ${hex}`);
  assert.equal(b.rssi, -91);
  assert.equal(b.snr, 7.5);
  assert.equal(parseReceiverLine('# Radio OK').comment, 'Radio OK');
});

test('LoRa packet -> ground station fields', () => {
  const f = loraToFields(buildLora(cfg, t, 9));
  assert.ok(f.crcOk);
  assert.equal(f.alt, 312);
  assert.equal(f.phase, 3);
  assert.equal(f.flags & FLAG.RECORDING, FLAG.RECORDING);
  assert.equal(f.sats, 14);
  assert.ok(Math.abs(f.lat - t.lat) < 1e-6);
});

test('CRSF stream with junk and split frames -> fields', () => {
  const got = [];
  const s = new CrsfStream((f) => got.push(crsfToFields(f)));
  const a = buildCrsf('baro', t);
  const b = buildCrsf('flightmode', t);
  s.push(Uint8Array.of(0x00, 0x13, 0x37)); // junk
  s.push(a.subarray(0, 3));
  s.push(a.subarray(3));
  s.push(b);
  assert.equal(got.length, 2);
  assert.equal(got[0].alt, 312.4);
  assert.equal(got[1].phase, 3);
  assert.equal(got[1].armed, true);
});

test('uplink command roundtrip; never arm or pyro', () => {
  const p = encodeCommand(9, 2, 17, 42);
  const d = decodeCommand(p);
  assert.equal(d.cmd.key, 'osd');
  assert.equal(d.arg, 2);
  assert.equal(d.seq, 17);
  assert.equal(d.key, 42);
  p[3] ^= 1;
  assert.equal(decodeCommand(p), null, 'tampered packet rejected');
  // The 'K' packet set (old ground receiver, sim) can never arm or fire. The
  // Foxeer firmware's radio command set has Arm = "launch ready" (recording,
  // no pyro); it is never in the K set and decodeCommand refuses it.
  for (const c of GS_COMMANDS.filter((x) => x.lora !== false)) assert.ok(!/arm|pyro|fire/i.test(c.key) || c.key === 'ping', `${c.key} must not arm or fire`);
  assert.equal(decodeCommand(encodeCommand(15, 1, 3, 42)), null, 'arm id is not a K command');
  assert.ok(GS_COMMANDS.every((c) => !/pyro|fire/i.test(c.key)), 'no command fires pyro on any link');
});

test('grid: resolve never overlaps and compacts', () => {
  let items = [
    { i: 'a', x: 0, y: 0, w: 6, h: 3 }, { i: 'b', x: 6, y: 0, w: 6, h: 3 },
    { i: 'c', x: 0, y: 3, w: 12, h: 2 }, { i: 'd', x: 0, y: 5, w: 4, h: 4 },
  ];
  for (let k = 0; k < 200; k++) {
    const id = 'abcd'[k % 4];
    const it = items.find((x) => x.i === id);
    const moved = clampItem({ ...it, x: (k * 7) % 12, y: (k * 3) % 9, w: 2 + (k % 6), h: 1 + (k % 4) }, { w: 2, h: 1 });
    items = resolve(items.map((x) => (x.i === id ? moved : x)), id);
    assert.ok(!overlaps(items), `overlap after move ${k}`);
  }
  const c = compact([{ i: 'z', x: 0, y: 9, w: 4, h: 2 }]);
  assert.equal(c[0].y, 0, 'compacts upward');
  assert.deepEqual(findSpot([{ i: 'a', x: 0, y: 0, w: 12, h: 2 }], 4, 2), { x: 0, y: 2 });
});
