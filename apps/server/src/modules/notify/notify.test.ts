import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { AttentionItem, LimitGauge } from '@atlas/protocol';
import { Db } from '../../kernel/db.ts';
import { Announcer, noteFor, summarize } from './announce.ts';
import type { Note } from './announce.ts';
import { Batcher } from './batch.ts';
import type { Timers } from './batch.ts';
import { reached } from './limits.ts';
import { MIGRATIONS, Pusher } from './push.ts';
import { quietUntil } from './quiet.ts';
import { tempDir } from '../../testing/temp.ts';

function fakeClock(start = 0) {
  let now = start;
  const jobs: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  const timers: Timers = {
    set: (fn, ms) => { const id = next++; jobs.push({ at: now + ms, fn, id }); return id; },
    clear: (h) => { const i = jobs.findIndex((j) => j.id === h); if (i >= 0) jobs.splice(i, 1); },
  };
  return {
    timers, now: () => now,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        jobs.sort((a, b) => a.at - b.at);
        const j = jobs[0];
        if (!j || j.at > end) break;
        jobs.shift(); now = j.at; j.fn();
      }
      now = end;
    },
  };
}

const newDb = () => { const d = new Db(join(tempDir('notify-'), 't.db')); d.migrate('notify', MIGRATIONS); return d; };
const at = (h: number, m = 0, day = 22) => new Date(2026, 11, day, h, m).getTime();
const MIN = 60_000;

/** an announcer with its own clock, store and settings */
function world(start = at(12), db = newDb()) {
  const c = fakeClock(start);
  const items = new Map<string, AttentionItem>();
  const sent: Note[] = [];
  const config = { quietHours: { enabled: true, from: '23:00', to: '07:00' }, agentFinished: { enabled: true, minMinutes: 5 } };
  const a = new Announcer({ db, send: (n) => sent.push(n), item: (id) => items.get(id), config: () => config, timers: c.timers, now: c.now });
  const ask = (id: string, kind: AttentionItem['kind'], over: Partial<AttentionItem> = {}) => {
    const item: AttentionItem = { id, kind, title: `T${id}`, options: [], state: 'open', createdAt: c.now(), ...over };
    items.set(id, item);
    a.added(item);
    return item;
  };
  return { c, a, ask, items, sent, config, db };
}

test('batcher: a burst is released once; a steady stream after the maximum wait', () => {
  const c = fakeClock(); const out: string[][] = [];
  const b = new Batcher<string>((x) => out.push(x), 1000, 3000, c.timers, c.now);
  b.add('1'); c.advance(500); b.add('2'); c.advance(999);
  assert.equal(out.length, 0);
  c.advance(2);
  assert.deepEqual(out, [['1', '2']]);
  for (let i = 0; i < 10; i++) { b.add(String(i)); c.advance(600); }
  assert.ok(out.length >= 2);
});

test('every kind of item is one message; level 3 and quiet ones are none', () => {
  for (const kind of ['permission', 'question', 'reminder', 'decision', 'review', 'proposal', 'notice'] as const) {
    const w = world();
    w.ask('1', kind);
    w.c.advance(MIN);
    assert.equal(w.sent.length, 1, kind);
  }
  const w = world();
  w.ask('1', 'suggestion');
  w.ask('2', 'proposal', { data: { batch: true } });
  w.ask('3', 'review', { data: { quiet: true } });
  w.c.advance(MIN);
  assert.equal(w.sent.length, 0);
});

test('blocked work goes out within a second, decisions wait to be collected', () => {
  const w = world();
  w.ask('d', 'decision');
  w.ask('p', 'permission');
  w.c.advance(1000);
  assert.deepEqual(w.sent.map((n) => n.title), ['Approval needed']);
  w.c.advance(5000);
  assert.deepEqual(w.sent.map((n) => n.title), ['Approval needed', 'Decision']);
});

test('what was settled before sending is not sent', () => {
  const w = world();
  w.ask('r', 'review');
  w.items.delete('r');
  w.ask('p', 'permission').state = 'resolved';
  w.ask('l', 'review', { snoozedUntil: at(18) });
  w.c.advance(MIN);
  assert.equal(w.sent.length, 0);
});

