import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AtlasEvent, Session } from '@atlas/protocol';
import { Db } from '../../kernel/db.ts';
import { Store } from '../../kernel/store.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import {
  cochangePairs, DAY, evidence, isActive, linkPairs, MINUTE, nameMatcher, needlesFor, pathsInCommand, sessionPairs, signalsOf, WINDOW_MS,
} from './observe.ts';
import type { Resolver } from './observe.ts';
import { Observed } from './observed.ts';
import { MIGRATIONS } from './schema.ts';
import { tempDir } from '../../testing/temp.ts';

const ROOT = resolve(tmpdir(), 'dev');
const P = (name: string) => join(ROOT, name);
const projects = ['vinet-arm', 'vinet-hub', 'kt-billing', 'spatialos'];

const resolver = (apps: Resolver['apps'] = []): Resolver => ({
  project: (path) => projects.find((n) => path === P(n) || path.startsWith(P(n) + (process.platform === 'win32' ? '\\' : '/'))) && `project:${projects.find((n) => path === P(n) || path.startsWith(P(n) + (process.platform === 'win32' ? '\\' : '/')))}`,
  named: (ref) => (projects.includes(ref.replace(/^project:/, '')) ? `project:${ref.replace(/^project:/, '')}` : undefined),
  mentioned: nameMatcher(projects.map((n) => ({ id: `project:${n}`, names: [n] }))),
  apps,
});

test('a read in another project touches both; edits are marked', () => {
  const s = signalsOf({ name: 'Read', files: [join(P('vinet-hub'), 'src', 'can.c')] }, 'project:vinet-arm', P('vinet-arm'), resolver());
  assert.deepEqual(s.touches, [{ project: 'project:vinet-hub', edit: false }]);
  const e = signalsOf({ name: 'Edit', files: [join(P('vinet-arm'), 'a.c')] }, 'project:vinet-arm', P('vinet-arm'), resolver());
  assert.deepEqual(e.touches, [{ project: 'project:vinet-arm', edit: true }]);
  const codex = signalsOf({ name: 'apply_patch', files: [join(P('kt-billing'), 'x.py')] }, 'project:vinet-arm', P('vinet-arm'), resolver());
  assert.equal(codex.touches[0].edit, true);
});

test('handoffs: briefing writes, agent launches and Atlas dispatches are strong', () => {
  const brief = signalsOf({ name: 'Write', files: [join(P('vinet-hub'), '.atlas', 'briefing', 'todos.md')] }, 'project:vinet-arm', P('vinet-arm'), resolver());
  assert.deepEqual(brief.handoffs, [{ to: 'project:vinet-hub', strong: true, how: 'wrote into its briefing or tasks' }]);
  const launch = signalsOf({ name: 'Bash', input: { command: `cd ${P('vinet-hub')} && codex exec "fix the tests"` } }, 'project:vinet-arm', P('vinet-arm'), resolver());
  assert.deepEqual(launch.handoffs.map((h) => [h.to, h.strong]), [['project:vinet-hub', true]]);
  assert.deepEqual(launch.touches, [{ project: 'project:vinet-hub', edit: false }]);
  const dispatch = signalsOf({ name: 'mcp__atlas__agent_dispatch', input: { project: 'kt-billing', task: 'x' } }, 'project:vinet-arm', undefined, resolver());
  assert.equal(dispatch.handoffs[0].to, 'project:kt-billing');
  assert.equal(dispatch.handoffs[0].strong, true);
  const self = signalsOf({ name: 'mcp__atlas__agent_dispatch', input: { project: 'vinet-arm' } }, 'project:vinet-arm', undefined, resolver());
  assert.equal(self.handoffs.length, 0, 'work in the own project is no handoff');
  const plain = signalsOf({ name: 'Bash', input: { command: 'git -C ../vinet-hub log -3' } }, 'project:vinet-arm', P('vinet-arm'), resolver());
  assert.deepEqual(plain.touches, [{ project: 'project:vinet-hub', edit: false }]);
  assert.equal(plain.handoffs.length, 0, 'reading the other repository is no handoff');
});

test('apps: an address is a weak use, starting it a strong one, its own project does not count', () => {
  const apps = [{ id: 'app:comfyui', needles: needlesFor('http://127.0.0.1:8188') }, { id: 'app:homeapp', needles: needlesFor('http://localhost:4000'), project: 'project:vinet-arm' }];
  assert.ok(apps[0].needles.includes('localhost:8188'));
  const curl = signalsOf({ name: 'Bash', input: { command: 'curl -s http://localhost:8188/queue && curl localhost:4000' } }, 'project:vinet-arm', P('vinet-arm'), resolver(apps));
  assert.deepEqual(curl.uses, [{ app: 'app:comfyui', strong: false, how: 'called its address' }]);
  const start = signalsOf({ name: 'mcp__atlas__app_start', input: { app: 'comfyui' } }, 'project:vinet-arm', undefined, resolver(apps));
  assert.deepEqual(start.uses.map((u) => [u.app, u.strong]), [['app:comfyui', true]]);
});

