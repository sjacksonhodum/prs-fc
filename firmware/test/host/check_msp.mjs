// Decodes msp_host_test's replies with the web configurator's own code
// (MSP framing, telemetry layout, config merge, lint, log parser) and checks
// the firmware's MSP bridge speaks docs/PROTOCOL.md correctly.
//   make -C firmware/test/host msp      (needs Node 18+)
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = (p) => import(path.join(here, '../../../web/src', p));
const { FrameParser, DIR_ERROR, decodeJSON, decodeText } = await web('shared/msp.js');
const { TELEMETRY_SIZE, decodeTelemetry } = await web('shared/telemetry.js');
const { CONFIG_SECTIONS, mergeConfig } = await web('shared/defaults.js');
const { lintConfig } = await web('core/issues.js');
const { parseAnyLog } = await web('shared/prs3.js');
const { PHASE, SENSOR, FLAG } = await web('shared/constants.js');

const out = execFileSync(path.join(here, 'msp_host_test'), { encoding: 'utf8' });
const replies = {};
const lines = {};
for (const line of out.trim().split('\n')) {
  const [label, hex = ''] = line.split(' ');
  lines[label] = hex;
  const frames = [];
  const p = new FrameParser((f) => frames.push(f));
  p.push(Uint8Array.from((hex.match(/../g) || []).map((x) => parseInt(x, 16))));
  assert.equal(p.errors, 0, `${label}: CRC / framing errors`);
  replies[label] = frames;
}
const one = (label) => { assert.equal(replies[label].length, 1, `${label}: expected one reply`); return replies[label][0]; };
const json = (label) => { const f = one(label); assert.notEqual(f.dir, DIR_ERROR, `${label}: error reply ${decodeText(f.payload)}`); return decodeJSON(f.payload); };
let n = 0;
const ok = (name) => { n++; console.log(`  ok  ${name}`); };

const info = json('info');
assert.equal(info.api, '1.0');
assert.equal(info.board, 'FOXEER_H743');
assert.equal(info.configWritable, false);
ok(`FC_INFO ${info.name} ${info.fw} on ${info.board}`);

const remote = json('config');
const cfg = mergeConfig(remote);
for (const s of CONFIG_SECTIONS) assert.ok(s in cfg, `merged config missing ${s}`);
assert.equal(cfg.board.target, 'FOXEER_H743');
assert.equal(cfg.board.sensors.imu.bus, 'SPI2');
assert.equal(cfg.ports.uarts.find((u) => u.id === 7).function, 'lora', 'LoRa radio (rocket Heltec) on the link UART');
assert.equal(cfg.ports.uarts.find((u) => u.id === 6).function, 'gps');
assert.equal(cfg.ports.uarts.find((u) => u.id === 2).function, 'displayport');
assert.equal(cfg.receiver.protocol, 'lora');
assert.equal(cfg.telemetry.lora.enabled, true);
const errs = lintConfig(cfg).filter((i) => i.level === 'error');
assert.deepEqual(errs.map((e) => e.title), [], 'merged firmware config has setup errors');
assert.deepEqual(Object.keys(json('config_receiver')), ['receiver']);
ok('CONFIG_GET: valid JSON, merges onto Foxeer defaults with no setup errors');

const tf = one('telemetry');
assert.equal(tf.payload.length, TELEMETRY_SIZE);
const t = decodeTelemetry(tf.payload);
assert.equal(t.phase, PHASE.SAFE, 'calibrating board reports SAFE');
assert.equal(t.lat, 37.5551234);
assert.equal(t.sats, 11);
assert.ok(Math.abs(t.vbat - 16.4) < 1e-4);
assert.equal(t.lq, 100);
assert.ok(t.sensOk & SENSOR.GPS && t.sensOk & SENSOR.RX && t.sensPresent & SENSOR.BARO);
assert.equal(t.loopHz, 4000);
assert.equal(t.logTotal, 16 * 1024 * 1024);
assert.equal(t.flags & FLAG.LOGGING, FLAG.LOGGING);
assert.equal(t.ioIn, 1);
ok('TELEMETRY: 220 bytes, fields land where telemetry.js expects them');

const st = json('status');
for (const k of ['armingBlockers', 'vtx', 'home', 'systemIdle', 'osdProfile', 'osdFont']) assert.ok(k in st, `STATUS missing ${k}`);
assert.ok(st.armingBlockers.some((b) => /Calibrating/.test(b)));
assert.equal(st.home.lat, 37.5551234);
assert.equal(st.ioEdges[0], 4);
ok('STATUS: valid JSON with every field the UI reads');

const dl = json('downlink');
assert.ok(dl.crsf && dl.lora && dl.crsf.linkUp === true);
assert.deepEqual(Object.keys(dl.crsf.frames), ['baro']);
assert.deepEqual(dl.crsf.frames.baro, { count: 42, rateHz: 1.5, ageMs: 120, hex: 'c8 04 09 27 15 00' });
ok('DOWNLINK: per-frame stats with the last frame as hex');

const ll = json('loglist');
assert.equal(ll.logs.length, 1);
assert.equal(ll.logs[0].size, 192);
const lr = one('logread');
assert.equal(lr.payload.length, 192, 'reads only the records that exist');
const log = parseAnyLog(lr.payload);
assert.equal(log.time.length, 3);
assert.deepEqual([...log.columns.alt], [0, 1, 2]);
ok('LOG_LIST / LOG_READ: raw flash records open in the Logs tab');

assert.deepEqual(json('cmd_arm'), { ok: true, msg: 'arm OK' });
assert.match(out, /ran_cmd 8\n/);
assert.equal(json('cmd_findme').ok, false);
assert.match(out, /ran_cmd 5\n/);
assert.equal(json('cmd_gpio').msg, 'Output 1 is not enabled');
assert.match(json('cmd_vtx').msg, /not supported/);
ok('COMMAND: arm / buzzer reach runCommand, I/O commands reach io_core, unknown ones say so');

const cs = one('config_set');
assert.equal(cs.dir, DIR_ERROR);
assert.match(decodeText(cs.payload), /config\.h/);
ok('CONFIG_SET refused with a reason (settings are compiled in)');

assert.match(decodeText(one('cli').payload), /PRS-FC console got 'version'/);
assert.equal(decodeText(one('radio_pt').payload), '# OK @PRS CFG?\n');
ok('RADIO_PT: bytes reach the LoRa radio, its reply comes back');
assert.equal(one('unknown').dir, DIR_ERROR);
assert.equal(one('stream_set').payload.length, 0);
ok('CLI, unknown command error, STREAM_SET');

const stream = replies.stream;
assert.equal(stream.length, 2);
assert.equal(stream[0].payload.length, TELEMETRY_SIZE);
const ev = decodeJSON(stream[1].payload);
assert.deepEqual([ev.level, ev.code, ev.msg], ['event', 'apogee', 'APOGEE 512M "quoted"']);
ok('telemetry stream + EVENT push (JSON escaping)');

assert.equal(lines.badcrc, '0');
ok('corrupted request is dropped');

console.log(`\n${n} checks passed`);
