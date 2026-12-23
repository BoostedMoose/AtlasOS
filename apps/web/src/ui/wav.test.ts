import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addSpoken, encodeWav } from './wav.ts';

test('a recording becomes WAV with one channel', () => {
  const v = new DataView(encodeWav([Float32Array.of(0, 1, -1, 2), Float32Array.of(0, 1, 0, 2)]));
  const tag = (at: number) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
  assert.deepEqual([tag(0), tag(8), tag(12), tag(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.deepEqual([v.byteLength, v.getUint32(4, true), v.getUint32(40, true)], [52, 44, 8]);
  assert.deepEqual([v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true)], [1, 16_000, 16]);
  assert.deepEqual([0, 1, 2, 3].map((i) => v.getInt16(44 + i * 2, true)), [0, 32767, -16383, 32767], 'mixed, and too loud is cut off');
});

test('an empty recording is still a file', () => {
  assert.equal(encodeWav([]).byteLength, 44);
});

test('what was said is added to what was typed', () => {
  assert.equal(addSpoken('', 'Hallo.'), 'Hallo.');
  assert.equal(addSpoken('Hallo.', 'Wie geht es?'), 'Hallo. Wie geht es?');
  assert.equal(addSpoken('Liste:\n', 'Milch'), 'Liste:\nMilch');
  assert.equal(addSpoken('Hallo.', ''), 'Hallo.');
});
