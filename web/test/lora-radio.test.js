// PRS LoRa radios (lora/): the ground radio's USB lines, the settings console
// and the flasher's image handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReceiverLine, CrsfStream, crsfToFields } from '../src/shared/groundlink.js';
import { parseCfg, cfgLine, espImageLayout, radioEstimate, RADIO_PRESETS } from '../src/flasher/esp.js';
import { buildCommandFrame } from '../src/shared/prs3.js';
import { GS_COMMANDS } from '../src/shared/lora.js';

// Real frames from the C++ encoder (see prs3.test.js)
const FAST = 'c82f8046c800286bee052381445702002aff24fa02007f3ec7cf0100204e9b4801005a2324402cfc9f1b61e40100ffff73';
const EVENT = 'c822804503090300000205d6ffffff41504f47454520313533344d20542b31342e32536e';

test('ground radio PRS line with several CRSF frames -> fields and events', () => {
  const hex = (FAST + EVENT).match(/../g).join(' ');
  const p = parseReceiverLine(`PRS -87 6.5 ${hex}`);
  assert.equal(p.rssi, -87);
  assert.equal(p.snr, 6.5);
  const out = [];
  new CrsfStream((f) => out.push(crsfToFields(f))).push(p.bytes);
  assert.equal(out.length, 2);
  assert.equal(out[0].alt, 1534.12);
  assert.equal(out[1].event.text, 'APOGEE 1534M T+14.2S');
  // STAT and comments are not packets
  assert.ok(parseReceiverLine('# PRS-LORA ground abc radio OK').comment);
});

test('settings console lines', () => {
  const c = parseCfg('# CFG f=915.000 sf=8 bw=500 cr=5 p=22 net=7 role=rocket fw=abc123');
  assert.deepEqual(c, { freqMHz: 915, sf: 8, bwKHz: 500, cr: 5, powerDbm: 22, net: 7, role: 'rocket', fw: 'abc123' });
  assert.equal(parseCfg('# CFG OK'), null);
  assert.equal(cfgLine({ freqMHz: 868.1, sf: 9, bwKHz: 250, cr: 5, powerDbm: 14, net: 3 }), 'CFG f=868.100 sf=9 bw=250 cr=5 p=14 net=3\n');
});

test('flasher: merged image at 0x0, plain app at 0x10000, junk refused', () => {
  const merged = new Uint8Array(0x20000);
  merged[0] = 0xe9;
  merged[0x8000] = 0xaa;
  merged[0x8001] = 0x50;
  assert.deepEqual(espImageLayout(merged), { address: 0, merged: true });
  const app = new Uint8Array(0x20000);
  app[0] = 0xe9;
  assert.deepEqual(espImageLayout(app), { address: 0x10000, merged: false });
  assert.throws(() => espImageLayout(new Uint8Array(0x20000)), /ESP32/);
});

test('radio presets: faster ones carry more data, slower ones reach further', () => {
  const e = RADIO_PRESETS.map((p) => radioEstimate({ ...p, cr: 5, powerDbm: 22, freqMHz: 915 }));
  for (let i = 1; i < e.length; i++) {
    assert.ok(e[i].bytesPerSec < e[i - 1].bytesPerSec);
    assert.ok(e[i].rangeKm > e[i - 1].rangeKm);
  }
  assert.ok(e[1].bytesPerSec > 700, 'balanced carries ~0.8 kB/s');
  assert.ok(e[1].fastHz > 10, 'balanced: > 10 flight updates per second');
});

test('every ground-station command has a radio command for the Foxeer firmware except sim-only ones', () => {
  const missing = GS_COMMANDS.filter((c) => !c.radio).map((c) => c.key);
  assert.deepEqual(missing, ['vtx_pit', 'vtx_run', 'idle', 'wake', 'osd', 'leds_strobe']);
  // record start = proto::CMD_RECORD (10), arg 1
  const f = buildCommandFrame({ cmd: 10, arg: 1, seq: 5 });
  assert.equal(f[8], 10);
  assert.equal(f[11], 1);
});

// A fake rocket radio behind the FC: the same console rules as
// lora/src/common/console.cpp (offsets, CRC per chunk, ERR lines).
import { RadioConsole, crc32, espAppImage } from '../src/flasher/esp.js';

function fakeRadio({ garbleOnce = false, dropLongerThan = Infinity } = {}) {
  const st = { written: [], size: 0, done: 0, ended: false, garbled: false, cfg: 'f=915.000 sf=8 bw=500 cr=5 p=22 net=1 role=rocket fw=abc' };
  let onBytes;
  const enc = new TextEncoder();
  const say = (s) => setTimeout(() => onBytes(enc.encode(s)), 1);
  const handle = (line) => {
    assert.ok(line.startsWith('@PRS '), 'passthrough lines carry the @PRS prefix');
    const l = line.slice(5);
    if (l === 'CFG?') return say(`\xc8\x07\x80L# CFG ${st.cfg}\n`);         // stray telemetry bytes in front
    let m;
    if ((m = l.match(/^OTA (\d+)$/))) { st.size = +m[1]; st.done = 0; return say('# OTA READY\n'); }
    if ((m = l.match(/^OTAW (\d+) ([0-9a-f]+) (\S+)$/))) {
      const off = +m[1];
      const data = Uint8Array.from(atob(m[3]), (c) => c.charCodeAt(0));
      if (garbleOnce && !st.garbled && off > 0) { st.garbled = true; data[3] ^= 0x40; }
      if (off < st.done) return say(`# OTA OK ${st.done}\n`);
      if (off !== st.done) return say(`# OTA ERR expected offset ${st.done}\n`);
      if (crc32(data) !== parseInt(m[2], 16)) return say(`# OTA ERR crc at ${off}, resend\n`);
      st.written.push(...data);
      st.done += data.length;
      return say(`# OTA OK ${st.done}\n`);
    }
    if (l === 'OTAEND') { st.ended = st.done === st.size; return say(st.ended ? '# OTA DONE, restarting\n' : '# OTA ERR incomplete\n'); }
    return say('# unknown command\n');
  };
  const asm = { line: '\x07', junk: true };
  const transport = {
    label: 'fake FC',
    async open(cb) { onBytes = cb; },
    // Same line assembler as the rocket radio (portPoll): printable bytes
    // only, and a line with any binary byte in it is dropped. It starts in
    // the middle of a telemetry frame, as it does when passthrough opens.
    async write(bytes) {
      for (const b of bytes) {
        if (b === 0x0a) { if (asm.line && !asm.junk && asm.line.length <= dropLongerThan) handle(asm.line); asm.line = ''; asm.junk = false; }
        else if (b === 0x0d) {}
        else if (b >= 0x20 && b < 0x7f) asm.line += String.fromCharCode(b);
        else asm.junk = true;
      }
    },
    async close() {},
  };
  return { st, transport };
}

