import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lostPaths, MemoryStore, parse, render } from './memory.ts';
import { tempDir } from '../../testing/temp.ts';

function store(limit = 6000) {
  const dir = tempDir('atlas-memory-');
  const proj = join(dir, 'proj');
  mkdirSync(proj);
  const now = { t: Date.parse('2026-12-01T10:00:00Z') };
  const m = new MemoryStore({ dir: join(dir, 'memory'), limit: () => limit, projectPath: (id) => (id === 'project:proj' ? proj : undefined), now: () => now.t });
  return { m, proj, now, dir };
}

test('the file is plain Markdown that survives a round trip and hand edits', () => {
  const text = render([{ id: 'm-1', section: 'owner', text: 'Prefers short German answers', date: Date.parse('2026-12-01T00:00:00Z'), files: [], task: 's-1' }]);
  assert.match(text, /^# Atlas memory/);
  assert.match(text, /## Owner\n\n- Prefers short German answers <!-- id=m-1 date=2026-12-01T00:00:00.000Z task=s-1 -->/);
  const back = parse(text + '\n## Machine\n\n- Hand-written line without metadata\n', 0);
  assert.equal(back.length, 2);
  assert.equal(back[1].section, 'machine');
  assert.match(back[1].id, /^h-/);
});

test('suggestions wait for the owner; confirming adds, dismissing drops', () => {
  const { m } = store();
  const [a, b] = m.propose([
    { section: 'owner', text: 'Commits without agent attribution', files: [] },
    { section: 'projects', text: 'proj: flashing goes through the bootloader in tools/flash', project: 'project:proj', files: ['tools/flash.py'] },
  ]);
  assert.equal(m.list().filter((e) => e.status === 'suggested').length, 2);
  assert.equal(m.entries().length, 0, 'nothing is memory before the owner confirms');
  m.confirm(a.id);
  m.dismiss(b.id);
  assert.deepEqual(m.list().map((e) => [e.text, e.status]), [['Commits without agent attribution', 'active']]);
  assert.equal(m.propose([{ section: 'owner', text: 'Commits without agent attribution', files: [] }]).length, 0, 'no duplicates');
});

test('a new fact replaces the old one', () => {
  const { m } = store();
  const [old] = m.propose([{ section: 'machine', text: 'The local model runs on port 9931', files: [] }]);
  m.confirm(old.id);
  const id = m.entries()[0].id;
  const [neu] = m.propose([{ section: 'machine', text: 'The local model runs on port 9932', files: [], replaces: id }]);
  m.confirm(neu.id);
  assert.deepEqual(m.entries().map((e) => e.text), ['The local model runs on port 9932']);
});

test('hard size limit: confirming or editing past the limit is refused with what to do', () => {
  const { m } = store(600);
  const [a] = m.propose([{ section: 'owner', text: 'x'.repeat(120), files: [] }]);
  m.confirm(a.id);
  const [b] = m.propose([{ section: 'owner', text: 'y'.repeat(200), files: [] }]);
  assert.throws(() => m.confirm(b.id), /limit of 600.*dismiss or shorten/);
  assert.equal(m.suggestions().length, 1, 'the refused suggestion stays suggested');
  assert.throws(() => m.edit(m.entries()[0].id, 'z'.repeat(500)), /limit/);
  assert.ok(m.size() <= 600);
});

test('an entry whose files changed since is marked to check', () => {
  const { m, proj, now } = store();
  writeFileSync(join(proj, 'flash.py'), 'v1');
  const old = new Date('2026-11-01T00:00:00Z');
  utimesSync(join(proj, 'flash.py'), old, old);
  const [e] = m.propose([{ section: 'projects', text: 'proj flashes via flash.py', project: 'project:proj', files: ['flash.py'] }]);
  m.confirm(e.id);
  assert.equal(m.list()[0].status, 'active');
  now.t += 1000;
  writeFileSync(join(proj, 'flash.py'), 'v2');
  const later = new Date('2026-12-05T00:00:00Z');
  utimesSync(join(proj, 'flash.py'), later, later);
  const v = m.list()[0];
  assert.equal(v.status, 'check');
  assert.deepEqual(v.changed, ['flash.py']);
  assert.match(m.forAgents(() => 'proj'), /to check: flash\.py changed since/);
  now.t = Date.parse('2026-12-06T00:00:00Z');
  m.confirm(v.id);
  assert.equal(m.list()[0].status, 'active', 'still true, says the owner');
});

test('an entry whose project or folder is gone is marked to check', () => {
  const dir = tempDir('atlas-memory-');
  const gone = new Set<string>();
  const m = new MemoryStore({ dir, limit: () => 6000, projectPath: () => undefined, projectGone: (id) => gone.has(id) });
  for (const e of m.propose([
    { section: 'projects', text: 'Old builds with make', project: 'project:old', files: ['Makefile'] },
    { section: 'machine', text: `The database lies at ${join(dir, 'sub', 'atlas.db')}.`, files: [] },
    { section: 'machine', text: `Tools are in ${dir}.`, files: [] },
  ])) m.confirm(e.id);
  assert.deepEqual(m.list().map((e) => [e.text.split(' ')[0], e.status]), [['The', 'check'], ['Tools', 'active'], ['Old', 'active']], 'a project out of reach is not gone');
  gone.add('project:old');
  assert.equal(m.list()[2]!.why, 'its project is gone');
  assert.match(m.forAgents(() => undefined), /to check: its project is gone/);
  assert.match(m.forAgents(() => undefined), /to check: .*atlas\.db does not exist/);
  mkdirSync(join(dir, 'sub', 'atlas.db'), { recursive: true });
  assert.equal(m.list()[0]!.status, 'active');
  assert.deepEqual(lostPaths('Settings are at /settings, the site is https://example.org/a/b/c, frontend in apps/web/'), []);
});

test('editing an entry refreshes its date', () => {
  const { m, now } = store();
  const [e] = m.propose([{ section: 'owner', text: 'Likes tables', files: [] }]);
  m.confirm(e.id);
  now.t += 86_400_000;
  const edited = m.edit(m.entries()[0].id, 'Likes compact tables');
  assert.equal(edited.date, now.t);
  assert.match(readFileSync(m.file, 'utf8'), /Likes compact tables/);
});