test('paths in command lines: absolute, POSIX and ../ relative', () => {
  const cwd = P('vinet-arm');
  const found = pathsInCommand(`type "${join(P('vinet-hub'), 'README.md')}" && ls ../kt-billing/src && cat /home/owner/x.txt`, cwd);
  assert.ok(found.includes(join(P('vinet-hub'), 'README.md')));
  assert.ok(found.includes(resolve(cwd, '../kt-billing/src')));
  assert.ok(found.some((f) => f.endsWith('x.txt')) || process.platform === 'win32');
});

test('names: only distinctive project names count, as whole words', () => {
  const m = nameMatcher([{ id: 'project:vinet-arm', names: ['vinet-arm'] }, { id: 'project:core', names: ['core'] }, { id: 'project:kt', names: ['kt'] }]);
  assert.deepEqual(m('Port the CAN driver from vinet-arm to the hat'), ['project:vinet-arm']);
  assert.deepEqual(m('see vinet-arm-old'), [], 'a longer name is a different name');
  assert.deepEqual(m('the core of kt'), [], 'short and common names are ignored');
});

const now = Date.UTC(2026, 11, 21, 12);

test('session pairs: counted per session, survey sessions left out, old sessions fade', () => {
  const rows = [
    { session: 's1', project: 'a', last: now - DAY, edited: 0 }, { session: 's1', project: 'b', last: now - DAY, edited: 0 },
    { session: 's2', project: 'a', last: now - 2 * DAY, edited: 1 }, { session: 's2', project: 'b', last: now - 2 * DAY, edited: 1 },
    ...['a', 'b', 'c', 'd', 'e', 'f'].map((p) => ({ session: 'survey', project: p, last: now, edited: 0 })),
    { session: 'old', project: 'a', last: now - WINDOW_MS - DAY, edited: 0 }, { session: 'old', project: 'c', last: now - WINDOW_MS - DAY, edited: 0 },
  ];
  const pairs = sessionPairs(rows, now);
  assert.equal(pairs.length, 1);
  assert.deepEqual([pairs[0].from, pairs[0].to, pairs[0].count, pairs[0].strong], ['a', 'b', 2, 1]);
  assert.deepEqual(pairs[0].keys, ['s1', 's2'], 'newest first');
  assert.ok(isActive(pairs[0]));
  const one = sessionPairs(rows.filter((r) => r.session === 's1'), now);
  assert.equal(isActive(one[0]), false, 'one session that only looked is not enough');
  const edited = sessionPairs(rows.filter((r) => r.session === 's2'), now);
  assert.equal(isActive(edited[0]), true, 'one session that edited both is');
  assert.match(evidence(pairs[0], now, (id) => id), /^2 sessions touched both in the last 30 days \(1 edited both\), last yesterday/);
});

test('handoffs and uses: one strong or two weak; rows outside the window fade', () => {
  const row = (key: string, ts: number, strong: number) => ({ kind: 'handoff', a: 'project:a', b: 'project:b', key, ts, strong, note: strong ? 'started an agent there' : 'named it in the task' });
  const weak = linkPairs([row('s1', now - DAY, 0)], now);
  assert.equal(isActive(weak[0]), false);
  const twoWeak = linkPairs([row('s1', now - DAY, 0), row('s2', now - 3 * DAY, 0)], now);
  assert.equal(isActive(twoWeak[0]), true);
  assert.match(evidence(twoWeak[0], now, (id) => id.slice(8)), /2 sessions in a named b in their work/);
  const strong = linkPairs([row('s1', now - DAY, 1)], now);
  assert.equal(isActive(strong[0]), true);
  assert.match(evidence(strong[0], now, (id) => id.slice(8)), /1 session in a handed work to b: started an agent there, last yesterday/);
  assert.equal(linkPairs([row('s1', now - WINDOW_MS - 1, 1)], now).length, 0, 'faded');
  const mem = linkPairs([{ kind: 'memory', a: 'project:b', b: 'project:a', key: 'm1', ts: now - 400 * DAY, strong: 1, note: 'both use common/vinet.dbc' }], now);
  assert.deepEqual([mem[0].from, mem[0].to], ['project:a', 'project:b'], 'symmetric kinds are ordered');
  assert.ok(isActive(mem[0]), 'memory lives as long as the entry');
  assert.equal(evidence(mem[0], now, (x) => x), 'memory entry "both use common/vinet.dbc" concerns both');
});

test('cochange: three occasions on two days, counted once per working stretch', () => {
  const m = (t: number) => Math.floor(t / MINUTE);
  const day = (d: number, h: number, min = 0) => Date.UTC(2026, 11, 21 - d, h, min);
  const rows = [
    // day 3: both changed, twice within the same hour (one occasion)
    { project: 'a', minute: m(day(3, 9)) }, { project: 'b', minute: m(day(3, 9, 4)) }, { project: 'a', minute: m(day(3, 9, 30)) }, { project: 'b', minute: m(day(3, 9, 35)) },
    // day 2, two separate stretches
    { project: 'a', minute: m(day(2, 9)) }, { project: 'b', minute: m(day(2, 9, 8)) },
    { project: 'a', minute: m(day(2, 15)) }, { project: 'b', minute: m(day(2, 15, 2)) },
    // b alone, too far from any a edit
    { project: 'b', minute: m(day(1, 20)) },
  ];
  const [p] = cochangePairs(rows, now);
  assert.deepEqual([p.from, p.to, p.count, p.days], ['a', 'b', 3, 2]);
  assert.ok(isActive(p));
  assert.match(evidence(p, now, (x) => x), /changed within 10 minutes of each other on 3 occasions \(2 days\)/);
  const two = cochangePairs(rows.filter((r) => r.minute < m(day(2, 12))), now);
  assert.equal(isActive(two[0]), false, 'twice is coincidence');
});

