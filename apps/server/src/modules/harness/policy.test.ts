import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Mandate, Session } from '@atlas/protocol';
import { FREE_ACTIONS } from '@atlas/protocol';
import type { ToolRequest } from '../../kernel/services.ts';
import { buildZones, DEFAULT_POLICY, evaluate, namedInTask, normalizePolicy, zoneOfIn, zoneSourceOf } from './policy.ts';
import type { Env, PolicyFile } from './policy.ts';
import { tempDir } from '../../testing/temp.ts';

const base = tempDir('atlas-policy-');
const dev = join(base, 'Development');
const proj = join(dev, 'proj');
const other = join(dev, 'other');
const docs = join(base, 'Documents');
const taxes = join(docs, 'Steuern');
const harness = join(base, 'atlas', 'harness');
const worktree = join(base, 'data', 'worktrees', 'proj-m-1');
for (const d of [proj, other, taxes, harness, worktree]) mkdirSync(d, { recursive: true });

const places = [
  { id: 'development', name: 'Development', path: dev, zone: 'work' as const },
  { id: 'documents', name: 'Documents', path: docs, zone: 'read' as const },
];

function env(policy: PolicyFile = DEFAULT_POLICY): Env {
  const p: PolicyFile = { ...policy, zones: [...policy.zones, { path: taxes, zone: 'request', name: 'Steuern' }] };
  return {
    policy: p,
    zones: buildZones({ places, policy: p, resolveProject: (k) => (k === 'other' ? { path: other, name: 'other' } : undefined) }),
    protectedPaths: [harness],
    home: base,
    readFile: (f) => { try { return readFileSync(f, 'utf8'); } catch { return undefined; } },
  };
}

const session: Session = { id: 's-1', provider: 'claude', cwd: proj, title: 't', state: 'running', controllable: true, startedAt: 0, updatedAt: 0, project: 'project:proj' };
const tool = (t: Partial<ToolRequest> & { kind: ToolRequest['kind'] }): ToolRequest => ({ name: t.kind === 'shell' ? 'Bash' : t.kind === 'read' ? 'Read' : 'Edit', input: {}, ...t });
const mandate = (over: Partial<Mandate> = {}): Mandate => ({
  id: 'm-1', session: 's-1', state: 'active', grantedAt: 0, endsAt: Date.now() + 60_000, parked: [],
  scope: { project: 'project:proj' }, minutes: 1, budget: { kind: 'turns', amount: 10 }, worktree, ...over,
});
const decide = (t: ToolRequest, extra: { mandate?: Mandate; task?: string; policy?: PolicyFile; cwd?: string } = {}) =>
  evaluate(env(extra.policy), { session, tool: t, cwd: extra.cwd ?? proj, projectRoot: proj, task: extra.task ?? 'fix the parser', mandate: extra.mandate });

test('zones: deepest source wins, outside is outside', () => {
  const e = env({ ...DEFAULT_POLICY, projects: { other: { zone: 'read' } } });
  assert.equal(zoneOfIn(e, join(proj, 'src', 'a.ts')), 'work');
  assert.equal(zoneOfIn(e, join(docs, 'letter.pdf')), 'read');
  assert.equal(zoneOfIn(e, join(taxes, '2025.pdf')), 'request');
  assert.equal(zoneOfIn(e, join(other, 'x')), 'read');
  assert.equal(zoneOfIn(e, join(base, 'elsewhere', 'x')), 'outside');
  assert.equal(zoneOfIn(e, dev + '2'), 'outside', 'a sibling with a common prefix is not inside');
});

test('zones: Windows paths compare case-insensitively', { skip: process.platform !== 'win32' }, () => {
  assert.equal(zoneOfIn(env(), join(proj, 'SRC').toUpperCase()), 'work');
});

