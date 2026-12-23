import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askDrive, hangingCalls, hangs } from './probe.ts';

const turn = () => new Promise((r) => setImmediate(r));

/** a question that is answered from outside */
function question() {
  const q = { asked: 0, answer: (_: string) => {}, ask: () => { q.asked++; return new Promise<string>((r) => { q.answer = r; }); } };
  return q;
}

test('one question at a time per drive; a quick one lets the next follow, errors go to who asked', async () => {
  let open = 0, most = 0;
  const quick = async () => { most = Math.max(most, ++open); await turn(); open--; return 'yes'; };
  assert.deepEqual(await Promise.all([1, 2, 3, 4].map(() => askDrive('C:', false, quick, 1000))), ['yes', 'yes', 'yes', 'yes']);
  assert.equal(most, 1);
  await assert.rejects(askDrive('C:', false, () => Promise.reject(new Error('no')), 1000), /no/);
  assert.equal(await askDrive('C:', false, quick, 1000), 'yes');
});

test('a drive that hangs is not asked again before its answer; the last threads stay free', async () => {
  const p = question(), n = question(), other = question();
  assert.deepEqual(await Promise.all([askDrive('P:', true, p.ask, 20), askDrive('P:', true, p.ask, 20)]), [undefined, undefined]);
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) assert.equal(await askDrive('P:', true, p.ask, 1000), undefined);
  assert.ok(Date.now() - t0 < 500, 'nobody waits for it either');
  assert.deepEqual([p.asked, hangs('P:'), hangs('C:')], [1, true, false]);
  await askDrive('N:', true, n.ask, 20);
  assert.equal(await askDrive('O:', true, other.ask, 20), undefined);
  assert.equal(other.asked, 0, 'no third share');
  assert.equal(await askDrive('C:', false, async () => 'yes', 1000), 'yes', 'a disk still answers');
  p.answer('late'); n.answer('late');
  await turn();
  assert.equal(hangingCalls(), 0);
  assert.equal(await askDrive('P:', true, async () => 'back', 1000), 'back');
});