test('cochange: an always-busy project does not pair with everything it overlaps', () => {
  const m = (t: number) => Math.floor(t / MINUTE);
  const rows = [];
  for (let d = 1; d <= 20; d++) for (const h of [8, 11, 14, 17, 20]) rows.push({ project: 'busy', minute: m(Date.UTC(2026, 11, 21 - d, h)) });
  for (const d of [2, 5, 9]) rows.push({ project: 'quiet', minute: m(Date.UTC(2026, 11, 21 - d, 11, 3)) });
  const [p] = cochangePairs(rows, now);
  assert.equal(p.count, 3);
  assert.ok((p.share ?? 1) < 0.25);
  assert.equal(isActive(p), false);
});

// ── the SQLite-backed engine ──

function harness(db: Db, store: Store) {
  const r = resolver();
  const ctx = {
    id: 'insight', db, store,
    config: { value: { places: [{ id: 'dev', name: 'Dev', path: ROOT, kind: 'projects', zone: 'work' }], machine: { id: 'ws', name: 'ws' } } },
    log: { info() {}, warn() {}, error() {} },
    actions: { has: () => false },
    use: (name: string) => (name === 'projects'
      ? {
          forPath: (p: string) => { const id = r.project(p); return id ? store.things.get(id) : undefined; },
          resolve: (ref: string) => { const id = r.named(ref); return id ? store.things.get(id) : undefined; },
          pathOf: (id: string) => P(id.slice(8)),
          relationDecision: (from: string, to: string, kind: string) => (from === 'project:kt-billing' && kind === 'session' ? 'dismissed' : undefined),
        }
      : undefined),
  };
  return ctx as unknown as ModuleContext;
}

test('engine: counts survive a restart, relations appear once, and fade when old', () => {
  const db = new Db(join(tempDir('insight-'), 't.db'));
  db.migrate('insight', MIGRATIONS);
  const store = new Store(db);
  const events: AtlasEvent[] = [];
  store.on('relation.found', (e) => events.push(e));
  for (const n of projects) store.upsert({ id: `project:${n}`, kind: 'project', name: n, source: 'projects', attrs: { path: P(n), slug: n } });
  const session = (id: string, project: string): Session => ({ id, provider: 'claude', project: `project:${project}`, cwd: P(project), title: `work ${id}`, state: 'idle', controllable: false, startedAt: now, updatedAt: now });
  for (const s of [session('s1', 'vinet-arm'), session('s2', 'vinet-arm'), session('s3', 'kt-billing')]) store.sessions.set(s.id, s);

  const t = Date.now() - DAY;
  const settled = Date.now() - 3600_000;
  const one = new Observed(harness(db, store), settled);
  one.call('s1', t, { name: 'Read', files: [join(P('vinet-hub'), 'can.c')] });
  one.call('s1', t, { name: 'Read', files: [join(P('vinet-hub'), 'can.c')] });
  one.recompute();
  assert.equal([...store.relations.values()].filter((r) => r.source === 'insight').length, 0, 'one look is not enough');

  // a restart: a new engine on the same database keeps counting
  const two = new Observed(harness(db, store), settled);
  two.call('s2', t + 1000, { name: 'Grep', files: [join(P('vinet-hub'), 'src')] });
  two.call('s3', t, { name: 'Read', files: [join(P('vinet-arm'), 'x.c')] });
  two.call('s3', t, { name: 'Read', files: [join(P('vinet-hub'), 'x.c')] });
  two.recompute();
  const rels = [...store.relations.values()].filter((r) => r.source === 'insight');
  assert.deepEqual(rels.map((r) => [r.kind, r.from, r.to, r.origin]), [['session', 'project:vinet-arm', 'project:vinet-hub', 'observed']]);
  assert.match(rels[0].evidence ?? '', /^3 sessions touched both in the last 30 days, last yesterday \("work s/);
  assert.equal(events.length, 1);
  assert.equal(events[0].thing, 'project:vinet-arm');
  assert.equal(events[0].to, 'project:vinet-hub');
  assert.ok(!rels.some((r) => r.from === 'project:kt-billing'), 'dismissed by the owner');

  two.recompute();
  new Observed(harness(db, store), settled).recompute();
  new Observed(harness(db, store)).recompute();
  assert.equal(events.length, 1, 'announced once, also after a restart');

  // a month later nothing has renewed the evidence: the relation fades
  two.recompute(Date.now() + WINDOW_MS + DAY);
  assert.equal([...store.relations.values()].filter((r) => r.source === 'insight').length, 0);
});