test('zones: a place named through a link or mapped drive holds the paths it really leads to', () => {
  // like P:\home\… → \\host\share\home\…: realpath gives the paths asked about their real location
  const real = join(base, 'share', 'Development');
  const link = join(base, 'P-drive');
  mkdirSync(join(real, 'comfyos', 'src'), { recursive: true });
  symlinkSync(real, link, 'junction');
  const e: Env = { ...env(), zones: buildZones({ places: [...places, { id: 'remote', name: 'Remote', path: link, zone: 'read' }], policy: DEFAULT_POLICY, resolveProject: () => undefined }) };
  const project = join(link, 'comfyos');
  assert.equal(zoneOfIn(e, project), 'read', 'the start context said "outside" here');
  assert.equal(zoneOfIn(e, join(project, 'src', 'main.py')), 'read');
  const s = { ...session, cwd: project };
  const read = evaluate(e, { session: s, tool: tool({ kind: 'read', files: [join(project, 'src', 'main.py')] }), cwd: project, projectRoot: project, task: 'look' });
  assert.equal(read.decision, 'allow', 'its own files are its own');
  const edit = evaluate(e, { session: s, tool: tool({ kind: 'edit', files: [join(project, 'src', 'main.py')] }), cwd: project, projectRoot: project, task: 'fix' });
  assert.match(edit.reason, /read-only/, 'and the read zone holds for them');
});

test('named in task: by name, folder or path', () => {
  const src = zoneSourceOf(join(taxes, 'a.pdf'), env().zones)!;
  assert.ok(namedInTask('sort my steuern folder', src));
  assert.ok(namedInTask(`look at ${taxes.replace(/\\/g, '/')}`, src));
  assert.ok(!namedInTask('fix the parser', src));
});

test('reads: own project and read zones allowed, request zone only when named, elsewhere asked', () => {
  assert.equal(decide(tool({ kind: 'read', files: [join(proj, 'a.ts')] })).decision, 'allow');
  assert.equal(decide(tool({ kind: 'read', files: [join(docs, 'x.md')] })).decision, 'allow');
  assert.equal(decide(tool({ kind: 'read', files: [join(taxes, 'x.pdf')] })).decision, 'deny');
  assert.equal(decide(tool({ kind: 'read', files: [join(taxes, 'x.pdf')] }), { task: 'summarise the Steuern documents' }).decision, 'allow');
  assert.equal(decide(tool({ kind: 'read', files: [join(other, 'x.ts')] })).decision, 'ask');
  assert.equal(decide(tool({ kind: 'read', files: [join(base, 'secret')] })).decision, 'ask');
  assert.equal(decide(tool({ kind: 'read', files: [join(other, 'x.ts')] }), { policy: { ...DEFAULT_POLICY, defaults: { ...DEFAULT_POLICY.defaults, readOtherProjects: 'allow' } } }).decision, 'allow');
});

test('edits: asked in the project, allowed inside a mandate, never outside', () => {
  const inside = tool({ kind: 'edit', files: [join(proj, 'a.ts')] });
  const d = decide(inside);
  assert.equal(d.decision, 'ask');
  assert.ok(d.liftable);
  const inWt = tool({ kind: 'edit', files: [join(worktree, 'a.ts')] });
  assert.equal(decide(inWt, { mandate: mandate(), cwd: worktree }).decision, 'allow');
  // the owner's checkout stays the owner's while the mandate works in its worktree
  const main = decide(inside, { mandate: mandate(), cwd: worktree });
  assert.equal(main.decision, 'deny');
  assert.ok(main.park && /Parked/.test(main.reason));
  const out = decide(tool({ kind: 'edit', files: [join(other, 'a.ts')] }), { mandate: mandate(), cwd: worktree });
  assert.equal(out.decision, 'deny');
  assert.ok(out.park);
  assert.equal(decide(tool({ kind: 'edit', files: [join(other, 'a.ts')] })).decision, 'ask');
  assert.equal(decide(tool({ kind: 'edit', files: [join(taxes, 'a.txt')] })).decision, 'deny');
  assert.equal(decide(tool({ kind: 'edit' })).decision, 'ask', 'unknown files are asked');
});