test('crc32 is the standard one (matches the radio)', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('settings and a firmware update through the FC passthrough', async () => {
  const { st, transport } = fakeRadio({ garbleOnce: true });
  const con = new RadioConsole(transport);
  await con.open();
  const c = await con.readCfg();
  assert.equal(c.role, 'rocket');
  assert.equal(c.sf, 8);
  // merged image -> app part only
  const merged = new Uint8Array(0x10000 + 3000);
  merged[0] = 0xe9; merged[0x8000] = 0xaa; merged[0x8001] = 0x50;
  for (let i = 0x10000; i < merged.length; i++) merged[i] = (i * 7) & 0xff;
  merged[0x10000] = 0xe9;
  const app = espAppImage(merged);
  assert.equal(app.length, 3000);
  const seen = [];
  await con.ota(app, (f) => seen.push(f));
  assert.ok(st.garbled, 'one chunk arrived corrupted');
  assert.ok(st.ended);
  assert.deepEqual(st.written, [...app], 'image arrives intact after the resend');
  assert.equal(seen[seen.length - 1], 1);
  await con.close();
});

test('FC passthrough: a request the FC did not answer in time is sent again', async () => {
  const { FcRadioTransport } = await import('../src/flasher/esp.js');
  const sent = [];
  let fail = 2;
  const fc = {
    connected: true,
    async radioPassthrough(bytes) {
      if (bytes?.length) {
        sent.push(new TextDecoder().decode(bytes));
        if (fail-- > 0) throw new Error('Timeout waiting for 0x5070');
      }
      return new Uint8Array(0);
    },
  };
  const t = new FcRadioTransport(fc);
  await t.open(() => {});
  await t.write(new TextEncoder().encode('\n@PRS OTAW 0 0 AA\n'));
  await t.close();
  assert.equal(sent.length, 3);
  assert.equal(t.retries, 2);
});

test('firmware update over a wire that loses long lines: chunks shrink and it still completes', async () => {
  const { st, transport } = fakeRadio({ dropLongerThan: 400 });
  const con = new RadioConsole(transport);
  await con.open();
  const merged = new Uint8Array(0x10000 + 4000);
  merged[0] = 0xe9; merged[0x8000] = 0xaa; merged[0x8001] = 0x50;
  for (let i = 0x10000; i < merged.length; i++) merged[i] = (i * 13) & 0xff;
  merged[0x10000] = 0xe9;
  const app = espAppImage(merged);
  await con.ota(app);
  assert.ok(st.ended);
  assert.deepEqual(st.written, [...app]);
  assert.ok(con.otaStats.lost >= 1 && con.otaStats.minSize <= 192);
  await con.close();
});

test('FC USB bridge: settings and a firmware update go straight through; old FC firmware falls back', async () => {
  const { openFcRadio, FcBridgeTransport } = await import('../src/flasher/esp.js');
  const { st, transport } = fakeRadio();
  let ended = false, stream = [];
  const fc = {
    connected: true, bridged: false,
    async setStream(on) { stream.push(on); },
    async radioBridge(cb) { await transport.open(cb); this.bridged = true; },
    writeRaw(b) { return transport.write(b); },
    async endRadioBridge() { ended = true; this.bridged = false; },
  };
  const con = await openFcRadio(fc);
  assert.ok(con.transport instanceof FcBridgeTransport);
  assert.equal((await con.readCfg()).role, 'rocket');
  const merged = new Uint8Array(0x10000 + 2500);
  merged[0] = 0xe9; merged[0x8000] = 0xaa; merged[0x8001] = 0x50; merged[0x10000] = 0xe9;
  for (let i = 0x10001; i < merged.length; i++) merged[i] = (i * 5) & 0xff;
  const app = espAppImage(merged);
  await con.ota(app);
  assert.deepEqual(st.written, [...app]);
  await con.close();
  assert.ok(ended);
  assert.deepEqual(stream, [false, true]);

  // FC firmware without RADIO_BRIDGE: the passthrough is used instead
  const old = { connected: true, async setStream() {}, async radioBridge() { throw new Error('unsupported command'); }, async radioPassthrough() { return new Uint8Array(0); } };
  const logs = [];
  const con2 = await openFcRadio(old, (m) => logs.push(m));
  assert.equal(con2.transport.constructor.name, 'FcRadioTransport');
  assert.match(logs[0], /no fast radio bridge/);
  await con2.close();
});
