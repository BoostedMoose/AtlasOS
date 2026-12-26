import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownerWish, requestTool, tighten, toolFor, ToolNames, trimResult } from './tools.ts';
import type { ActionInfo } from '@atlas/protocol';
import { digest, systemPrompt } from './prompt.ts';

test('action names map to valid tool names and back', () => {
  const names = new ToolNames(['agent.dispatch', 'app.start', 'todo.add', 'knowledge.search', 'modules.list']);
  assert.equal(names.tool('agent.dispatch'), 'agent_dispatch');
  assert.equal(names.action('agent_dispatch'), 'agent.dispatch');
  for (const a of ['agent.dispatch', 'app.start', 'todo.add', 'knowledge.search', 'modules.list']) {
    const t = names.tool(a)!;
    assert.match(t, /^[a-zA-Z0-9_-]{1,64}$/);
    assert.equal(names.action(t), a);
  }
});

test('tolerant reverse mapping: dotted name, functions. prefix, case', () => {
  const names = new ToolNames(['agent.list', 'app.open']);
  assert.equal(names.action('agent.list'), 'agent.list');
  assert.equal(names.action('functions.agent_list'), 'agent.list');
  assert.equal(names.action('Agent_List'), 'agent.list');
  assert.equal(names.action('attention_resolve'), undefined);
});

test('collisions get distinct tool names', () => {
  const names = new ToolNames(['a.b_c', 'a_b.c', 'a.b.c']);
  const tools = ['a.b_c', 'a_b.c', 'a.b.c'].map((a) => names.tool(a)!);
  assert.equal(new Set(tools).size, 3);
  for (const a of ['a.b_c', 'a_b.c', 'a.b.c']) assert.equal(names.action(names.tool(a)!), a);
});

test('long and odd names stay within the allowed pattern', () => {
  const long = 'x.' + 'y'.repeat(100);
  const names = new ToolNames([long, 'weird name/with:chars']);
  assert.match(names.tool(long)!, /^[a-zA-Z0-9_-]{1,64}$/);
  assert.match(names.tool('weird name/with:chars')!, /^[a-zA-Z0-9_-]{1,64}$/);
  assert.equal(names.action(names.tool(long)!), long);
});

test('tool schemas are compact', () => {
  const t = toolFor({
    name: 'agent.dispatch', description: 'Start a coding agent on a task inside one project. ' + 'More words. '.repeat(40),
    params: { type: 'object', properties: { project: { type: 'string', description: 'project name or id' }, tags: { type: 'array' } }, required: ['project'] },
  }, 'agent_dispatch');
  assert.equal(t.function.name, 'agent_dispatch');
  assert.ok(t.function.description.length <= 221);
  assert.deepEqual((t.function.parameters as any).required, ['project']);
  assert.deepEqual((t.function.parameters as any).properties.tags.items, { type: 'string' });
  assert.equal(tighten('One. Two. Three.', 10), 'One. Two.');
});

test('results are trimmed to the budget with a note', () => {
  const list = Array.from({ length: 500 }, (_, i) => ({ id: `s-${i}`, title: 'x'.repeat(100), extra: null }));
  const text = trimResult(list, 3000);
  assert.ok(text.length <= 3000, `length ${text.length}`);
  assert.match(text, /more/);
  assert.doesNotThrow(() => JSON.parse(text));
  assert.equal(trimResult({ ok: true, v: null }, 100), '{"ok":true}');
  assert.equal(trimResult(null), '{"ok":true}');
  const article = { title: 'SPI', text: 'a'.repeat(20000) };
  const t2 = trimResult(article, 5000);
  assert.ok(t2.length <= 5000);
  assert.equal(JSON.parse(t2).title, 'SPI');
});

