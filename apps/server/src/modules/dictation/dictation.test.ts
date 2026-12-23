import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../testing/temp.ts';
import { MAX_BYTES, MAX_SECONDS, RATE, readWav } from './wav.ts';
import { argsFor, buildFor, EXE, findWhisper, plainText } from './whisper.ts';

function wav(samples: number[] | Int16Array, { rate = RATE, channels = 1, before = Buffer.alloc(0) } = {}): Buffer {
  const data = Buffer.from(Int16Array.from(samples).buffer);
  const head = Buffer.alloc(36);
  head.write('RIFF', 0); head.writeUInt32LE(36 + before.length + data.length, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(channels, 22); head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * channels * 2, 28); head.writeUInt16LE(channels * 2, 32); head.writeUInt16LE(16, 34);
  const d = Buffer.alloc(8);
  d.write('data', 0); d.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, before, d, data]);
}
const tone = (seconds: number, loud: number) => Int16Array.from({ length: seconds * RATE }, (_, i) => Math.round(Math.sin(i / 8) * loud));

test('a recording is read: how long, and whether anybody spoke', () => {
  assert.deepEqual(readWav(wav(tone(2, 8000))), { seconds: 2, silent: false });
  assert.deepEqual(readWav(wav(tone(2, 20))), { seconds: 2, silent: true });
  assert.deepEqual(readWav(wav([])), { seconds: 0, silent: true });
});

test('one short word in a long silence counts as speech', () => {
  const quiet = new Int16Array(20 * RATE);
  quiet.set(tone(1, 3000).subarray(0, RATE / 5), 10 * RATE);
  assert.equal(readWav(wav(quiet))!.silent, false);
});

test('other chunks before the sound are skipped', () => {
  const list = Buffer.concat([Buffer.from('LIST'), Buffer.from([3, 0, 0, 0]), Buffer.from('abc\0')]);
  assert.equal(readWav(wav(tone(1, 8000), { before: list }))?.seconds, 1);
});

test('anything else is refused', () => {
  assert.equal(readWav(Buffer.from('not a recording at all, but long enough to hold a header')), undefined);
  assert.equal(readWav(wav(tone(1, 8000), { rate: 44_100 })), undefined);
  assert.equal(readWav(wav(tone(1, 8000), { channels: 2 })), undefined);
  assert.equal(readWav(wav(tone(1, 8000)).subarray(0, 5000)), undefined, 'cut off');
  assert.equal(readWav(Buffer.alloc(0)), undefined);
});

test('the longest recording fits', () => {
  assert.ok(wav(new Int16Array(MAX_SECONDS * RATE)).length <= MAX_BYTES);
});

test('there is a checked build for each system AtlasOS runs on', () => {
  for (const [p, a] of [['win32', 'x64'], ['win32', 'arm64'], ['linux', 'x64'], ['linux', 'arm64']]) {
    assert.match(buildFor(p, a)?.digest ?? '', /^sha256:[0-9a-f]{64}$/);
  }
  assert.equal(buildFor('darwin', 'arm64'), undefined);
});

test('it counts as installed only with the program and the model', () => {
  const root = tempDir('whisper-');
  assert.equal(findWhisper(root), undefined);
  mkdirSync(join(root, 'b5907'));
  writeFileSync(join(root, 'b5907', EXE), '');
  assert.equal(findWhisper(root), undefined);
  writeFileSync(join(root, 'ggml-small-q5_1.bin'), '');
  assert.deepEqual(findWhisper(root), { exe: join(root, 'b5907', EXE), model: join(root, 'ggml-small-q5_1.bin') });
});

test('the segments whisper prints become one text', () => {
  assert.equal(plainText('\r\n Bitte schau dir den Server an.\r\n Danach die Tests.\r\n'), 'Bitte schau dir den Server an. Danach die Tests.');
  assert.equal(plainText('\n'), '');
  assert.ok(argsFor({ exe: 'x', model: 'm' }, 'a.wav', 8).includes('auto'));
});
