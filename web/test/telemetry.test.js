import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLora, decodeLora, loraPacketSize, loraAirtimeMs } from '../src/shared/lora.js';
import { FcSim } from '../src/sim/fc-sim.js';
import { OSD_SAMPLE } from '../src/shared/osd.js';
import { makeDefaults } from '../src/shared/defaults.js';

const t = { ...OSD_SAMPLE, gpsAlt: 1502, course: 87.5, gyro: [0, 0, 0], current: 1.24, mah: 182 };

test('LoRa packet size, roundtrip and airtime', () => {
  const cfg = { callsign: 'KD2ABC', fields: { alt: true, vspeed: true, maxAlt: false, gps: true, vbat: true, rails: false, pyro: true, tFlight: false } };
  const p = buildLora(cfg, t, 7);
  assert.equal(p.length, loraPacketSize(cfg));
  const d = decodeLora(p);
  assert.ok(d.crcOk);
  const v = Object.fromEntries(d.values.map(([k, x]) => [k, String(x)]));
  assert.equal(v.Callsign, 'KD2ABC');
  assert.equal(v.Altitude, '312');
  assert.equal(v['Vertical speed'], '48.2');
  assert.equal(v.Satellites, '14');
  // SF9 / 125 kHz / 4:5, 23 bytes: (8 + 4.25) + 38 symbols of 4.096 ms = 205.8 ms
  assert.equal(loraAirtimeMs({ sf: 9, bwKHz: 125, cr: 5 }, 23).toFixed(1), '205.8');
  // SF12 / 125 kHz enables low-data-rate optimisation: 10 bytes = 991.2 ms
  assert.equal(loraAirtimeMs({ sf: 12, bwKHz: 125, cr: 5 }, 10).toFixed(1), '991.2');
});

test('sim sends MAVLink and moves an event servo at apogee', () => {
  const cfg = makeDefaults();
  cfg.ports.uarts.find((u) => u.function === 'lora').function = 'mavlink';
  cfg.servos.outputs[0].enabled = true;  // servos are off by default
  const sim = new FcSim({ seedLogs: false, config: cfg });
  for (let i = 0; i < 1000; i++) sim.tick(10);
  assert.equal(sim.servo.out[0], 1000, 'latch closed before flight');
  sim.command({ cmd: 'arm' });
  sim.simControl({ action: 'launch' });
  for (let i = 0; i < 3000 && sim.phase < 4; i++) sim.tick(10);
  sim.tick(10);
  assert.equal(sim.servo.out[0], 2000, 'latch opened at apogee');
  assert.ok(['heartbeat', 'attitude', 'global_position_int', 'gps_raw_int', 'statustext'].filter((k) => sim.downlink.link.frames[k]).length >= 4, 'MAVLink messages sent');
  assert.equal(sim.command({ cmd: 'servo_test', id: 2, us: 1200 }).ok, false, 'no servo test while armed');
});
