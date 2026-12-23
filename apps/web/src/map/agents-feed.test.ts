import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AtlasEvent, Thing } from '@atlas/protocol';
import { ago, Feed, lastLine, MOST, told } from './agents-feed.ts';
import { Crew, doingOf, lineOf, QUIET, speaks } from './agents-model.ts';

const agent = (id: string, x: Partial<Thing> = {}): Thing =>
  ({ id: `agent:${id}`, kind: 'agent', name: id, parent: 'project:p', state: 'running', summary: '', source: 't', updatedAt: 1000, attrs: { provider: 'claude', startedAt: 1 }, ...x });
const map = (...l: Thing[]) => new Map(l.map((t) => [t.id, t]));
const ev = (thing: string, data: AtlasEvent['data'], ts: number, text = ''): AtlasEvent => ({ id: ts, ts, type: 'agent.tool', thing, text, data });
const e = (ts: number, text: string) => ({ ts, what: 'read' as const, text, add: 0, del: 0 });

test('the chronicle keeps the order of time, tells the same thing once and forgets the oldest', () => {
  const f = new Feed();
  f.add('a', e(30, 'Read c'));
  f.add('a', e(10, 'Read a'));
  f.add('a', e(20, 'Read b'));
  f.add('a', e(20, 'Read b'));
  assert.deepEqual(f.of('a').map((x) => x.text), ['Read a', 'Read b', 'Read c']);
  for (let i = 0; i < MOST + 5; i++) f.add('a', e(100 + i, `Read ${i}`));
  assert.equal(f.of('a').length, MOST);
  assert.equal(f.of('a')[MOST - 1].text, `Read ${MOST + 4}`);
  f.keep(new Set(['b']));
  assert.equal(f.of('a').length, 0);
});

test('thinking and writing are one entry each for as long as they go on', () => {
  const f = new Feed();
  f.say('a', 'think', 'first', 10);
  f.say('a', 'think', 'first thought', 11);
  f.say('a', 'write', 'An', 12);
  f.say('a', 'write', 'An answer', 13);
  assert.deepEqual(f.of('a').map((x) => [x.what, x.text]), [['think', 'first thought'], ['write', 'An answer']]);
  // a tool call ends it: what is written afterwards is something new
  f.add('a', { ts: 14, what: 'edit', text: 'Edit x.ts', add: 2, del: 1 });
  f.say('a', 'write', 'More', 15);
  assert.deepEqual(f.of('a').map((x) => x.what), ['think', 'write', 'edit', 'write']);
});

test('words for an entry, the last line of a text and how long ago', () => {
  assert.equal(told({ ts: 0, what: 'run', text: 'Bash', add: 0, del: 0 }), 'ran a command');
  assert.equal(told({ ts: 0, what: 'edit', text: 'Edit x.ts', add: 0, del: 0 }), 'Edit x.ts');
  assert.equal(told({ ts: 0, what: 'think', text: '', add: 0, del: 0 }), 'thinking');
  assert.equal(lastLine('One.\n\nTwo  lines here\n---\n'), 'Two lines here');
  assert.equal(lastLine('A long enough line\nab'), 'A long enough line ab');
  assert.ok(lastLine('word '.repeat(60), 40).length <= 40);
  assert.deepEqual([ago(1000), ago(12_000), ago(240_000), ago(7200_000)], ['now', '12 s', '4 min', '2 h']);
});

test('an agent that writes says so until a tool call or a silence ends it', () => {
  const c = new Crew(), t = agent('a', { summary: 'Read x' }), now = Date.now();
  c.data(map(t), []);
  c.event(ev(t.id, { tool: 'Read', files: ['C:\\p\\x.ts'] }, now - 50, 'Read x.ts'));
  const m = c.mates.get(t.id)!, rev = c.rev;
  assert.equal(doingOf(m), 'read');
  assert.equal(c.voice({ thing: t.id, phase: 'think', text: 'How is this\nmeasured', n: 20, ts: now - 40 }), true);
  assert.ok(c.rev > rev, 'the map hears that it began');
  assert.equal(doingOf(m), 'think');
  assert.equal(lineOf(m), 'thinking');
  assert.equal(c.voice({ thing: t.id, phase: 'think', text: 'How is this\nmeasured here', n: 25, ts: now - 30 }), false, 'more of the same is no news');
  assert.equal(c.voice({ thing: t.id, phase: 'write', text: 'I move\nthe check', n: 16, ts: now - 20 }), true);
  assert.equal(lineOf(m), 'I move the check');
  assert.equal(speaks(m, Date.now() + QUIET + 1), null, 'silent for too long');
  assert.deepEqual(c.feed.of(t.id).map((x) => x.what), ['read', 'think', 'write']);
  // the next tool call is what it does now
  c.event(ev(t.id, { tool: 'Edit', files: ['C:\\p\\x.ts'], add: 3, del: 1 }, now - 10, 'Edit x.ts'));
  assert.equal(m.voice, null);
  assert.equal(doingOf(m), 'edit');
  assert.equal(lineOf(m), 'Edit x.ts +3 −1');
  // words that are older than what it does now are not taken
  assert.equal(c.voice({ thing: t.id, phase: 'write', text: 'late', n: 4, ts: now - 15 }), false);
  assert.equal(m.voice, null);
});

test('nobody speaks who is not at work, and Atlas speaks in its own conversation', () => {
  const c = new Crew(), t = agent('a', { state: 'waiting' }), atlas: Thing = { id: 'core:atlas', kind: 'core', name: 'Atlas', state: 'running', source: 't', updatedAt: 1, attrs: {} };
  c.data(map(t, atlas), []);
  c.voice({ thing: t.id, phase: 'write', text: 'x', n: 1, ts: Date.now() });
  assert.equal(doingOf(c.mates.get(t.id)!), null);
  assert.equal(c.voice({ thing: atlas.id, phase: 'write', text: 'x', n: 1, ts: Date.now() }), false);
  assert.equal(c.voice({ thing: 'agent:gone', phase: 'write', text: 'x', n: 1, ts: Date.now() }), false);
});
