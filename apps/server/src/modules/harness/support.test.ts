import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Item, Session } from '@atlas/protocol';
import { assemble, readBriefing, readInstructions, reportDigest } from './context.ts';
import { claudeKey, claudeMemories } from './native.ts';
import { BEGIN, installPointers, pointerStatus, pointerTargets, pointerText, removePointers } from './pointers.ts';
import { buildReport, readReports, related, search, withSummary } from './tasks.ts';
import { tempDir } from '../../testing/temp.ts';

test('pointers: idempotent, marked, removable, with backup; a missing tool is skipped', () => {
  const home = tempDir('atlas-home-');
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', 'CLAUDE.md'), '# My rules\n\nBe brief.\n');
  const targets = pointerTargets(home);
  const text = pointerText({ charter: 'C:/atlas/harness/charter.md', skill: 'C:/atlas/harness/skill/SKILL.md' });
  const first = installPointers(targets, text, 1);
  assert.equal(first[0].state, 'added');
  assert.ok(first[0].backup && existsSync(first[0].backup));
  assert.equal(first[1].state, 'skipped', '~/.codex does not exist here');
  const after = readFileSync(targets[0].file, 'utf8');
  assert.ok(after.startsWith('# My rules\n\nBe brief.\n\n' + BEGIN));
  assert.equal(installPointers(targets, text, 2)[0].state, 'unchanged');
  assert.equal(installPointers(targets, text.replace('brief', 'x').replace('charter.md', 'charter2.md'), 3)[0].state, 'updated');
  assert.equal(readFileSync(targets[0].file, 'utf8').split(BEGIN).length, 2, 'one block only');
  assert.deepEqual(pointerStatus(targets).map((t) => t.installed), [true, false]);
  assert.equal(removePointers(targets, 4)[0].state, 'removed');
  assert.equal(readFileSync(targets[0].file, 'utf8'), '# My rules\n\nBe brief.\n');
  assert.equal(removePointers(targets, 5)[0].state, 'absent');
  assert.ok(readdirSync(join(home, '.claude')).filter((n) => n.includes('atlas-backup')).length >= 3);
});

test('native memories: Claude Code folder names are matched case-insensitively and read-only', () => {
  const home = tempDir('atlas-home-');
  const proj = 'C:\\Users\\X\\Development\\my.proj';
  const dir = join(home, '.claude', 'projects', 'c--Users-X-Development-my-proj', 'memory');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'MEMORY.md'), '---\nname: x\n---\n- index\n');
  writeFileSync(join(dir, 'pref.md'), 'p'.repeat(2000));
  assert.equal(claudeKey(proj), 'c--users-x-development-my-proj');
  const list = claudeMemories(home, proj);
  assert.deepEqual(list.map((n) => n.name), ['MEMORY', 'pref']);
  assert.equal(list[0].text, '- index');
  assert.ok(list[1].text.length <= 600, 'bounded');
});

