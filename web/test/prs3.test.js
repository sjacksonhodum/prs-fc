// Foxeer H743 firmware (ProjectRocketship-3) wire formats. The hex vectors come
// from the firmware's own C++ encoders (firmware/test/host/proto_tool gen and
// lib/RocketCore/src/logrec.h), so these tests pin the web decoder to the
// bytes the board really sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeCustom, customToFields, buildCommandFrame, logrecToPrslog, isLogrecDump, parseAnyLog, phaseOf } from '../src/shared/prs3.js';
import { CrsfStream, crsfToFields } from '../src/shared/groundlink.js';
import { crc8 } from '../src/shared/msp.js';
import { PHASE, FLAG } from '../src/shared/constants.js';

const bytes = (hex) => new Uint8Array(hex.match(/../g).map((x) => parseInt(x, 16)));
const FAST = 'c82f8046c800286bee052381445702002aff24fa02007f3ec7cf0100204e9b4801005a2324402cfc9f1b61e40100ffff73';
const STATUS = 'c83a80530940e2010002756216797035b7dd270000d204aa6911030844570200da078c2300fe960041012aa1570302b001330000d2496b8e00cf0722';
const EVENT = 'c822804503090300000205d6ffffff41504f47454520313533344d20542b31342e32536e';

test('ELRS fast frame decodes like the C++ encoder wrote it', () => {
  const f = bytes(FAST);
  const m = decodeCustom(f.subarray(3, f[1] + 1));
  assert.equal(m.type, 'fast');
  assert.equal(m.seq, 200);
  assert.equal(m.tMs, 4000000000);
  assert.equal(m.state, 5);
  assert.equal(m.flags, 0x8123);
  assert.equal(m.alt, 1534.12);
  assert.equal(m.vel, -21.4);
  assert.deepEqual(m.acc, [-1.5, 0.002, 15.999]);
  assert.deepEqual(m.gyro, [-1234.5, 0.1, 2000]);
  assert.equal(m.pressure, 84123);
  assert.equal(m.tilt, 90.5);
  assert.equal(m.vbat, 16.42);
  assert.equal(m.vacc, -0.98);
  assert.deepEqual(m.q, [0.7071, -0.7071, 0.0001, -0.0001]);
  const fields = customToFields(m);
  assert.equal(fields.phase, PHASE.DROGUE, 'DESCENT shows as the first descent phase');
  assert.equal(fields.flags & FLAG.ARMED, FLAG.ARMED);
  assert.equal(fields.flags & FLAG.SIM, FLAG.SIM);
});

test('ELRS status and event frames decode', () => {
  const s = bytes(STATUS);
  const st = decodeCustom(s.subarray(3, s[1] + 1));
  assert.equal(st.type, 'status');
  assert.equal(st.lat, 37.5551234);
  assert.equal(st.lon, -122.1234567);
  assert.equal(st.gpsAlt, 1020.5);
  assert.equal(st.sats, 17);
  assert.equal(st.fixType, 3);
  assert.equal(st.maxAlt, 1534.12);
  assert.equal(st.rssi, -95);
  assert.equal(st.lq, 87);
  assert.equal(st.padDist, 432);
  assert.equal(st.gpsUnix, 1800000000);
  assert.equal(st.flightTime, 199.9);

  const e = bytes(EVENT);
  const ev = decodeCustom(e.subarray(3, e[1] + 1));
  assert.equal(ev.type, 'event');
  assert.equal(ev.codeName, 'apogee');
  assert.equal(ev.value, -42);
  assert.equal(ev.text, 'APOGEE 1534M T+14.2S');
});

test('CRSF stream from the radio bridge yields ground-station fields', () => {
  const out = [];
  const s = new CrsfStream((f) => out.push(crsfToFields(f)));
  s.push(new Uint8Array([0x00, 0x13, ...bytes(FAST), ...bytes(STATUS).subarray(0, 10)]));
  s.push(bytes(STATUS).subarray(10));
  s.push(bytes(EVENT));
  assert.equal(out.length, 3);
  assert.equal(out[0].alt, 1534.12);
  assert.equal(out[1].lat, 37.5551234);
  assert.equal(out[2].event.text, 'APOGEE 1534M T+14.2S');
  // a corrupted custom frame is rejected
  const bad = bytes(FAST);
  bad[10] ^= 0xff;
  assert.equal(crsfToFields(bad), null);
});

test('uplink command frame matches the firmware builder byte for byte', () => {
  // proto::buildCommandFrame({CMD_FINDME, key 0, arg 1, seq 7})
  const f = buildCommandFrame({ cmd: 5, arg: 1, seq: 7 });
  assert.equal([...f].map((b) => b.toString(16).padStart(2, '0')).join(''), 'c8107cc8ea3708fa0500000100000007f19c');
});

test('flight states map onto configurator phases', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(phaseOf), [PHASE.SAFE, PHASE.SAFE, PHASE.PAD, PHASE.BOOST, PHASE.COAST, PHASE.DROGUE, PHASE.LANDED]);
});

