#!/usr/bin/env node
// Firmware conformance test: checks a flight controller against everything
// the configurator relies on. Uses the configurator's own FcClient.
//
//   node scripts/conformance.mjs --sim                     # self-test against the simulator
//   node scripts/conformance.mjs --port /dev/tty.usbmodem1 # real board (npm i -D serialport)
//   add --flight to the --sim run to fly a full simulated mission
//
// Safe on real hardware: it never arms, never fires pyro, never saves config.
import { FcClient } from '../src/core/fc.js';
import { CMD, API_VERSION, SENSOR } from '../src/shared/constants.js';
import { TELEMETRY_SIZE } from '../src/shared/telemetry.js';
import { CONFIG_SECTIONS } from '../src/shared/defaults.js';
import { parseAnyLog } from '../src/shared/prs3.js';
import { encodeText } from '../src/shared/msp.js';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] ?? true : null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- transports --------------------------------------------------------------
class SimNodeTransport {
  kind = 'sim';
  label = 'in-process simulator';
  async open() {
    const { FcSim } = await import('../src/sim/fc-sim.js');
    this.sim = new FcSim({ send: (b) => this.cb?.(b) });
    let last = performance.now();
    this.timer = setInterval(() => {
      const now = performance.now();
      let dt = Math.min(100, now - last);
      last = now;
      while (dt > 0) { this.sim.tick(Math.min(10, dt)); dt -= 10; }
    }, 10);
  }
  async write(b) { this.sim.receive(b); }
  onData(cb) { this.cb = cb; }
  onClose(cb) { this.closeCb = cb; }
  async close() { clearInterval(this.timer); this.closeCb?.(); }
}

class NodeSerialTransport {
  kind = 'serial';
  constructor(path) { this.path = path; this.label = path; }
  async open() {
    let SerialPort;
    try { ({ SerialPort } = await import('serialport')); } catch {
      throw new Error('Install the serial driver first:  npm i -D serialport');
    }
    this.port = new SerialPort({ path: this.path, baudRate: Number(opt('--baud') || 115200), autoOpen: false });
    await new Promise((res, rej) => this.port.open((e) => (e ? rej(e) : res())));
    this.port.on('data', (d) => this.cb?.(new Uint8Array(d)));
    this.port.on('close', () => this.closeCb?.());
  }
  async write(b) { await new Promise((res, rej) => this.port.write(Buffer.from(b), (e) => (e ? rej(e) : this.port.drain(res)))); }
  onData(cb) { this.cb = cb; }
  onClose(cb) { this.closeCb = cb; }
  async close() { await new Promise((r) => this.port.close(() => r())); }
}

// ---- runner --------------------------------------------------------------------
const results = [];
async function check(name, fn) {
  const t0 = performance.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail || '', ms: performance.now() - t0 });
  } catch (e) {
    results.push({ name, ok: false, detail: e.message, ms: performance.now() - t0 });
  }
}
const assert = (c, msg) => { if (!c) throw new Error(msg); };

const sim = !!opt('--sim');
const port = opt('--port');
if (!sim && !port) {
  console.error('Usage: node scripts/conformance.mjs --sim | --port <path> [--baud 115200]');
  process.exit(2);
}

const fc = new FcClient();
const transport = sim ? new SimNodeTransport() : new NodeSerialTransport(port);
console.log(`\nPRS-FC conformance: ${transport.label}\n`);

await check('Connect and FC_INFO', async () => {
  await fc.connect(transport);
  assert(fc.info?.fw, 'no firmware version');
  assert(fc.info.api === API_VERSION, `API ${fc.info.api}, configurator expects ${API_VERSION}`);
  return `${fc.info.name} ${fc.info.fw} on ${fc.info.board}`;
});
if (!fc.connected) report();

await check('Telemetry frame size', async () => {
  const raw = await fc.request(CMD.TELEMETRY);
  assert(raw.length === TELEMETRY_SIZE, `${raw.length} bytes, expected ${TELEMETRY_SIZE}. Field order or types differ from telemetry.js`);
  return `${raw.length} bytes`;
});

await check('Telemetry stream rate (30 Hz requested)', async () => {
  let n = 0;
  const off = fc.on('telemetry', () => n++);
  await sleep(2000);
  off();
  assert(n >= 50, `${n / 2} Hz`);
  return `${(n / 2).toFixed(1)} Hz`;
});

await check('Telemetry is physically sane (board at rest)', async () => {
  const t = fc.telemetry;
  const qn = Math.hypot(...t.q);
  const g = Math.hypot(...t.acc);
  assert(Math.abs(qn - 1) < 0.02, `quaternion norm ${qn.toFixed(3)}`);
  assert(g > 0.9 && g < 1.1, `accelerometer reads ${g.toFixed(2)} g at rest`);
  assert(t.pressure > 50000 && t.pressure < 110000, `pressure ${t.pressure} Pa`);
  assert(t.vbat > 2.5 && t.vbat < 60, `battery ${t.vbat} V`);
  return `|acc| ${g.toFixed(3)} g, ${(t.pressure / 100).toFixed(1)} hPa, ${t.vbat.toFixed(2)} V`;
});