test('edits: the harness and git internals are the owner’s, even inside the project', () => {
  const d = decide(tool({ kind: 'edit', files: [join(harness, 'policy.json')] }), { mandate: mandate(), cwd: worktree });
  assert.equal(d.decision, 'deny');
  assert.ok(d.park);
  assert.equal(decide(tool({ kind: 'edit', files: [join(proj, '.git', 'config')] })).decision, 'ask');
  assert.equal(decide(tool({ kind: 'edit', files: [join(proj, '.git', 'hooks', 'pre-push')] })).liftable, false);
});

test('read-only project: edits are asked and a mandate does not lift them', () => {
  const p = { ...DEFAULT_POLICY, projects: { other: { zone: 'read' as const } } };
  const d = evaluate(env(p), { session: { ...session, cwd: other }, tool: tool({ kind: 'edit', files: [join(other, 'a.ts')] }), cwd: other, projectRoot: other, task: '', mandate: mandate({ worktree: other }) });
  assert.equal(d.decision, 'deny');
  assert.ok(d.park);
});

test('shell: read-only allowed, work asked (mandate lifts), owner never lifted', () => {
  assert.equal(decide(tool({ kind: 'shell', command: 'git status' })).decision, 'allow');
  const work = decide(tool({ kind: 'shell', command: 'git add -A && git commit -m x' }));
  assert.equal(work.decision, 'ask');
  assert.ok(work.liftable);
  assert.equal(decide(tool({ kind: 'shell', command: 'git add -A && git commit -m x' }), { mandate: mandate(), cwd: worktree }).decision, 'allow');
  const push = decide(tool({ kind: 'shell', command: 'git push' }), { mandate: mandate(), cwd: worktree });
  assert.equal(push.decision, 'deny');
  assert.match(push.reason, /Parked/);
  assert.match(push.park!, /git push/);
  const push2 = decide(tool({ kind: 'shell', command: 'git push' }));
  assert.equal(push2.decision, 'ask');
  assert.equal(push2.liftable, false);
  assert.match(push2.reason, /owner/);
});

test('shell: reading outside the project through a command is asked', () => {
  assert.equal(decide(tool({ kind: 'shell', command: `cat ${join(base, 'secret').replace(/\\/g, '/')}` })).decision, 'ask');
  assert.equal(decide(tool({ kind: 'shell', command: `cat "${join(docs, 'a.md')}"` })).decision, 'allow');
});

test('shell: writing outside the project via a redirection is not lifted by a mandate', () => {
  const d = decide(tool({ kind: 'shell', command: `echo x > "${join(other, 'x.txt')}"` }), { mandate: mandate(), cwd: worktree });
  assert.equal(d.decision, 'deny');
  assert.ok(d.park);
});

test('mandate expiry: an expired or revoked mandate no longer allows anything', () => {
  const t = tool({ kind: 'edit', files: [join(worktree, 'a.ts')] });
  assert.equal(decide(t, { mandate: mandate({ endsAt: Date.now() - 1 }), cwd: worktree }).decision, 'ask');
  assert.equal(decide(t, { mandate: mandate({ state: 'revoked' }), cwd: worktree }).decision, 'ask');
});

test('tools: deny list, allow list, unknown tools asked, network asked unless allowed', () => {
  assert.equal(decide({ name: 'memory', kind: 'other', input: {} }).decision, 'deny');
  assert.equal(decide({ name: 'TodoWrite', kind: 'other', input: {} }).decision, 'allow');
  assert.equal(decide({ name: 'mcp__x__delete', kind: 'other', input: {} }).decision, 'ask');
  assert.equal(decide({ name: 'WebFetch', kind: 'network', input: {} }).decision, 'ask');
  assert.equal(decide({ name: 'WebFetch', kind: 'network', input: {} }, { mandate: mandate(), cwd: worktree }).decision, 'allow');
});

