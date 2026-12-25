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
for (const line of out.trim().split('\n').filter((l) => !/^(pdb_boot|ran_cmd|osd_\w+|mav_\w+) /.test(l))) {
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
assert.equal(t.loopHz, 500, 'flight-control rate');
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
assert.ok(dl.link && dl.link.mode === 'lora' && dl.link.linkUp === true);
assert.deepEqual(Object.keys(dl.link.frames), ['baro']);
assert.deepEqual(dl.link.frames.baro, { count: 42, rateHz: 1.5, ageMs: 120, hex: 'c8 04 09 27 15 00' });
ok('DOWNLINK: per-frame stats with the last frame as hex');

const ll = json('loglist');
assert.equal(ll.logs.length, 1, 'a log from before the index is one log');
assert.equal(ll.logs[0].size, 192);
const lr = one('logread');
assert.equal(lr.payload.length, 192, 'reads only the records that exist');
const log = parseAnyLog(lr.payload);
assert.equal(log.time.length, 3);
assert.deepEqual([...log.columns.alt], [0, 1, 2]);
const lt = one('logread_tight');
assert.deepEqual([...lt.payload], [...lr.payload], 'log chunk intact through a tiny USB queue');
ok('LOG_LIST / LOG_READ: raw flash records open in the Logs tab, intact through a full USB queue');

assert.deepEqual(json('cmd_arm'), { ok: true, msg: 'arm OK' });
assert.match(out, /ran_cmd 8\n/);
assert.equal(json('cmd_findme').ok, false);
assert.match(out, /ran_cmd 5\n/);
assert.equal(json('cmd_gpio').msg, 'Output 1 is not enabled');
assert.match(json('cmd_vtx').msg, /no SmartAudio UART/);
ok('COMMAND: arm / buzzer reach runCommand, I/O commands reach io_core, unknown ones say so');

assert.deepEqual(json('config_set'), { ok: true, reboot: false });

assert.match(decodeText(one('cli').payload), /PRS-FC console got 'version'/);
assert.equal(decodeText(one('radio_pt').payload), '# OK @PRS CFG?\n');
ok('RADIO_PT: bytes reach the LoRa radio, its reply comes back');

// Power board (src/pdb.cpp, real code with stubbed GPIO)
assert.match(out, /^pdb_boot 0 0$/m, 'at power-up every channel is off; PB0 (pyro) stays low');

const rails0 = cfg.power.rails;
assert.deepEqual(rails0.map((r) => [r.id, r.name, r.short, r.pin, r.boot, r.record]), [
  [1, '', '', 'PB1', 'off', false], [2, '', '', 'PC2', 'off', false], [3, '', '', 'PE0', 'off', false],
  [4, '', '', 'PB4', 'off', false], [5, '', '', 'PB5', 'off', false]], 'unnamed and off until the user sets them');
assert.equal(cfg.power.pdb, true);
assert.equal(cfg.power.currentSensor, false);
assert.ok(cfg.servos.outputs.every((o) => !o.enabled), 'no servos');
assert.deepEqual(json('cfg_set_power'), { ok: true, reboot: false });
assert.deepEqual(json('cfg_save'), { ok: true, reboot: false });
const saved = json('config_power').power.rails;
assert.equal(saved[1].name, 'Nose cam _A_', 'quotes cleaned out of names');
assert.equal(saved[1].short, 'NCAM', 'short label cut to 4');
assert.equal(saved[1].record, true);
assert.equal(saved[1].pin, 'PC2', 'pins are fixed by the board, not taken from the request');
assert.equal(saved[0].name, 'VTX');
assert.equal(saved[0].boot, 'on');
assert.equal(saved[2].name, '', 'channels not in the request keep their settings');
assert.match(out, /ran_cmd 11\n/, 'rail command -> CMD_OUTPUT');
assert.equal(one('cfg_set_other').dir, DIR_ERROR, 'servos stay compiled in');
ok('power board: defaults, names / power-up / recording saved on the FC, fixed pins, rail command');

// Settings (src/settings.cpp)
assert.deepEqual(json('cfg_flight'), { ok: true, reboot: false });
const bad = one('cfg_flight_bad');
assert.equal(bad.dir, DIR_ERROR);
assert.match(decodeText(bad.payload), /launch acceleration must be 1\.2-20 g/);
assert.deepEqual(json('cfg_ports'), { ok: true, reboot: true }, 'UART changes apply after a reboot');
assert.match(decodeText(one('cfg_ports_clash').payload), /SmartAudio needs its own UART|different UARTs/);
assert.equal(one('cfg_ports_two_links').dir, DIR_ERROR, 'two radio-link UARTs refused');
assert.match(decodeText(one('cfg_ports_two_links').payload), /only one UART can be the radio link/);
const after = json('config_after');
assert.equal(after.board.name, 'MY ROCKET');
assert.equal(after.flight.launchAccelG, 3.5);
assert.equal(after.flight.launchHoldMs, 120);
assert.equal(after.receiver.protocol, 'mavlink');
assert.equal(after.receiver.uart, 1);
assert.deepEqual(after.ports.uarts.map((u) => [u.id, u.function]), [[1, 'mavlink'], [2, 'displayport'], [3, 'vtx_smartaudio'], [7, 'none'], [6, 'gps']]);
assert.equal(after.telemetry.mavlink.enabled, true);
assert.equal(json('info_after').rebootRequired, true);
assert.equal(json('info_after').name, 'MY ROCKET');
assert.deepEqual(json('cfg_defaults'), { ok: true, reboot: false });
const defs = json('config_defaults');
assert.equal(defs.board.name, 'ROCKET');
assert.equal(defs.receiver.protocol, 'lora');
assert.equal(defs.receiver.uart, 7);
ok('settings: craft name, flight thresholds, UARTs and link mode saved; bad values refused with a reason; defaults restore');

assert.deepEqual(json('cfg_vtx'), { ok: true, reboot: true });
assert.match(decodeText(one('cfg_vtx_bad').payload), /out of range/);
const vt = json('config_vtx').vtx;
assert.deepEqual([vt.band, vt.channel, vt.power, vt.protocol], ['X', 3, 1, 'none']);
assert.deepEqual(vt.table.bands.map((b) => [b.name, b.letter, b.freqs[0]]), [['RACE', 'R', 5658], ['CUSTOM', 'X', 5600]]);
assert.deepEqual(vt.table.powers, [{ label: '25', value: 14 }, { label: '400', value: 26 }]);
assert.equal(json('status_vtx').vtx.linked, false);
ok('VTX: table (bands, custom frequencies, power levels) and band / channel / power saved; bad frequencies refused');

assert.ok(info.writableSections.includes('flight') && info.writableSections.includes('osd') && info.writableSections.includes('power'));
assert.deepEqual(info.writableKeys.osd, ['mode', 'analogSystem', 'units', 'profiles', 'switching', 'canvas']);
assert.equal(cfg.osd.mode, 'digital');
assert.deepEqual(json('cfg_set_osd'), { ok: true, reboot: false });
const osdBack = json('config_osd').osd;
assert.equal(osdBack.mode, 'analog');
assert.equal(osdBack.analogSystem, 'NTSC');
assert.equal(osdBack.analogChip, true);
assert.equal(one('font_write').payload.length, 0, 'font character written');
assert.equal(one('font_short').dir, DIR_ERROR, 'malformed font write refused');
ok('OSD: analog / digital and PAL / NTSC saved on the FC, font upload to the analog chip');

assert.equal(json('config_osd').osd.layoutsSaved, false, 'built-in screen until layouts are saved');
assert.deepEqual(json('cfg_set_profiles'), { ok: true, reboot: false });
const o2 = json('config_osd2').osd;
assert.equal(o2.layoutsSaved, true);
assert.deepEqual(o2.profiles.map((p) => p.name), ['Pad', 'Flight', 'Recovery']);
assert.deepEqual(o2.profiles[0].layouts.digital, [{ id: 'armed', x: 24, y: 8 }, { id: 'rails', x: 2, y: 2 }], 'unknown element ids dropped');
assert.deepEqual(o2.profiles[2].layouts.digital.map((e) => e.id), ['gps_lat', 'rec', 'pad_dir', 'apogee']);
assert.equal(o2.switching.phase.DROGUE, 2);
const row = (k) => (out.match(new RegExp(`^${k} \\[(.*)\\]$`, 'm')) || [])[1] || '';
assert.equal(row('osd_pad_row8').slice(24, 28), 'SAFE', 'Pad profile drawn while on the ground');
assert.match(row('osd_pad_row2'), /^  VTX\* NCAM- CH3- CH4- CH5-/, 'power board channels (CH1/CH2 named earlier, unnamed ones as CHn) in the rails element');
assert.match(row('osd_rec_row1'), /REC OFF/, 'Show on FC switches to Recovery');
assert.match(row('osd_rec_row10'), /PAD (\d+M \w+|--)/, 'pad distance + direction element');
assert.equal(row('osd_rec_row2').trim(), '', 'apogee summary stays blank before apogee');
const so = json('status_osd');
assert.equal(so.osdProfile, 2);
assert.equal(so.osdOverride, true);
assert.match(json('cmd_osd_auto').msg, /automatic/);
ok('OSD profiles: saved from the OSD tab, drawn by phase, Show on FC override, unknown elements dropped');
assert.equal(t.cpu, 23, 'CPU load from the main loop stats');
ok('TELEMETRY: CPU load is live');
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


// Separate logs (src/logindex.cpp)
{
  const ml = json('loglist_multi').logs;
  assert.deepEqual(ml.map((l) => [l.id, l.name, l.reason, l.size]), [[1, 'LOG001', 'Power-up', 100 * 64], [2, 'LOG002', 'Recording', 150 * 64]],
    'arming starts a new log; a recording that starts right after stays in it');
  assert.equal(ml[1].durationS, 1.5, '150 records 10 ms apart');
  const r2 = parseAnyLog(one('logread_2').payload);
  assert.equal(r2.time[0], 1000 + 100 * 10, 'log 2 starts at its own first record');
  assert.equal(one('logread_2_end').payload.length, 0, 'reading past the end of a log returns nothing');
  ok('logs: power-up / arm / recording each start a log, reads stay inside the log asked for');
}

// MAVLink link (src/mav_link.cpp), decoded with the configurator's MAVLink parser.
{
  const { MavParser } = await web('shared/mavlink.js');
  const mavLine = (k) => out.split('\n').find((l) => l.startsWith(`mav_${k} `)).split(' ').slice(1);
  assert.deepEqual(mavLine('ran'), ['8', '1', '0'], 'MAV_CMD_COMPONENT_ARM_DISARM -> CMD_ARM');
  assert.deepEqual(mavLine('retry'), ['-1'], 'a retried command is ACKed, not run twice');
  assert.deepEqual(mavLine('erase'), ['6', String(0x5afe)], 'erase log carries the danger key');
  assert.deepEqual(mavLine('other'), ['-1'], 'commands for another system are ignored');
  assert.deepEqual(mavLine('setting'), ['4.00'], 'PARAM_SET applied; an out-of-range one refused');
  assert.deepEqual(mavLine('rc'), ['1900', '0'], 'RC override: real values kept, 65535 = no value');
  assert.deepEqual(mavLine('scale'), ['0.10', '-70'], 'RADIO_STATUS txbuf 20% slows telemetry; ELRS RSSI in -dBm');
  const msgs = [];
  const p = new MavParser((m) => msgs.push(m));
  p.push(Buffer.from(mavLine('out')[0], 'hex'));
  assert.equal(p.errors + p.unknown, 0);
  const of = (n) => msgs.filter((m) => m.name === n);
  assert.deepEqual(of('COMMAND_ACK').map((m) => [m.fields.command, m.fields.result, m.fields.target_system]),
    [[400, 0, 255], [400, 0, 255], [31011, 0, 255], [512, 0, 255]]);
  const params = of('PARAM_VALUE');
  assert.equal(params[0].fields.param_count, params.length - 1, 'one reply to PARAM_SET, then the full list');
  assert.ok(params.some((m) => m.fields.param_id === 'LAUNCH_ACC_G' && m.fields.param_value === 4));
  assert.deepEqual(of('MISSION_COUNT').map((m) => m.fields.count), [0]);
  assert.equal(of('AUTOPILOT_VERSION')[0].fields.uid, 0x12345678);
  assert.deepEqual(of('STATUSTEXT').map((m) => m.fields.severity), [4, 6]);
  assert.equal(of('STATUSTEXT')[1].fields.text, 'APOGEE 1163M');
  const hb = of('HEARTBEAT')[0];
  assert.deepEqual([hb.sysid, hb.fields.type, hb.fields.mavlink_version], [1, 9, 3]);
  for (const n of ['SYS_STATUS', 'ATTITUDE', 'GLOBAL_POSITION_INT', 'GPS_RAW_INT', 'VFR_HUD', 'ALTITUDE', 'EXTENDED_SYS_STATE', 'NAMED_VALUE_FLOAT']) assert.ok(of(n).length, n);
  ok('MAVLink: commands with ACKs, retries, params, missions, RC, RADIO_STATUS flow control, telemetry set');
}
console.log(`\n${n} checks passed`);
