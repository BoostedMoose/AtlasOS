import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canMove, create, move, parse, serialize, titleKey, TransitionError } from './proposal.ts';
import type { Proposal, Review } from './proposal.ts';

const T0 = Date.parse('2026-12-21T10:00:00.000Z');

function sample(): Proposal {
  return create({ title: 'Add a panel that shows disk usage per place', text: 'A dock panel listing places with used and free space.\n\nUses `machine.status`.', why: 'Drives fill up unnoticed.', size: 'small', source: 'owner' }, T0);
}

test('a new proposal is suggested, with a guessed kind and its first history entry', () => {
  const p = sample();
  assert.match(p.id, /^p-[0-9a-f]{8}$/);
  assert.equal(p.status, 'suggested');
  assert.equal(p.kind, 'panel');
  assert.equal(p.size, 'small');
  assert.deepEqual(p.history, [{ ts: T0, status: 'suggested', by: 'owner' }]);
  assert.equal(create({ title: 'Add a module hello with one action', source: 'core' }).kind, 'module');
  assert.equal(create({ title: 'Speed up the file walker', source: 'core', size: 'huge' }).size, 'unknown');
  assert.throws(() => create({ title: '   ', source: 'owner' }), TransitionError);
});

test('serialize and parse round-trip every field, including the review', () => {
  const p = sample();
  move(p, 'building', 'owner', 'provider local', T0 + 1000);
  Object.assign(p, { provider: 'local', session: 's-1', mandate: 'm-1', branch: 'proposal/p-1', worktree: 'C:/data/wt', base: 'a'.repeat(40), attempt: 1 });
  const review: Review = {
    at: T0 + 5000, branch: 'proposal/p-1', base: 'a'.repeat(40), head: 'b'.repeat(40), commits: ['bbbbbbb Add disk panel'],
    files: [{ file: 'apps/web/src/panels/disks/index.tsx', status: 'A', added: 80, deleted: 0 }],
    checks: [{ name: 'types: web', command: 'tsc -p apps/web --noEmit', level: 'fail', summary: '1 type error | in index.tsx', output: 'x.tsx(1,1): error TS1: ```nope```\n', seconds: 1.2 }],
    passed: false, agent: { session: 's-1', state: 'finished', summary: 'Done.\n\n```ts\ncode\n```' },
  };
  p.review = review;
  move(p, 'ready', 'system', 'checks failed: types: web', T0 + 6000);
  const text = serialize(p);
  assert.match(text, /^---\nid: p-/);
  assert.match(text, /## Why\n\nDrives fill up unnoticed\./);
  const plain = (x: unknown) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(plain(parse(text)), plain(p));
});

test('a hand-written file without optional fields parses; unknown header keys and extra sections survive', () => {
  const text = `---
id: p-handmade
title: Show the git branch of every project in the list
status: suggested
priority: high
---

# Show the git branch of every project in the list

## Why

I keep forgetting which branch I am on.

## My notes

Look at projects/git.ts first.
`;
  const p = parse(text);
  assert.equal(p.id, 'p-handmade');
  assert.equal(p.kind, 'improvement');
  assert.equal(p.size, 'unknown');
  assert.equal(p.source, 'owner');
  assert.equal(p.why, 'I keep forgetting which branch I am on.');
  assert.equal(p.change, '');
  assert.deepEqual(p.extra, { priority: 'high' });
  assert.match(p.notes, /## My notes\n\nLook at projects\/git\.ts first\./);
  const again = parse(serialize(p));
  assert.equal(again.notes, p.notes);
  assert.equal(again.extra.priority, 'high');
  assert.equal(again.why, p.why);
});

test('parse explains what is wrong with a broken file', () => {
  assert.throws(() => parse('no header here'), /header between --- lines/);
  assert.throws(() => parse('---\ntitle: x\n---\n'), /no id/);
  assert.throws(() => parse('---\nid: p-12345678\n---\n'), /no title/);
  assert.equal(parse('---\nid: p-12345678\n---\n\n# Title from the heading\n').title, 'Title from the heading');
  assert.equal(parse('---\ntitle: From the file name\n---\n', 'p-abcdef12').id, 'p-abcdef12');
  assert.equal(parse('\uFEFF---\r\nid: p-1\r\ntitle: t\r\nstatus: nonsense\r\n---\r\n').status, 'suggested');
});

test('status transitions: only the allowed moves, with a plain explanation otherwise', () => {
  const ok: [string, string][] = [
    ['suggested', 'building'], ['suggested', 'dismissed'], ['building', 'ready'], ['building', 'failed'], ['building', 'dismissed'],
    ['ready', 'ready'], ['ready', 'accepted'], ['ready', 'dismissed'], ['failed', 'building'], ['failed', 'dismissed'],
  ];
  for (const [a, b] of ok) assert.ok(canMove(a as never, b as never), `${a} → ${b}`);
  const no: [string, string][] = [
    ['suggested', 'accepted'], ['suggested', 'ready'], ['building', 'accepted'], ['ready', 'building'], ['failed', 'accepted'],
    ['accepted', 'dismissed'], ['accepted', 'building'], ['dismissed', 'suggested'], ['dismissed', 'building'],
  ];
  for (const [a, b] of no) assert.ok(!canMove(a as never, b as never), `${a} → ${b}`);

  const p = sample();
  assert.throws(() => move(p, 'accepted', 'owner'), (e: Error) => e instanceof TransitionError && /suggested; it cannot become accepted \(from here: building, dismissed\)/.test(e.message));
  move(p, 'dismissed', 'owner', undefined, T0 + 1);
  assert.throws(() => move(p, 'building', 'owner'), /cannot become building any more/);
  assert.equal(p.history.length, 2);
  assert.equal(p.updated, T0 + 1);
});

test('the only way to accepted goes through building and ready', () => {
  // breadth-first over the move table: every path from suggested to accepted passes building and then ready
  const states = ['suggested', 'building', 'ready', 'accepted', 'dismissed', 'failed'] as const;
  const paths: string[][] = [];
  const walk = (path: string[]) => {
    const last = path[path.length - 1];
    if (last === 'accepted') return void paths.push(path);
    if (path.length > 6) return;
    for (const s of states) if (s !== last && canMove(last as never, s)) walk([...path, s]);
  };
  walk(['suggested']);
  assert.ok(paths.length > 0);
  for (const path of paths) {
    const r = path.lastIndexOf('ready');
    assert.equal(path[path.length - 2], 'ready', path.join(' → '));
    assert.ok(path.lastIndexOf('building') < r, path.join(' → '));
  }
});

test('titleKey recognises the same idea written differently', () => {
  assert.equal(titleKey('Add a `hello` module!'), titleKey('add a hello module'));
  assert.notEqual(titleKey('Add a hello module'), titleKey('Add a hello panel'));
});
