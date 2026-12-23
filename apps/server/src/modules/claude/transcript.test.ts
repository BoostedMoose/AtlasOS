import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { JsonlTail, headLines, parseLine, titleOf } from './transcript.ts';
import type { Meta, Step } from './transcript.ts';
import { tempDir } from '../../testing/temp.ts';

const sid = '11111111-2222-3333-4444-555555555555';
const base = { sessionId: sid, cwd: 'C:\\work\\demo', entrypoint: 'cli', isSidechain: false };
const L = (o: object) => JSON.stringify(o);

const lines = [
  L({ type: 'session-owner', sessionId: sid, via: 'login' }),
  L({ ...base, type: 'user', uuid: 'u1', timestamp: '2026-12-21T10:00:00.000Z', message: { role: 'user', content: 'Fix the parser\nplease' } }),
  L({ ...base, type: 'user', uuid: 'm1', isMeta: true, timestamp: '2026-12-21T10:00:00.100Z', message: { role: 'user', content: '<local-command-caveat>x</local-command-caveat>' } }),
  L({ ...base, type: 'assistant', uuid: 'a1', timestamp: '2026-12-21T10:00:01.000Z', message: { model: 'claude-opus-5-5', role: 'assistant', content: [{ type: 'thinking', thinking: 'Look first.', signature: 's' }] } }),
  L({ ...base, type: 'assistant', uuid: 'a2', timestamp: '2026-12-21T10:00:02.000Z', message: { model: 'claude-opus-5-5', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'src/p.ts' } }] } }),
  '{"type":"user", this line is broken',
  L({ ...base, type: 'user', uuid: 'r1', timestamp: '2026-12-21T10:00:03.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'file body' }] }] } }),
  L({ ...base, type: 'assistant', uuid: 'a3', isSidechain: true, timestamp: '2026-12-21T10:00:03.500Z', message: { role: 'assistant', content: [{ type: 'text', text: 'subagent noise' }] } }),
  L({ ...base, type: 'assistant', uuid: 'a4', timestamp: '2026-12-21T10:00:04.000Z', message: { model: 'claude-opus-5-5', role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }),
  L({ type: 'ai-title', aiTitle: 'Parser fix', sessionId: sid }),
  L({ ...base, type: 'user', uuid: 'u2', timestamp: '2026-12-21T10:01:00.000Z', message: { role: 'user', content: [{ type: 'text', text: '<command-name>/clear</command-name>\n<command-args></command-args>' }] } }),
  '',
  'not json at all',
];

test('lines become steps and session facts; malformed lines are skipped', () => {
  const meta: Meta = {};
  const steps: Step[] = lines.flatMap((l) => parseLine(l, meta));
  assert.deepEqual(steps.map((s) => s.kind), ['user', 'thinking', 'tool', 'result', 'assistant', 'user']);
  assert.equal(meta.sessionId, sid);
  assert.equal(meta.cwd, 'C:\\work\\demo');
  assert.equal(meta.model, 'claude-opus-5-5');
  assert.equal(meta.firstPrompt, 'Fix the parser\nplease');
  assert.equal(meta.aiTitle, 'Parser fix');
  assert.equal(meta.startedAt, Date.parse('2026-12-21T10:00:00.000Z'));
  const tool = steps[2] as Extract<Step, { kind: 'tool' }>;
  assert.equal(tool.id, 'toolu_1');
  assert.deepEqual(tool.input, { file_path: 'src/p.ts' });
  const result = steps[3] as Extract<Step, { kind: 'result' }>;
  assert.equal(result.toolUseId, 'toolu_1');
  assert.equal(result.output, 'file body');
  assert.equal((steps[5] as { text: string }).text, '/clear');
  assert.equal(titleOf(meta, 'demo'), 'Parser fix');
  assert.equal(titleOf({ firstPrompt: '\n  Fix the parser\nplease' }, 'demo'), 'Fix the parser');
  assert.equal(titleOf({}, 'demo'), 'demo');
});

test('the tail reader returns only complete lines and remembers its offset', () => {
  const dir = tempDir('atlas-tail-');
  try {
    const file = join(dir, 's.jsonl');
    writeFileSync(file, lines[0] + '\n' + lines[1] + '\n' + lines[3].slice(0, 20));
    const t = new JsonlTail(file);
    assert.deepEqual(t.read(), [lines[0], lines[1]]);
    assert.deepEqual(t.read(), [], 'the partial line waits');
    appendFileSync(file, lines[3].slice(20) + '\r\n' + lines[4] + '\n');
    assert.deepEqual(t.read(), [lines[3], lines[4]]);
    assert.equal(t.offset, statSync(file).size);

    const fromEnd = JsonlTail.fromEnd(file, lines[4].length + 5);
    assert.deepEqual(fromEnd.read(), [lines[4]], 'a start mid-line skips the partial first line');
    const exact = JsonlTail.fromEnd(file, lines[4].length + 1);
    assert.deepEqual(exact.read(), [lines[4]], 'a start on a line boundary keeps that line');

    assert.deepEqual(headLines(file, 10_000).length, 4);
    const small = new JsonlTail(file);
    assert.deepEqual(small.read(10), [], 'a line longer than the read size is skipped');
    assert.ok(small.offset > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the owner's real transcripts parse without errors (read-only)", () => {
  const root = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
  if (!existsSync(root)) return;
  const files = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())
    .flatMap((d) => readdirSync(join(root, d.name)).filter((n) => n.endsWith('.jsonl')).map((n) => join(root, d.name, n)))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs).slice(0, 5);
  for (const f of files) {
    const meta: Meta = {};
    const t = JsonlTail.fromEnd(f, 512 * 1024);
    let n = 0;
    for (const l of t.read()) n += parseLine(l, meta).length;
    assert.ok(meta.sessionId, f);
    assert.ok(typeof titleOf(meta, 'x') === 'string');
    assert.ok(n >= 0);
  }
});

test('a subagent\'s own file is read as steps; in the main file its lines stay out', () => {
  const line = L({ ...base, type: 'assistant', uuid: 's1', isSidechain: true, timestamp: '2026-12-21T10:00:03.500Z', message: { role: 'assistant', content: [{ type: 'text', text: 'found it' }] } });
  assert.deepEqual(parseLine(line, {}), []);
  assert.deepEqual(parseLine(line, {}, true).map((s) => s.kind), ['assistant']);
});
