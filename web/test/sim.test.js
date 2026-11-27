import test from 'node:test';
import assert from 'node:assert/strict';
import { FcSim } from '../src/sim/fc-sim.js';
import { FrameParser, encodeFrame, decodeJSON, encodeJSON, DIR_FROM_FC } from '../src/shared/msp.js';
import { CMD, PHASES } from '../src/shared/constants.js';
import { decodeTelemetry, encodeTelemetry, TELEMETRY_SIZE } from '../src/shared/telemetry.js';
import { parseLog } from '../src/shared/logformat.js';

function harness() {
  const frames = [];
  const parser = new FrameParser((f) => frames.push(f));
  const sim = new FcSim({ send: (b) => parser.push(b), seedLogs: false });
  const req = (cmd, payload) => { frames.length = 0; sim.receive(encodeFrame(cmd, payload)); return frames.find((f) => f.cmd === cmd); };
  return { sim, frames, req };
}

test('telemetry roundtrip', () => {
  const t = decodeTelemetry(encodeTelemetry({ t: 1234, phase: 3, alt: 12.5, lat: 40.5e7, ch: [1500, 1600], hdop: 80 }));
  assert.equal(t.t, 1234);
  assert.equal(t.phase, 3);
  assert.equal(t.alt, 12.5);
  assert.equal(t.lat, 40.5);
  assert.equal(t.ch[1], 1600);
  assert.equal(t.hdop, 0.8);
});

test('FC_INFO and CONFIG over MSP', () => {
  const { req } = harness();
  const info = decodeJSON(req(CMD.FC_INFO).payload);
  assert.equal(info.sim, true);
  const cfg = decodeJSON(req(CMD.CONFIG_GET).payload);
  assert.ok(cfg.power.rails.length >= 4);
  const ok = decodeJSON(req(CMD.CONFIG_SET, encodeJSON({ section: 'flight', data: { ...cfg.flight, launchAccelG: 2 } })).payload);
  assert.equal(ok.ok, true);
});

test('full simulated flight: phases, pyro, triggers, log', () => {
  const { sim, frames } = harness();
  for (let i = 0; i < 1000; i++) sim.tick(10);
  const r = sim.command({ cmd: 'arm' });
  assert.equal(r.ok, true, r.msg);
  sim.simControl({ action: 'launch' });
  const seen = new Set();
  for (let i = 0; i < 25000; i++) { sim.tick(10); seen.add(PHASES[sim.phase]); if (sim.phase === 7) break; }
  for (const p of ['BOOST', 'COAST', 'APOGEE', 'DROGUE', 'MAIN', 'LANDED']) assert.ok(seen.has(p), `missing ${p}`);
  assert.ok(sim.stats.maxAlt > 250 && sim.stats.maxAlt < 700, `apogee ${sim.stats.maxAlt}`);
  assert.equal(sim.pyro.fired & 3, 3);
  for (let i = 0; i < 2500; i++) sim.tick(10); // landing trigger (20 s) + log stop (10 s)
  assert.equal(sim.vtx.pit, true, 'landed trigger set VTX pit');
  assert.equal(sim.rails[3], 2, 'beacon rail on');
  assert.equal(sim.logs.length, 1);
  const log = parseLog(sim.logs[0].data);
  assert.ok(log.time.length > 1000);
  assert.ok(Math.max(...log.columns.alt) > 250);
  assert.ok(log.events.some((e) => e.text.includes('Apogee')));
  const telem = frames.filter((f) => f.cmd === CMD.TELEMETRY);
  assert.equal(telem.length, 0); // no stream requested
  console.log(`apogee ${sim.stats.maxAlt.toFixed(1)} m, vmax ${sim.stats.maxVel.toFixed(1)} m/s, log ${log.time.length} samples`);
});

test('recording timeout fires trigger', () => {
  const { sim } = harness();
  sim.config.recording.timeout = { enabled: true, durationS: 3, from: 'record_start', warnS: 1, onTimeout: 'stop' };
  sim.startRecording('test');
  for (let i = 0; i < 350; i++) sim.tick(10);
  assert.equal(sim.rec.on, false);
  for (let i = 0; i < 100; i++) sim.tick(10);
  assert.equal(sim.rails[1], 1, 'VTX idled by timeout trigger');
  for (let i = 0; i < 500; i++) sim.tick(10);
  assert.equal(sim.rails[0], 1, 'camera idled 5 s after stop');
});

test('stream and telemetry size', () => {
  const { sim, frames } = harness();
  sim.receive(encodeFrame(CMD.STREAM_SET, new Uint8Array([20, 0])));
  for (let i = 0; i < 100; i++) sim.tick(10);
  const telem = frames.filter((f) => f.cmd === CMD.TELEMETRY && f.dir === DIR_FROM_FC);
  assert.ok(telem.length >= 19 && telem.length <= 21, `${telem.length}`);
  assert.equal(telem[0].payload.length, TELEMETRY_SIZE);
});

test('cli', () => {
  const { sim } = harness();
  assert.match(sim.cli('set flight.launchAccelG = 4'), /set to 4/);
  assert.match(sim.cli('diff'), /flight.launchAccelG = 4/);
  assert.match(sim.cli('status'), /arming blockers/);
});
