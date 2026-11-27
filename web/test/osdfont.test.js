import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeMcm, decodeMcm, glyphToBytes, bytesToGlyph, charCode, fontChecksum, GLYPH_PX, SYMBOLS } from '../src/shared/osdfont.js';
import { osdElements, OSD_SAMPLE } from '../src/shared/osd.js';
import { makeDefaults } from '../src/shared/defaults.js';
import { FcSim } from '../src/sim/fc-sim.js';
import { FrameParser, encodeFrame } from '../src/shared/msp.js';
import { CMD } from '../src/shared/constants.js';

const rand = () => Uint8Array.from({ length: GLYPH_PX }, () => Math.floor(Math.random() * 3));

test('glyph <-> MAX7456 bytes roundtrip', () => {
  const g = rand();
  assert.deepEqual(bytesToGlyph(glyphToBytes(g)), g);
});

test('.mcm roundtrip and Betaflight-style layout', () => {
  const glyphs = Array.from({ length: 256 }, rand);
  const mcm = encodeMcm(glyphs);
  const lines = mcm.trim().split(/\r\n/);
  assert.equal(lines[0], 'MAX7456');
  assert.equal(lines.length, 1 + 256 * 64);
  assert.equal(lines[55], '01010101', 'padding bytes are transparent');
  const back = decodeMcm(mcm);
  assert.equal(fontChecksum(back), fontChecksum(glyphs));
  // an all-transparent glyph is 01010101 everywhere, like an empty Betaflight char
  const blank = encodeMcm(Array.from({ length: 256 }, () => new Uint8Array(GLYPH_PX))).split(/\r\n/);
  assert.ok(blank.slice(1, 65).every((l) => l === '01010101'));
});

test('every character the OSD elements emit has a glyph code', () => {
  const cfg = makeDefaults();
  const ctx = { units: 'metric', name: 'PRS-1', rails: cfg.power.rails, pyro: cfg.recovery.pyro, cells: 2, home: { lat: 40.88, lon: -119.12 }, message: 'REC TIMEOUT' };
  const missing = new Set();
  for (const e of osdElements(cfg.power.rails)) for (const ch of e.render(OSD_SAMPLE, ctx) || '') if (charCode(ch) === 0x3f && ch !== '?') missing.add(ch);
  assert.deepEqual([...missing], []);
  assert.equal(new Set(SYMBOLS.map((s) => s.code)).size, SYMBOLS.length, 'symbol codes unique');
});

test('font upload over MSP lands in the simulated OSD chip, refused when armed', () => {
  const frames = [];
  const parser = new FrameParser((f) => frames.push(f));
  const sim = new FcSim({ seedLogs: false, send: (b) => parser.push(b) });
  const glyphs = Array.from({ length: 256 }, rand);
  for (let c = 0; c < 256; c++) sim.receive(encodeFrame(CMD.OSD_FONT_WRITE, Uint8Array.of(c, ...glyphToBytes(glyphs[c]))));
  assert.equal(fontChecksum(sim.osdFont), fontChecksum(glyphs));
  for (let i = 0; i < 1000; i++) sim.tick(10);
  sim.command({ cmd: 'arm' });
  frames.length = 0;
  sim.receive(encodeFrame(CMD.OSD_FONT_WRITE, Uint8Array.of(0, ...new Uint8Array(54))));
  assert.equal(frames.find((f) => f.cmd === CMD.OSD_FONT_WRITE).dir, 0x21, 'error reply while armed');
});