test('raw flash log converts to a plottable PRS log', () => {
  const recs = [
    '03000a000000010007000101cd8b010000000000424f4f5400000000000000000000000000000000000000000000000000000000000000000000000000004314',
    '01018813000003200139300000ccffd885010066080a00ecff94110f00e7ff8403102700000000000002756216797035b72a000c244096005e0103ba63009982',
    '0202ec1300000300031c0000004c41554e43482120322e3847000000000000000000000000000000000000000000000000000000000000000000000000009eec',
  ];
  const dump = new Uint8Array(64 * 5).fill(0xff);
  recs.forEach((h, i) => dump.set(bytes(h), i * 64));
  assert.ok(isLogrecDump(dump));
  const log = parseAnyLog(dump);
  assert.equal(log.time.length, 1);
  assert.equal(log.time[0], 5000);
  assert.ok(Math.abs(log.columns.alt[0] - 123.45) < 1e-3);
  assert.ok(Math.abs(log.columns.vspeed[0] + 5.2) < 1e-4);
  assert.ok(Math.abs(log.columns.acc_z[0] - 4.5) < 1e-4);
  assert.equal(log.columns.lat[0], 37.5551234);
  assert.equal(log.columns.sats[0], 12);
  assert.equal(log.columns.phase[0], PHASE.BOOST);
  assert.equal(log.columns.flags[0] & FLAG.ARMED, FLAG.ARMED);
  assert.deepEqual(log.events.map((e) => e.text), ['SESSION BOOT (boot #7)', 'LAUNCH! 2.8G']);
  assert.deepEqual(log.phases, [{ t: 5000, phase: PHASE.BOOST }]);

  // a record with a bad CRC is skipped, the rest still parses
  const broken = dump.slice();
  broken[64 + 10] ^= 0xff;
  const log2 = parseAnyLog(broken);
  assert.equal(log2.time.length, 0);
  assert.equal(log2.header.badRecords, 1);
  assert.equal(log2.events.length, 2);
  assert.equal(logrecToPrslog(new Uint8Array(0)).length > 0, true);
});

test('system records (rails, recording, CPU, temperatures) are held onto the samples', () => {
  const recs = [
    '03000a000000010007000101cd8b010000000000424f4f5400000000000000000000000000000000000000000000000000000000000000000000000000004314',
    // logrec::encodeSystem: t 5100, rails CH1+CH3, recording + air unit, cpu 37, MCU 42.15 C, IMU temp unknown
    '0403ec13000005032577100080e60340e2010000fd0c00000000000000000000000000000000000000000000000000000000000000000000000000000000df7f',
    '01018813000003200139300000ccffd885010066080a00ecff94110f00e7ff8403102700000000000002756216797035b72a000c244096005e0103ba63009982',
    // t 5200: CH2 switched on, IMU 31.50 C
    '04045014000007032577104e0ce60340e2010000fd0c000000000000000000000000000000000000000000000000000000000000000000000000000000000fab',
  ];
  const dump = new Uint8Array(64 * 5).fill(0xff);
  recs.forEach((h, i) => dump.set(bytes(h), i * 64));
  const log = parseAnyLog(dump);
  assert.equal(log.time.length, 1);
  assert.equal(log.columns.recording[0], 1);
  assert.equal(log.columns.air_unit[0], 1);
  assert.deepEqual([1, 2, 3, 4, 5].map((c) => log.columns[`rail_${c}`][0]), [1, 0, 1, 0, 0]);
  assert.equal(log.columns.cpu[0], 37);
  assert.ok(Math.abs(log.columns.mcu_temp[0] - 42.15) < 1e-3);
  assert.ok(Math.abs(log.columns.imu_temp[0] - 31.5) < 1e-3);   // seeded from the first valid reading
  assert.equal(log.columns.imu_hz[0], 998);
  assert.ok(log.events.some((e) => e.text === 'OUTPUT 2 ON'));
  // logs from older firmware (no system records) keep the old columns
  assert.equal(parseAnyLog(dump.map((b, i) => (i >= 64 && i < 128) || i >= 192 ? 0xff : b)).columns.cpu, undefined);
});

test('status frame io byte: recording + power board outputs', () => {
  const old = bytes(STATUS);
  const body = [...old.subarray(2, old.length - 1), 0x0b];   // type + payload + io (rec, CH1, CH3)
  let c = 0;
  for (const b of body) c = crc8(c, b);
  const f = new Uint8Array([0xc8, body.length + 1, ...body, c]);
  const m = decodeCustom(f.subarray(3, f[1] + 1));
  assert.equal(m.io, 0x0b);
  const fields = customToFields(m);
  assert.equal(fields.recording, true);
  assert.deepEqual(fields.outputs, [true, false, true, false, false]);
  // the older 56-byte frame still decodes, without the new fields
  const legacy = customToFields(decodeCustom(old.subarray(3, old[1] + 1)));
  assert.equal(legacy.recording, undefined);
  assert.equal(legacy.lat, 37.5551234);
});

test('2-byte CRSF baro frame from the Foxeer firmware decodes (it used to throw and drop the ELRS link)', () => {
  // link.cpp S_BARO: decimetres + 10000, no vertical speed. 0x2715 = 10005 -> 0.5 m
  const out = [];
  const s = new CrsfStream((f) => out.push(crsfToFields(f)));
  const payload = [0x27, 0x15];
  let c = crc8(0, 0x09);
  for (const b of payload) c = crc8(c, b);
  s.push(new Uint8Array([0xc8, 0x04, 0x09, ...payload, c]));
  s.push(bytes(FAST));
  assert.equal(out.length, 2, 'the stream keeps going after the baro frame');
  assert.equal(out[0].alt, 0.5);
  assert.equal(out[0].vspeed, undefined);
  assert.equal(out[1].alt, 1534.12);
});
