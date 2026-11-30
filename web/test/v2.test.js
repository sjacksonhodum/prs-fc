import test from 'node:test';
import assert from 'node:assert/strict';
import { lintConfig } from '../src/core/issues.js';
import { makeDefaults } from '../src/shared/defaults.js';
import { FcSim } from '../src/sim/fc-sim.js';
import { PHASE } from '../src/shared/constants.js';

test('default config has no setup errors', () => {
  const errs = lintConfig(makeDefaults('FOXEER_H743')).filter((i) => i.level === 'error');
  assert.deepEqual(errs.map((e) => e.title), []);
});

test('lint catches pin conflicts, missing LoRa UART and offers a fix', () => {
  const c = makeDefaults();
  c.servos.outputs[0].enabled = true;   // servos are off by default
  c.servos.outputs[0].pin = c.power.rails[0].pin;
  c.telemetry.lora.enabled = true;
  for (const u of c.ports.uarts) if (u.function === 'lora') u.function = 'none';
  const issues = lintConfig(c);
  assert.ok(issues.some((i) => i.id === `pin-${c.power.rails[0].pin}`));
  const lora = issues.find((i) => i.id === 'lora-uart');
  assert.ok(lora?.fix);
  const fake = { config: c, set(path, v) { const k = path.split('.'); let o = c; while (k.length > 1) o = o[k.shift()]; o[k[0]] = v; } };
  lora.fix.apply(fake);
  assert.ok(!lintConfig(c).some((i) => i.id === 'lora-uart'));
});

test('OSD profile follows flight phase; trigger override holds until arm', () => {
  const sim = new FcSim({ seedLogs: false });
  for (let i = 0; i < 100; i++) sim.tick(10);
  assert.equal(sim.osdProfile, 0, 'pad profile on the ground');
  sim.command({ cmd: 'arm' });
  sim.simControl({ action: 'launch' });
  for (let i = 0; i < 300 && sim.phase < PHASE.BOOST; i++) sim.tick(10);
  sim.tick(10);
  assert.equal(sim.osdProfile, 1, 'flight profile in boost');
  for (let i = 0; i < 4000 && sim.phase < PHASE.DROGUE; i++) sim.tick(10);
  sim.tick(10);
  assert.equal(sim.osdProfile, 2, 'recovery profile under drogue');
  sim.command({ cmd: 'osd_profile', profile: 0 });
  sim.tick(10);
  assert.equal(sim.osdProfile, 0, 'override');
});

test('pyro dry run: announces at the right time, never deploys', () => {
  const sim = new FcSim({ seedLogs: false });
  sim.config.recovery.dryRun = true;
  for (let i = 0; i < 1000; i++) sim.tick(10);
  sim.command({ cmd: 'arm' });
  sim.simControl({ action: 'launch' });
  for (let i = 0; i < 4000 && sim.phase < PHASE.APOGEE; i++) sim.tick(10);
  for (let i = 0; i < 50; i++) sim.tick(10);
  assert.equal(sim.rocket.chute.drogue, null, 'no chute deployed');
  assert.equal(sim.pyro.cont & 1, 1, 'e-match still intact');
  assert.ok(sim.pyro.fired & 1, 'channel marked as handled');
});
