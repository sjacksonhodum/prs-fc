import test from 'node:test';
import assert from 'node:assert/strict';
import { FcSim } from '../src/sim/fc-sim.js';
import { computeLeds } from '../src/shared/leds.js';
import { makeDefaults } from '../src/shared/defaults.js';
import { lintConfig } from '../src/core/issues.js';

const run = (sim, ms) => { for (let t = 0; t < ms; t += 10) sim.tick(10); };

function dvrSim() {
  const sim = new FcSim({ seedLogs: false });
  sim.config.recording.dvr.enabled = true;
  sim.config.recording.autoStart = 'none';
  return sim;
}

test('DVR: 1000 ms low pulse on record start, toggle on stop, 1200 ms minimum gap', () => {
  const sim = dvrSim();
  run(sim, 100);
  sim.startRecording('test');
  run(sim, 10); // the "DVR starts with recording" program presses on the next tick
  assert.equal(sim.dvr.believed, true);
  assert.ok(sim.dvr.pulseUntil > 0, 'pulse active');
  run(sim, 990);
  assert.ok(sim.dvr.pulseUntil > 0, 'still low at 990 ms');
  run(sim, 20);
  assert.equal(sim.dvr.pulseUntil, 0, 'released after 1000 ms');
  assert.equal(sim.dvr.actual, true, 'DVR toggled on release');
  // stop immediately: gap not over yet (1200 ms), so it queues
  sim.stopRecording('test');
  run(sim, 10);
  assert.equal(sim.dvr.pending, false, 'stop queued');
  run(sim, 200);
  assert.equal(sim.dvr.believed, false, 'stop pulse sent once the gap passed');
  run(sim, 1100);
  assert.equal(sim.dvr.actual, false);
});

test('DVR: status input catches a missed press and resyncs', () => {
  const sim = dvrSim();
  sim.config.recording.dvr.statusInput = 1; // input 1 is wired to the DVR REC LED in the sim
  run(sim, 100);
  sim.startRecording('test');
  sim.simControl({ action: 'dvr_glitch' }); // DVR misses the press
  run(sim, 2600);
  assert.equal(sim.dvr.actual, false, 'DVR is actually stopped after the missed press');
  run(sim, 1100);
  assert.equal(sim.dvr.actual, true, 'resync pulse brought the DVR back to recording');
});

test('GPIO output pulse and wait steps in a program', () => {
  const sim = new FcSim({ seedLogs: false });
  sim.config.io.outputs[0] = { ...sim.config.io.outputs[0], enabled: true, pin: 'PA3', pulseMs: 300 };
  sim.config.triggers = [{
    id: 99, enabled: true, name: 'test', once: false, event: { type: 'record_start', params: {} }, delayMs: 0,
    conditions: { phases: [], armed: 'any', all: [{ type: 'recording', params: { is: 'on' } }] },
    actions: [{ type: 'gpio', params: { output: 1, state: 'on' } }, { type: 'wait', params: { ms: 500 } }, { type: 'gpio', params: { output: 1, state: 'off' } }, { type: 'led', params: { target: 'all', effect: 'breathe', color: '#ff0000', seconds: 0 } }],
  }];
  run(sim, 50);
  sim.startRecording('t');
  run(sim, 20);
  assert.equal(sim.io.out[0], true, 'on right away');
  run(sim, 400);
  assert.equal(sim.io.out[0], true, 'still on during wait');
  run(sim, 200);
  assert.equal(sim.io.out[0], false, 'off after the wait step');
  assert.equal(sim.ledOverrides[0].effect, 'breathe');
  sim.setOutput(1, 'pulse');
  run(sim, 200);
  assert.equal(sim.io.out[0], true);
  run(sim, 200);
  assert.equal(sim.io.out[0], false, 'pulse ended after 300 ms');
});