test('system prompt is stable and carries the authority rules', () => {
  const a = systemPrompt({ language: 'de', knowledge: true, timeZone: 'Europe/Berlin' });
  assert.equal(a, systemPrompt({ language: 'de', knowledge: true, timeZone: 'Europe/Berlin' }));
  assert.match(a, /cannot approve/);
  assert.match(a, /German/);
  assert.match(a, /knowledge_search/);
  assert.doesNotMatch(systemPrompt({ language: 'en', knowledge: false, timeZone: 'UTC' }), /knowledge_search/);
});

test('digest lists state compactly', () => {
  const now = new Date(2026, 11, 21, 21, 30);
  const d = digest({
    now, timeZone: 'Europe/Berlin',
    projects: [{ id: 'project:vinet-arm', kind: 'project', name: 'vinet-arm', attrs: { slug: 'vinet-arm', lastActivity: 5 }, source: 'p', updatedAt: 0 }],
    sessions: [{ id: 's-1', provider: 'codex', project: 'project:vinet-arm', cwd: '/x', title: 'fix tests', state: 'running', controllable: true, startedAt: 0, updatedAt: 0, step: 'Bash npm test' }],
    apps: [{ id: 'app:comfyui', kind: 'app', name: 'ComfyUI', state: 'stopped', attrs: {}, source: 'a', updatedAt: 0 }],
    attention: [{ id: 'a1', kind: 'permission', title: 'fix tests: Bash', options: [], state: 'open', createdAt: 0 }],
    todos: [{ text: 'Pinbelegung prüfen', project: 'project:vinet-hub' }],
  });
  assert.match(d, /2026-12-21T21:30/);
  assert.match(d, /s-1 codex on vinet-arm: running/);
  assert.match(d, /ComfyUI \(comfyui\) stopped/);
  assert.match(d, /\[permission, urgent\] fix tests: Bash/);
  assert.match(d, /Pinbelegung prüfen" \[vinet-hub\]/);
});

test('digest: a project shows its display name and aliases beside the slug; Atlas is told to say where an agent works', () => {
  const d = digest({
    now: new Date(2026, 11, 22, 9, 0), timeZone: 'Europe/Berlin', sessions: [], apps: [], attention: [],
    projects: [
      { id: 'project:spatialos', kind: 'project', name: 'spatialos', attrs: { slug: 'spatialos', aliases: ['AtlasOS', 'Atlas'], lastActivity: 9 }, source: 'p', updatedAt: 0 },
      { id: 'project:devserver.comfyos', kind: 'project', name: 'ComfyOS', attrs: { slug: 'comfyos', aliases: [], lastActivity: 5 }, source: 'p', updatedAt: 0 },
      { id: 'project:kt', kind: 'project', name: 'Kartentisch', attrs: { slug: 'kt', lastActivity: 1 }, source: 'p', updatedAt: 0 },
    ],
  });
  assert.match(d, /: spatialos \(AtlasOS, Atlas\), comfyos, kt \(Kartentisch\)$/m, 'a name that only differs in case or punctuation adds nothing');
  assert.match(systemPrompt({ language: 'de', knowledge: false, timeZone: 'UTC' }), /After agent_dispatch, say in your reply which project and folder/);
});

test('digest: most urgent first with session and age; only what ended counts as ended, failures first', () => {
  const now = new Date(2026, 11, 21, 21, 30);
  const t = now.getTime();
  const session = (id: string, state: 'idle' | 'finished' | 'failed', ago: number) => ({ id, provider: 'claude' as const, cwd: '/x', title: `run ${id}`, state, controllable: true, startedAt: 0, updatedAt: t - ago });
  const d = digest({
    now, timeZone: 'Europe/Berlin', projects: [], apps: [],
    sessions: [session('s-idle', 'idle', 1000), session('s-done', 'finished', 5 * 60_000), session('s-bad', 'failed', 2 * 3_600_000)],
    attention: [
      { id: 'a1', kind: 'suggestion', title: 'An idea', options: [], state: 'open', createdAt: t },
      { id: 'a2', kind: 'question', title: 'Drop the table?', session: 's-done', options: [], state: 'open', createdAt: t - 20 * 60_000 },
      { id: 'a3', kind: 'review', title: 'Put off', options: [], state: 'open', createdAt: t, snoozedUntil: t + 1000 },
    ],
  });
  assert.match(d, /Waiting for the owner \(2, most urgent first\):\n- \[question, urgent\] Drop the table\? \(session s-done\), for 20 min\n- \[suggestion, optional\] An idea/);
  assert.match(d, /Recently ended: s-bad claude on \? failed 2 h ago, "run s-bad"; s-done claude on \? finished 5 min ago/);
  assert.match(d, /s-done claude on \? finished 5 min ago, free,/);
  assert.match(d, /\nFree agents: s-idle claude on \? 1 min ago, "run s-idle"\n/, 'waits for more work: not ended, but there to be used');
  assert.doesNotMatch(d.split('Free agents')[0], /s-idle/);
});

test('Atlas keeps to the language of the settings, and knows where its settings are', () => {
  const said = (language: string, more = {}) => systemPrompt({ language, knowledge: false, timeZone: 'UTC', ...more });
  assert.match(said('de'), /reply in German \(say du, never Sie\), also when the owner's message/);
  assert.match(said('en'), /reply in English, also when/);
  assert.doesNotMatch(said('de', { once: true }), /settings_show/);
  assert.match(said('de', { once: true, handed: [{ name: 'settings.show', grant: 'yes' }] }), /settings_show lists them[\s\S]*action "config\.set"/);
});

test('questions about the present get the hint to search, questions about this computer do not', async () => {
  const { wantsWeb } = await import('./prompt.ts');
  for (const q of ['Wie wird das Wetter morgen?', 'Regnet es heute in Hamburg?', 'Was kostet eine RTX 5090?', 'latest Python release?', 'such mal nach Hotels']) assert.equal(wantsWeb(q), true, q);
  for (const q of ['Welche Apps laufen?', 'Starte ComfyUI', 'Erinnere mich morgen um neun', 'Was braucht mich gerade?', 'suche die Datei motion']) assert.equal(wantsWeb(q), false, q);
  assert.match(systemPrompt({ language: 'de', knowledge: true, web: true, timeZone: 'UTC' }), /web_search/);
  assert.doesNotMatch(systemPrompt({ language: 'de', knowledge: true, timeZone: 'UTC' }), /web_search|the web/);
});

test('one tool for what is the owner\'s alone, understood however a model writes it', () => {
  const once: Pick<ActionInfo, 'name' | 'description' | 'params'>[] = [{ name: 'file.delete', description: 'Delete a file.', params: { type: 'object' as const, properties: { path: { type: 'string' as const } }, required: ['path'] } },
    { name: 'autostart.off', description: 'x', params: { type: 'object' as const, properties: { on: { type: 'boolean' as const } } } }];
  assert.match(requestTool(once).function.description, /file\.delete\(path\): Delete a file\./);
  assert.match(requestTool(once).function.description, /autostart\.off\(on\?\)/);
  const want = { action: 'file.delete', params: { path: '/a' } };
  assert.deepEqual(ownerWish('owner_request', { action: 'file.delete', params: { path: '/a' } }, once), want);
  assert.deepEqual(ownerWish('owner_request', { action: 'file_delete', params: '{"path":"/a"}' }, once), want);
  assert.deepEqual(ownerWish('owner_request', { action: 'file.delete', path: '/a' }, once), want);
  assert.deepEqual(ownerWish('file_delete', { path: '/a' }, once), want);
  assert.equal(ownerWish('owner_request', { action: 'mandate.grant' }, once), undefined);
  const said = systemPrompt({ language: 'de', knowledge: false, timeZone: 'UTC', once: true });
  assert.match(said, /call owner_request right away/);
  assert.match(said, /cannot approve/);
  assert.match(said, /project\.create \(through owner_request/);
  assert.match(systemPrompt({ language: 'de', knowledge: false, timeZone: 'UTC' }), /cannot create a project/);
});
