import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classOf, nearest, parseAnsi, plain } from './ansi.ts';

const shape = (text: string) => parseAnsi(text).map((l) => l.map((p) => [p.text, classOf(p.style) ?? '']));

test('colours and marks begin and end where the codes say', () => {
  assert.deepEqual(shape('\x1b[31mbad\x1b[39m ok \x1b[1;32mgood\x1b[0m.'), [[['bad', 'f-red'], [' ok ', ''], ['good', 'f-green bold'], ['.', '']]]);
  assert.deepEqual(shape('\x1b[90mgrey\x1b[m\n\x1b[7;4mx\x1b[27my\x1b[24m'), [[['grey', 'f-grey']], [['x', 'under inv'], ['y', 'under']]]);
  assert.deepEqual(shape('\x1b[2ma\x1b[22mb'), [[['a', 'dim'], ['b', '']]]);
});

test('256 and true colours become the nearest of the few', () => {
  assert.deepEqual(shape('\x1b[38;5;196mr\x1b[38;5;34mg\x1b[38;2;80;120;250mb\x1b[48;5;11;1my\x1b[38;5;240mz'), [[['r', 'f-red'], ['g', 'f-green'], ['b', 'f-blue'], ['y', 'f-blue b-yellow bold'], ['z', 'f-grey b-yellow bold']]]);
  assert.deepEqual([nearest(0, 0, 0), nearest(255, 255, 255), nearest(255, 0, 255), nearest(0, 200, 200)], ['black', 'white', 'magenta', 'cyan']);
});

test('other escape codes vanish, also one that is cut off at the end', () => {
  assert.equal(plain('\x1b[2J\x1b[Ha\x1b[Kb\x1b]0;title\x07c\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\\x1b(Bd\x1b[?25le\x1b=f\x07'), 'abclinkdef');
  for (const cut of ['\x1b', '\x1b[', '\x1b[3', '\x1b[38;5', '\x1b]0;ti']) assert.equal(plain(`done${cut}`), 'done', JSON.stringify(cut));
});

test('a line written again shows as it stood last; Windows line ends are line ends', () => {
  assert.equal(plain('10%\r50%\r100%\r\nnext\r\n'), '100%\nnext');
  assert.equal(plain('10%\r'), '10%', 'until something new comes the old text stays');
  assert.equal(plain('ab\x08c'), 'ac');
  assert.equal(plain('one\n\ntwo\n'), 'one\n\ntwo');
  assert.equal(plain('a\tb'), 'a\tb');
});