test('pin_high event fires a program; pulse stretch makes 20 ms blips visible', () => {
  const sim = new FcSim({ seedLogs: false });
  Object.assign(sim.config.io.inputs[0], { enabled: true, pin: 'PD12' });   // off by default: M1-M4 are the power board's
  sim.config.triggers = [{ id: 7, enabled: true, name: 'blip', once: false, event: { type: 'pin_high', params: { input: 1 } }, delayMs: 0, conditions: { phases: [], armed: 'any' }, actions: [{ type: 'buzzer', params: { pattern: 'short' } }] }];
  sim.simControl({ action: 'input', id: 1, level: 0 });
  run(sim, 100);
  sim.simControl({ action: 'input', id: 1, level: 1 });
  run(sim, 20);
  sim.simControl({ action: 'input', id: 1, level: 0 });
  run(sim, 10);
  assert.equal(sim.buzzer, 'short', 'program ran on the rising edge');
  assert.equal(sim.io.shown[0], true, 'still shown high thanks to the 40 ms stretch');
  run(sim, 60);
  assert.equal(sim.io.shown[0], false);
});

test('LED engine: status roles, overlays, programmer override', () => {
  const cfg = makeDefaults().leds;
  const s = { gpsFix: true, recording: true, flashOk: true, pyroFired: false, pyroLive: false, imuOk: true, baroOk: true, linkUp: true, phase: 0, vbatFrac: 0.8, rails: [2, 2, 1, 0], inputs: 0, dvr: false, armed: false, lowBattery: false };
  const c = computeLeds(cfg, s, 0);
  assert.equal(c.length, 4);
  assert.deepEqual(c[0], [30, 255, 40], 'GPS fix is green');
  const ov = computeLeds(cfg, s, 0, [{ target: '2', effect: 'solid', color: '#0000ff' }]);
  assert.deepEqual(ov[1], [0, 0, 255]);
});

test('lint: motor pad used twice, NeoPixel on a pad without a timer, missing debug input', () => {
  const c = makeDefaults();
  c.servos.outputs[0].enabled = true;   // servos are off by default
  c.io.outputs[0] = { ...c.io.outputs[0], enabled: true, pin: c.servos.outputs[0].pin };
  c.leds.enabled = true; // off by default on the Foxeer
  c.leds.pin = 'PC13';
  c.io.inputs[0].enabled = false;
  c.osd.profiles[0].layouts.analog.push({ id: 'debug_input', x: 1, y: 1 });
  const ids = lintConfig(c).map((i) => i.id);
  assert.ok(ids.includes(`pin-${c.servos.outputs[0].pin}`), 'pad conflict');
  assert.ok(ids.includes('led-timer'), 'neopixel timer');
  assert.ok(ids.includes('osd-debug'), 'debug input');
});

test('built-in behaviours are programs: arm starts recording and blinks LEDs, switches drive recording', () => {
  const sim = new FcSim({ seedLogs: false });
  run(sim, 1000);
  assert.equal(sim.vtx.pit, true, 'VTX pit mode at power on (program)');
  sim.command({ cmd: 'arm' });
  run(sim, 20);
  assert.equal(sim.rec.on, true, 'Start recording when armed');
  assert.ok(sim.ledOverrides.some((o) => o.effect === 'blink' && o.color === '#ff0000'), 'Armed: LEDs blink red');
  sim.command({ cmd: 'disarm' });
  run(sim, 20);
  assert.equal(sim.rec.on, false, 'Stop recording when disarmed');
  sim.simControl({ action: 'aux', channel: 6, value: 1900 });
  run(sim, 20);
  assert.equal(sim.rec.on, true, 'AUX2 high starts recording');
  sim.simControl({ action: 'aux', channel: 6, value: 1000 });
  run(sim, 20);
  assert.equal(sim.rec.on, false, 'AUX2 low stops recording');
  sim.config.triggers.forEach((t) => { if (t.name.startsWith('Start recording')) t.enabled = false; });
  sim.command({ cmd: 'arm' });
  run(sim, 20);
  assert.equal(sim.rec.on, false, 'disabling the program disables the behaviour');
});