test('a message leads to its item, replaces only itself, and names the command', () => {
  const p: AttentionItem = { id: 'att-1', kind: 'permission', title: 'fix tests: Bash', detail: 'npm test\n\nneeds approval', options: [], state: 'open', createdAt: 0 };
  assert.deepEqual(noteFor(p), { title: 'Approval needed', body: 'fix tests: Bash\nnpm test', url: '/?attention=att-1', tag: 'att-1', ttl: 3600 });
  assert.equal(noteFor({ ...p, detail: 'needs approval', data: { command: 'npm run build' } }).body, 'fix tests: Bash\nnpm run build');
  assert.equal(noteFor({ ...p, kind: 'reminder', title: 'Call' }).ttl, 86400);
  assert.equal(noteFor({ ...p, kind: 'decision' }).ttl, 86400);
  const many = summarize([{ ...p, id: 'n', kind: 'notice', title: 'N' }, p])!;
  assert.equal(many.title, '2 things need you');
  assert.equal(many.body, 'fix tests: Bash · N', 'the most urgent is named first');
  assert.equal(many.url, '/?attention=all');
  assert.equal(summarize([]), undefined);
});

test('an approval can be answered from the message: allowed only where all of it can be read there', async () => {
  const options = [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }];
  const p: AttentionItem = { id: 'att-1', kind: 'permission', title: 'fix tests: Bash', session: 's1', options, state: 'open', createdAt: 0, data: { command: 'npm test' } };
  assert.equal(noteFor(p).answer, 'allow');
  for (const command of ['npm test\nrm -r dist', `echo ${'x'.repeat(300)}`]) assert.equal(noteFor({ ...p, data: { command } }).answer, 'deny', command);
  assert.equal(noteFor({ ...p, data: undefined, detail: 'src/a.ts' }).answer, 'deny', 'a changed file: its new text is not in the message');
  assert.equal(noteFor({ ...p, session: undefined }).answer, undefined, 'a request of Atlas');
  assert.equal(noteFor({ ...p, kind: 'question' }).answer, undefined);
  assert.equal(noteFor({ ...p, options: [options[1]] }).answer, undefined);
  const got: string[] = [];
  const pusher = new Pusher(newDb(), async (_s, payload) => { got.push(payload); });
  pusher.subscribe(sub(1));
  await pusher.send(noteFor(p));
  assert.deepEqual(JSON.parse(got[0]), { title: 'Approval needed', body: 'fix tests: Bash\nnpm test', url: '/?attention=att-1', tag: 'att-1', answer: 'allow' });
});

test('quiet hours: across midnight, within a day, off', () => {
  const night = { enabled: true, from: '23:00', to: '07:00' };
  assert.equal(quietUntil(at(22, 59), night), null);
  assert.equal(quietUntil(at(23), night), at(7, 0, 23));
  assert.equal(quietUntil(at(3), night), at(7));
  assert.equal(quietUntil(at(7), night), null);
  assert.equal(quietUntil(at(13), { enabled: true, from: '12:00', to: '14:30' }), at(14, 30));
  assert.equal(quietUntil(at(23), { ...night, enabled: false }), null);
  assert.equal(quietUntil(at(23), { enabled: true, from: '08:00', to: '08:00' }), null);
});

test('in quiet hours level 1 comes through; the rest is one summary at the end without what was settled', () => {
  const w = world(at(23, 30));
  w.ask('p', 'permission'); w.ask('rem', 'reminder');
  w.ask('d1', 'decision'); w.ask('d2', 'decision'); w.ask('r', 'review');
  w.a.finished({ session: 's1', title: 'Long run', ms: 30 * MIN });
  w.c.advance(MIN);
  assert.deepEqual(w.sent.map((n) => n.title), ['2 things need you'], 'approval and reminder');
  w.items.delete('d1');
  w.c.advance(7 * 60 * MIN);
  assert.equal(w.sent.length, 1, 'still quiet at 06:31');
  w.c.advance(30 * MIN);
  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[1].title, 'After quiet hours: 2 things need you, 1 other message');
  assert.match(w.sent[1].body!, /Td2.*Tr.*Long run|Tr.*Td2.*Long run/);
  w.c.advance(24 * 60 * MIN);
  assert.equal(w.sent.length, 2, 'sent once');
});

test('held messages survive a restart and are released when quiet hours are switched off', () => {
  const first = world(at(23, 30));
  first.a.finished({ session: 's1', title: 'Run', ms: 10 * MIN });
  first.a.stop();
  const second = world(at(2, 0, 23), first.db);
  second.a.schedule();
  assert.equal(second.sent.length, 0);
  second.config.quietHours.enabled = false;
  second.a.schedule();
  assert.deepEqual(second.sent.map((n) => [n.title, n.url]), [['Agent finished', '/?run=s1']]);
});