test('start context: within the limit, the task last and whole', () => {
  const task = 'Fix the CAN parser so frames with DLC 0 are accepted.\nKeep the API.';
  const out = assemble({
    charter: '# Charter\n\n' + 'rule. '.repeat(400), memory: '- m '.repeat(300), projectName: 'proj',
    briefing: [{ section: 'state', text: 's'.repeat(3000), path: '/p/state.md' }, { section: 'todos', text: 't'.repeat(3000), path: '/p/todos.md' }],
    reports: [{ title: 'old', path: '/p/r.md', text: 'r'.repeat(5000) }], workspace: 'Working folder: /p', task,
  }, 4000);
  assert.ok(out.length <= 4000, `length ${out.length}`);
  assert.ok(out.endsWith(`# YOUR TASK\n\n${task}\n`));
  assert.match(out, /## Harness: the rules/);
  assert.match(out, /shortened to fit/);
  // a task longer than the limit is still whole
  const long = 'x'.repeat(5000);
  assert.ok(assemble({ charter: 'c', memory: '', briefing: [], reports: [], workspace: '', task: long }, 1000).includes(long));
});

test('project instructions: AGENTS.md, else CLAUDE.md, only for a provider that does not read them itself', () => {
  const both = tempDir('atlas-instr-');
  writeFileSync(join(both, 'AGENTS.md'), '# Agents\n\nRun npm test.');
  writeFileSync(join(both, 'CLAUDE.md'), 'Claude rules');
  assert.deepEqual(readInstructions(both, 'local', 1000), [{ source: 'AGENTS.md', text: '# Agents\n\nRun npm test.' }]);
  assert.deepEqual(readInstructions(both, 'claude', 1000), [], 'Claude Code loads CLAUDE.md itself');
  assert.deepEqual(readInstructions(both, 'codex', 1000), [], 'Codex loads AGENTS.md itself');
  const claudeOnly = tempDir('atlas-instr-');
  writeFileSync(join(claudeOnly, 'CLAUDE.md'), 'y'.repeat(500));
  assert.equal(readInstructions(claudeOnly, 'codex', 1000)[0].source, 'CLAUDE.md', 'Codex does not read CLAUDE.md');
  assert.ok(readInstructions(claudeOnly, 'local', 200)[0].text.length <= 200, 'capped like a briefing section');
  assert.deepEqual(readInstructions(claudeOnly, 'claude', 1000), []);
  assert.deepEqual(readInstructions(tempDir('atlas-instr-'), 'local', 1000), []);

  const out = assemble({
    charter: '# Charter\n\nrules', memory: 'memo', projectName: 'proj', briefing: [], reports: [], workspace: '', task: 'do it',
    instructions: [{ source: 'AGENTS.md', text: 'Run npm test.' }, { source: 'the owner (.atlas/atlas.json)', text: 'Answer in German.' }],
  }, 4000);
  assert.match(out, /## Project instructions: proj\n\n### From AGENTS\.md\n\nRun npm test\.\n\n### From the owner \(\.atlas\/atlas\.json\)\n\nAnswer in German\./);
  assert.ok(out.indexOf('## Harness: the rules') < out.indexOf('## Project instructions') && out.indexOf('## Project instructions') < out.indexOf('## Atlas memory'));
  assert.doesNotMatch(assemble({ charter: 'c', memory: '', briefing: [], reports: [], workspace: '', task: 't', instructions: [] }, 4000), /Project instructions/);
});

test('briefing: sections read from .atlas/briefing, header kept short, capped, ordered', () => {
  const p = tempDir('atlas-brief-');
  mkdirSync(join(p, '.atlas', 'briefing'), { recursive: true });
  writeFileSync(join(p, '.atlas', 'briefing', 'ideas.md'), 'an idea');
  writeFileSync(join(p, '.atlas', 'briefing', 'state.md'), '---\nauthor: claude\nupdated: 2026-12-20\n---\nAll green.');
  writeFileSync(join(p, '.atlas', 'briefing', 'todos.md'), 'x'.repeat(500));
  const b = readBriefing(p, 200);
  assert.deepEqual(b.map((s) => s.section), ['state', 'todos', 'ideas']);
  assert.match(b[0].text, /^All green\.\n\n\(by claude, updated 2026-12-20\)$/);
  assert.ok(b[1].text.length <= 200);
});

const sess: Session = { id: 's-42', provider: 'claude', cwd: '/p', title: 'Fix CAN parser', state: 'finished', controllable: true, startedAt: Date.parse('2026-12-20T10:00:00Z'), updatedAt: Date.parse('2026-12-20T10:30:00Z'), project: 'project:p', usage: { turns: 7 } };
const it = (i: Partial<Item> & Pick<Item, 'type'>): Item => ({ id: Math.random().toString(36), session: 's-42', turn: 1, ts: 0, ...i });

test('task report: rule-based facts from the run', () => {
  const root = process.platform === 'win32' ? 'C:\\p' : '/p';
  const r = buildReport({
    session: sess, task: 'Fix the CAN parser for DLC 0 frames', projectRoot: root, projectName: 'p',
    mandate: { id: 'm-1', branch: 'atlas/x', parked: [{ question: 'Bash: git push (always the owner’s decision)' }], endReason: 'the session ended' },
    items: [
      it({ type: 'user', text: 'Fix the CAN parser' }),
      it({ type: 'tool', tool: { name: 'Edit', status: 'ok', files: [join(root, 'src', 'can.c')] } }),
      it({ type: 'tool', tool: { name: 'Bash', status: 'ok', input: { command: 'make test' } } }),
      it({ type: 'tool', tool: { name: 'Bash', status: 'denied', input: { command: 'git push' } } }),
      it({ type: 'tool', tool: { name: 'Bash', status: 'denied', input: { command: 'npm publish' } } }),
      it({ type: 'tool', tool: { name: 'Edit', status: 'denied', files: [join(root, 'README.md')] } }),
      it({ type: 'assistant', text: 'I decided to accept DLC 0 because the spec allows remote frames. Still open: the bootloader path is untested.' }),
    ],
  });
  assert.match(r.markdown, /^---\nsession: s-42/);
  assert.match(r.markdown, /## Goal\n\nFix the CAN parser for DLC 0 frames/);
  assert.match(r.markdown, /`make test` \(ok\)/);
  assert.deepEqual(r.files, ['src/can.c']);
  assert.match(r.decisions[0], /decided to accept DLC 0 because/);
  assert.ok(r.open.some((o) => /Parked: Bash: git push/.test(o)));
  assert.ok(!r.open.some((o) => /Refused or not approved: Bash `git push`/.test(o)), 'a parked call is listed once');
  assert.ok(r.open.some((o) => /Refused or not approved: Bash `npm publish`/.test(o)), 'a refusal outside the parked list is kept');
  assert.ok(r.open.some((o) => /bootloader path is untested/.test(o)));
  const refined = withSummary(r.markdown, 'The parser now accepts DLC 0.');
  assert.match(refined, /## Summary\n\nThe parser now accepts DLC 0\.\n\n## What was done/);
  assert.match(reportDigest(refined), /\*\*Goal:\*\*/);
});

test('task reports: list, search and related', () => {
  const dir = tempDir('atlas-tasks-');
  const r1 = buildReport({ session: sess, task: 'Fix the CAN parser for DLC frames', projectRoot: '/p', projectName: 'p', items: [] });
  const r2 = buildReport({ session: { ...sess, id: 's-43', title: 'Write README', startedAt: sess.startedAt + 1000 }, task: 'Write the README for the flashing tool', projectRoot: '/p', projectName: 'p', items: [] });
  writeFileSync(join(dir, 'a.md'), r1.markdown);
  writeFileSync(join(dir, 'b.md'), r2.markdown);
  const all = readReports([{ dir, project: 'project:p' }]);
  assert.deepEqual(all.map((r) => r.title), ['Write README', 'Fix CAN parser']);
  assert.equal(search(all, 'can parser')[0].session, 's-42');
  assert.equal(search(all, 'nothing-like-this').length, 0);
  assert.equal(related(all, 'The CAN parser drops DLC frames again')[0]?.session, 's-42');
});
