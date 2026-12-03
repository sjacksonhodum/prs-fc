import test from 'node:test';
import assert from 'node:assert/strict';
import { encode, MavParser, MSGS, payloadLength } from '../src/shared/mavlink.js';

const hex = (u8) => Buffer.from(u8).toString('hex');
const unhex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
// Reference frames from pymavlink 2.4 (same vectors as firmware/test/host/test_core.cpp).
const V = {
  hb: 'fd0900000701010000000300000009008104035c10',
  gps: 'fd1e000008010118000015cd5b070000000002756216797035b7393000007800c800dc052823030bd005',
  att: 'fd1c00000901011e000088130000cdcccc3dcdcc4cbe0000c03f0ad7233c0ad7a33c8fc2f5bca917',
  txt: 'fd0d00000a0101fd00000641504f47454520313136334dcb8f',
  cmd: 'fd20000003ffbe4c00000000803f00000000000000000000000000000000000000000000000090010101ac91',
  rco: 'fd12000004ffbe460000dc05dc05e803dc056c074c04000000000101bb01',
  radioV1: 'fe090533446d00000200b4aa50281ef034',
};

test('encodes byte-identical to pymavlink', () => {
  const opt = (seq) => ({ seq, sys: 1, comp: 1 });
  assert.equal(hex(encode('HEARTBEAT', { custom_mode: 3, type: 9, autopilot: 0, base_mode: 129, system_status: 4, mavlink_version: 3 }, opt(7))), V.hb);
  assert.equal(hex(encode('GPS_RAW_INT', { time_usec: 123456789, fix_type: 3, lat: 375551234, lon: -1221234567, alt: 12345, eph: 120, epv: 200, vel: 1500, cog: 9000, satellites_visible: 11 }, opt(8))), V.gps);
  assert.equal(hex(encode('ATTITUDE', { time_boot_ms: 5000, roll: 0.1, pitch: -0.2, yaw: 1.5, rollspeed: 0.01, pitchspeed: 0.02, yawspeed: -0.03 }, opt(9))), V.att);
  assert.equal(hex(encode('STATUSTEXT', { severity: 6, text: 'APOGEE 1163M' }, opt(10))), V.txt);
  assert.equal(hex(encode('COMMAND_LONG', { target_system: 1, target_component: 1, command: 400, param1: 1 }, { seq: 3, sys: 255, comp: 190 })), V.cmd);
});

test('decodes v1 and v2, rejects bad CRCs, resyncs after noise', () => {
  const got = [];
  const p = new MavParser((m) => got.push(m));
  p.push(unhex(V.gps));
  p.push(unhex(V.radioV1));
  p.push(unhex(V.rco));
  p.push(unhex(`0055aa${V.txt}`));
  const bad = unhex(V.hb);
  bad[bad.length - 1] ^= 1;
  p.push(bad);
  assert.deepEqual(got.map((m) => m.name), ['GPS_RAW_INT', 'RADIO_STATUS', 'RC_CHANNELS_OVERRIDE', 'STATUSTEXT']);
  assert.equal(p.errors, 1);
  const g = got[0].fields;
  assert.deepEqual([g.lat, g.lon, g.alt, g.satellites_visible, g.fix_type, g.h_acc], [375551234, -1221234567, 12345, 11, 3, 0]);
  assert.equal(got[1].v2, false);
  assert.deepEqual([got[1].fields.rssi, got[1].fields.txbuf, got[1].sysid], [180, 80, 51]);
  assert.equal(got[2].fields.chan5_raw, 1900);
  assert.equal(got[3].fields.text, 'APOGEE 1163M');
});

test('message table is complete', () => {
  for (const [id, m] of Object.entries(MSGS)) {
    assert.ok(m.crcExtra >= 0 && m.crcExtra <= 255, m.name);
    assert.ok(payloadLength(m) > 0 && payloadLength(m) <= 255, m.name);
    assert.equal(typeof +id, 'number');
  }
  assert.equal(payloadLength(MSGS[20]), 20, 'PARAM_REQUEST_READ');
  assert.equal(payloadLength(MSGS[22]), 25, 'PARAM_VALUE');
});
