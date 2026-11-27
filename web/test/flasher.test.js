import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHex } from '../src/flasher/hex.js';
import { parseMemoryLayout } from '../src/flasher/dfu.js';

test('parse Intel HEX with extended linear address', () => {
  const hex = [
    ':020000040800F2',
    ':10000000000102030405060708090A0B0C0D0E0F78',
    ':0400100010111213A6',
    ':04000005080001C12D',
    ':00000001FF',
  ].join('\n');
  const img = parseHex(hex);
  assert.equal(img.segments.length, 1);
  assert.equal(img.segments[0].address, 0x08000000);
  assert.equal(img.size, 20);
  assert.equal(img.segments[0].data[19], 0x13);
  assert.equal(img.start, 0x080001c1);
});

test('reject bad checksum', () => {
  assert.throws(() => parseHex(':0400100010111213A7\n:00000001FF'), /checksum/);
});

test('parse STM32F7 DfuSe layout', () => {
  const l = parseMemoryLayout('@Internal Flash  /0x08000000/04*016Kg,01*064Kg,03*128Kg');
  assert.equal(l.sectors.length, 8);
  assert.equal(l.sectors[4].start, 0x08010000);
  assert.equal(l.sectors[4].size, 65536);
  assert.equal(l.end, 0x08080000);
  assert.ok(l.sectors[0].erasable && l.sectors[0].writable);
});