await check('Flight sensors detected', async () => {
  const t = fc.telemetry;
  const missing = ['GYRO', 'ACC', 'BARO'].filter((k) => !(t.sensPresent & SENSOR[k]));
  assert(!missing.length, `not detected: ${missing.join(', ')}`);
});

await check('Config has every section', async () => {
  const missing = CONFIG_SECTIONS.filter((s) => !(s in fc.config));
  assert(!missing.length, `missing: ${missing.join(', ')}`);
  return `${CONFIG_SECTIONS.length} sections`;
});

await check('CONFIG_SET round-trip (not saved)', async () => {
  if (fc.readOnly) {
    // Foxeer H743 firmware: settings are compiled in, CONFIG_SET must be refused cleanly.
    try {
      await fc.request(CMD.CONFIG_SET, encodeText(JSON.stringify({ section: 'board', data: fc.config.board })), { json: true });
    } catch (e) {
      assert(!/Timeout/.test(e.message), 'no reply to CONFIG_SET');
      return 'read-only firmware: refused with a reason';
    }
    throw new Error('read-only firmware accepted CONFIG_SET');
  }
  const before = fc.config.board.name;
  fc.set('board.name', 'CONFTEST');
  await fc.request(CMD.CONFIG_SET, encodeText(JSON.stringify({ section: 'board', data: fc.config.board })), { json: true });
  const back = await fc.request(CMD.CONFIG_GET, encodeText('board'), { json: true });
  fc.set('board.name', before);
  await fc.request(CMD.CONFIG_SET, encodeText(JSON.stringify({ section: 'board', data: fc.config.board })), { json: true });
  assert(back.name === 'CONFTEST', `read back "${back.name}"`);
});

await check('STATUS fields', async () => {
  const s = await fc.request(CMD.STATUS, null, { json: true });
  const need = ['armingBlockers', 'vtx', 'home', 'systemIdle', 'osdProfile', 'osdFont'];
  const missing = need.filter((k) => !(k in s));
  assert(!missing.length, `missing: ${missing.join(', ')}`);
});

await check('Arming refused or allowed with a reason', async () => {
  const s = await fc.request(CMD.STATUS, null, { json: true });
  assert(Array.isArray(s.armingBlockers), 'armingBlockers is not a list');
  return s.armingBlockers.length ? s.armingBlockers.join(', ') : 'no blockers';
});

await check('Downlink report', async () => {
  const d = await fc.downlink();
  assert(d.crsf && d.lora, 'missing crsf / lora');
  return `${Object.keys(d.crsf.frames).length} CRSF frame types seen`;
});

await check('CLI: version, diff', async () => {
  const v = await fc.cli('version');
  assert(/PRS-FC/.test(v), `version said "${v.slice(0, 60)}"`);
  if (fc.readOnly) return 'read-only firmware: no diff';
  const diff = await fc.cli('diff');
  assert(/^save$/m.test(diff), 'diff does not end with save');
});

await check('Blackbox list and read', async () => {
  const list = await fc.listLogs();
  assert(list.total > 0, 'no log storage');
  if (!list.logs.length) return 'no logs to read';
  const l = list.logs[0];
  const bytes = await fc.readLog(l.id, Math.min(l.size, 65536));
  const parsed = parseAnyLog(bytes);
  return `${list.logs.length} logs, ${parsed.fields.length} fields, ${parsed.time.length} samples read`;
});

await check('Unknown command returns an error frame', async () => {
  try {
    await fc.request(0x5fff, null, { timeout: 800 });
  } catch (e) {
    assert(!/Timeout/.test(e.message), 'no reply at all (should reply with dir "!")');
    return 'error reply';
  }
  throw new Error('accepted an unknown command');
});

if (sim && opt('--flight')) {
  await check('Simulated mission: arm, launch, dual deploy, land', async () => {
    await sleep(9500); // GPS warm-up
    const a = await fc.command('arm');
    assert(a.ok, a.msg);
    await fc.simControl('launch');
    const seen = new Set();
    const off = fc.on('telemetry', (t) => seen.add(t.phase));
    const t0 = Date.now();
    while (!seen.has(7) && Date.now() - t0 < 120000) await sleep(250);
    off();
    assert(seen.has(7), `phases seen: ${[...seen]}`);
    const t = fc.telemetry;
    assert((t.pyroFired & 3) === 3, 'drogue and main did not both fire');
    return `apogee ${t.maxAlt.toFixed(0)} m`;
  });
}

report();

function report() {
  const w = Math.max(...results.map((r) => r.name.length));
  for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(w)}  ${r.detail}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n  ${results.length - failed} passed, ${failed} failed\n`);
  fc.disconnect().finally(() => process.exit(failed ? 1 : 0));
}