test('policy file: lenient reading with problems reported', () => {
  const { policy, problems } = normalizePolicy({ defaults: { editInProject: 'allow', network: 'sometimes' }, zones: [{ path: 'x' }], mandate: { maxMinutes: -1 } });
  assert.equal(policy.defaults.editInProject, 'allow');
  assert.equal(policy.defaults.network, 'ask');
  assert.equal(problems.length, 3);
  assert.equal(normalizePolicy('nope').problems.length, 1);
  const shipped = normalizePolicy(JSON.parse(readFileSync(join(import.meta.dirname, '../../../../../harness/policy.json'), 'utf8')));
  assert.deepEqual(shipped.problems, [], 'the shipped policy.json is valid');
});

// ───────── what a run needs beside its project, and what stays the owner's ─────────

const tmp = join(base, 'tmp');
const programs = join(base, 'Programs');
const keys = join(base, '.ssh');
const signin = join(proj, 'data', 'access');
for (const d of [tmp, programs, keys, signin]) mkdirSync(d, { recursive: true });
const wide = (policy: PolicyFile = DEFAULT_POLICY): Env => ({ ...env(policy), scratch: [tmp], readable: [programs], secrets: [keys, signin] });
const loop = { rules: Object.fromEntries(FREE_ACTIONS.map((a) => [a.id, a.level])) as Record<string, 'allow' | 'ask' | 'never'>, commands: [] };
const judge = (t: ToolRequest, extra: { mandate?: Mandate; free?: boolean } = {}) =>
  evaluate(wide(), { session, tool: t, cwd: proj, projectRoot: proj, task: 'fix the parser', mandate: extra.mandate, ...(extra.free ? { free: loop } : {}) });
const modes = (t: ToolRequest) => [judge(t).decision, judge(t, { free: true }).decision, judge(t, { mandate: mandate() }).decision];

test('a run reads what its own program keeps about its work in this folder, without a question', () => {
  const slug = proj.replace(/[^a-zA-Z0-9]/g, '-');
  const own = join(base, '.claude', 'projects', slug, 'abc', 'tool-results', 'toolu_1.txt');
  assert.deepEqual(modes(tool({ kind: 'read', files: [own] })), ['allow', 'allow', 'allow']);
  assert.deepEqual(modes(tool({ kind: 'shell', command: `grep -c usage "${own}" | cut -c1-260` })), ['allow', 'allow', 'allow']);
  // another project's store is not its own
  const foreign = join(base, '.claude', 'projects', 'C--elsewhere', 'abc.jsonl');
  assert.equal(judge(tool({ kind: 'read', files: [foreign] })).decision, 'ask');
  assert.equal(judge(tool({ kind: 'edit', files: [own] })).decision, 'ask', 'reading only');
});

test('the temporary folder is the run\'s to use: read, write and tidy up; installed programs are read', () => {
  const f = join(tmp, 'out.txt');
  assert.deepEqual(modes(tool({ kind: 'read', files: [f] })), ['allow', 'allow', 'allow']);
  assert.deepEqual(modes(tool({ kind: 'edit', files: [f] })), ['allow', 'allow', 'allow']);
  assert.deepEqual(modes(tool({ kind: 'shell', command: `rm "${f}"` })), ['allow', 'allow', 'allow']);
  assert.deepEqual(modes(tool({ kind: 'read', files: [join(programs, 'node', 'README.md')] })), ['allow', 'allow', 'allow']);
  assert.equal(judge(tool({ kind: 'edit', files: [join(programs, 'node', 'x.js')] })).decision, 'ask', 'programs are not written');
  // tidying up there does not cover what lies elsewhere
  assert.notEqual(judge(tool({ kind: 'shell', command: `rm "${f}" "${join(proj, 'a.ts')}"` }), { free: true }).decision, 'allow');
  assert.notEqual(judge(tool({ kind: 'shell', command: `rm "${join(other, 'a.ts')}"` }), { free: true }).decision, 'allow');
});