test('a finished agent is pushed only after the set time, and not when switched off', () => {
  const w = world();
  w.a.finished({ session: 's', title: 'short', ms: 4 * MIN });
  assert.equal(w.sent.length, 0);
  w.a.finished({ session: 's', title: 'long', ms: 5 * MIN, project: 'kt-billing' });
  assert.equal(w.sent[0].body, 'long · kt-billing · 5 min');
  w.config.agentFinished.enabled = false;
  w.a.finished({ session: 's', title: 'long', ms: 50 * MIN });
  assert.equal(w.sent.length, 1);
});

test('a limit is reported once per window', () => {
  const db = newDb();
  const now = at(12);
  const gauge = (usedPct: number, resetsAt?: number): LimitGauge => ({ provider: 'claude', window: '5h', usedPct, resetsAt, seenAt: now }) as LimitGauge;
  assert.equal(reached(db, [gauge(94, at(14))], now).length, 0);
  assert.match(reached(db, [gauge(95.4, at(14))], now)[0].text, /^Claude 5-hour limit at 95%, resets at 14:00$/);
  assert.equal(reached(db, [gauge(99, at(14, 1))], now + MIN).length, 0, 'same window, a little jitter');
  assert.equal(reached(db, [gauge(99, at(14))], at(14, 5)).length, 0, 'a value from a window that is over');
  assert.equal(reached(db, [gauge(96, at(19))], at(15)).length, 1, 'next window');
  assert.equal(reached(db, [gauge(96)], at(16)).length, 0, 'without a reset time: once a day');
});

const sub = (n: number | string) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: 'p', auth: 'a' } });

test('sending with no subscription is a silent no-op', async () => {
  const p = new Pusher(newDb(), async () => { throw new Error('must not be called'); });
  assert.deepEqual(await p.send({ title: 'x' }), { sent: 0, removed: 0, failed: 0 });
});

test('gone endpoints are removed, other failures keep the subscription', async () => {
  const p = new Pusher(newDb(), async (s) => {
    if (s.endpoint.endsWith('/1')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    if (s.endpoint.endsWith('/2')) throw Object.assign(new Error('missing'), { statusCode: 404 });
    if (s.endpoint.endsWith('/3')) throw Object.assign(new Error('busy'), { statusCode: 503 });
  });
  for (const n of [1, 2, 3, 4]) p.subscribe(sub(n));
  assert.deepEqual(await p.send({ title: 'x' }), { sent: 1, removed: 2, failed: 1 });
  assert.deepEqual(p.list().map((s) => s.endpoint).sort(), ['https://push.example/3', 'https://push.example/4']);
});

test('subscribing twice keeps one row; the message carries address, tag and lifetime', async () => {
  const got: { payload: string; ttl: number }[] = [];
  const p = new Pusher(newDb(), async (_s, payload, ttl) => { got.push({ payload, ttl }); });
  p.subscribe(sub(1)); p.subscribe(sub(1), 'phone');
  assert.equal(p.list().length, 1);
  await p.send({ title: 'T', url: '/?attention=a', tag: 'a', ttl: 86400 });
  await p.send({ title: 'T' });
  assert.deepEqual(JSON.parse(got[0].payload), { title: 'T', body: '', url: '/?attention=a', tag: 'a' });
  assert.deepEqual(got.map((g) => g.ttl), [86400, 3600]);
});

test('subscriptions are tied to a device and dropped when it is signed out', () => {
  const p = new Pusher(newDb(), async () => {});
  p.subscribe(sub('phone'), 'Phone', 'dev-phone');
  p.subscribe(sub('phone2'), 'Phone 2', 'dev-phone');
  p.subscribe(sub('laptop'), 'Laptop', 'dev-laptop');
  assert.equal(p.removeDevice('dev-phone'), 2);
  assert.deepEqual(p.list().map((s) => s.endpoint), ['https://push.example/laptop']);
  assert.equal(p.removeDevice(''), 0);
  assert.equal(p.removeDevice('unknown'), 0);
  // the same endpoint re-subscribed from another device moves to that device
  p.subscribe(sub('laptop'), undefined, 'dev-tablet');
  assert.equal(p.removeDevice('dev-laptop'), 0);
  assert.equal(p.removeDevice('dev-tablet'), 1);
  assert.equal(p.list().length, 0);
});