test('keys and sign-in data are asked every time: in the project, in a loop, under a mandate', () => {
  for (const f of [join(keys, 'id_ed25519'), join(signin, 'access.json')]) {
    for (const t of [tool({ kind: 'read', files: [f] }), tool({ kind: 'shell', command: `cat "${f}"` }), tool({ kind: 'edit', files: [f] })]) {
      const [steps, free, m] = [judge(t), judge(t, { free: true }), judge(t, { mandate: mandate() })];
      assert.equal(steps.decision, 'ask', f);
      assert.ok(!steps.scopes, 'not for the session');
      assert.equal(free.decision, 'ask', f);
      assert.equal(free.action, undefined, 'no rule of the loop allows it');
      assert.equal(m.decision, 'deny', f);
      assert.ok(m.park);
    }
  }
});

test('the agent program\'s own settings in the project are the owner\'s: they can run commands without a question', () => {
  for (const f of [join(proj, '.claude', 'settings.json'), join(proj, '.claude', 'settings.local.json')]) {
    assert.deepEqual(modes(tool({ kind: 'edit', files: [f] })), ['ask', 'ask', 'deny']);
  }
  assert.equal(judge(tool({ kind: 'edit', files: [join(proj, '.claude', 'notes.md')] }), { free: true }).decision, 'allow');
});

test('"for this session" names what it covers; what is the owner\'s decision has no such answer', () => {
  const scopes = (t: ToolRequest) => judge(t).scopes;
  assert.deepEqual(scopes(tool({ kind: 'edit', files: [join(proj, 'a.ts')] })), ['edit']);
  assert.deepEqual(scopes(tool({ kind: 'shell', command: 'git add a.ts' })), ['work']);
  assert.deepEqual(scopes(tool({ kind: 'read', files: [join(base, 'elsewhere', 'x.txt')] })), ['read-outside']);
  assert.deepEqual(scopes(tool({ kind: 'shell', command: `cat "${join(base, 'elsewhere', 'x.txt')}"` })), ['read-outside']);
  assert.deepEqual(scopes({ name: 'mcp__files__list', kind: 'other', input: {} }), ['tool:mcp__files__list']);
  assert.equal(scopes(tool({ kind: 'shell', command: 'git push' })), undefined);
  assert.equal(scopes(tool({ kind: 'edit', files: [join(base, 'elsewhere', 'x.txt')] })), undefined);
  assert.equal(scopes(tool({ kind: 'shell', command: `rm -rf "${join(proj, 'src')}"` })), undefined);
  assert.equal(scopes(tool({ kind: 'edit', files: [join(proj, 'a.ts'), join(harness, 'charter.md')] })), undefined);
});

test('a place the owner registered keeps its rule inside the temporary folder too', () => {
  const e: Env = { ...wide(), scratch: [base] };
  const d = evaluate(e, { session, tool: tool({ kind: 'read', files: [join(taxes, '2025.pdf')] }), cwd: proj, projectRoot: proj, task: 'fix the parser' });
  assert.equal(d.decision, 'deny');
  assert.equal(evaluate(e, { session, tool: tool({ kind: 'edit', files: [join(other, 'a.ts')] }), cwd: proj, projectRoot: proj, task: 'x' }).decision, 'ask');
});

test('how freely an agent of Atlas works is put to the owner once per task, unless the owner set a standing choice', () => {
  assert.equal(DEFAULT_POLICY.freeHand.byAtlas, 'ask');
  assert.equal(normalizePolicy({ version: 1, freeHand: { byAtlas: 'free' } }).policy.freeHand.byAtlas, 'free');
  assert.equal(normalizePolicy({ version: 1, freeHand: { byAtlas: 'steps' } }).policy.freeHand.byAtlas, 'steps');
});
