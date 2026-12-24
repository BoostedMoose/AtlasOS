// What Claude Code asks and reports beside its work: questions, a plan, the subscription limit, how full its context is, its
// commands and servers. A stand-in for Claude Code speaks its protocol; no model, no login.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import type { AgentAnswer, AgentAsk, Item, RunExtras, Session } from '@atlas/protocol';
import type { RunContext } from '../../kernel/services.ts';
import { tempDir } from '../../testing/temp.ts';
import { compactText, extrasFrom, projectServers, questionsOf } from './extras.ts';
import { createProvider } from './provider.ts';
import type { ProviderDeps } from './provider.ts';

/** Says what it was started with, then does what the user's message names: ask, plan, limit, or just ends. */
const FAKE = `
import { createInterface } from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify({ session_id: 'x', uuid: Math.random().toString(16), ...o }) + '\\n');
const says = (text) => out({ type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text }] } });
const end = (o = {}) => out({ type: 'result', subtype: 'success', is_error: false, duration_ms: 10, num_turns: 1, result: '', total_cost_usd: 0, usage: {}, modelUsage: {}, ...o });
const reply = (id, response) => out({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
const tool = (name, input) => out({ type: 'control_request', request_id: 'c-' + name, request: { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: 't-' + name } });
const questions = [{ question: 'Which flour?', header: 'Flour', options: [{ label: 'Rye', description: 'dark' }] }];
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') {
    const kind = m.request.subtype;
    if (kind === 'set_permission_mode') { says('mode ' + m.request.mode); return reply(m.request_id, { mode: m.request.mode }); }
    if (kind === 'apply_flag_settings') { says('flags ' + JSON.stringify(m.request.settings)); return reply(m.request_id, {}); }
    if (kind === 'get_context_usage') return reply(m.request_id, { totalTokens: 30, maxTokens: 200, isAutoCompactEnabled: true, autoCompactThreshold: 160 });
    if (kind === 'mcp_status') return reply(m.request_id, { mcpServers: [{ name: 'shop', status: 'connected', scope: 'project', config: { env: { KEY: 'hidden' } }, tools: [{ name: 'order' }] }] });
    if (kind === 'initialize') return reply(m.request_id, { commands: [{ name: 'compact', description: 'Shorten', argumentHint: '' }, { name: 'bake', description: 'Bakes', argumentHint: '<what>' }] });
    return reply(m.request_id, {});
  }
  if (m.type === 'control_response') { says('answered ' + JSON.stringify(m.response.response)); return end(); }
  if (m.type !== 'user') return;
  const said = typeof m.message.content === 'string' ? m.message.content : m.message.content.map((c) => c.text).join('');
  out({ type: 'system', subtype: 'init', model: 'claude-demo', tools: [], skills: ['bake'], apiKeySource: 'none' });
  says('args ' + process.argv.slice(2).join(' '));
  says('heard ' + said);
  if (said === 'ask') return tool('AskUserQuestion', { questions });
  if (said === 'plan') return tool('ExitPlanMode', { plan: '1. Mix' });
  if (said === 'limit') {
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 4102444800 } });
    return end({ is_error: true, result: 'Limit reached' });
  }
  if (said === 'broken') return end({ is_error: true, result: 'Something else' });
  end();
});
`;

const dir = tempDir('fake-asks-'), cli = join(dir, 'claude.mjs');
writeFileSync(cli, FAKE);
process.env.PATH = `${dirname(process.execPath)}${delimiter}${process.env.PATH}`; // the SDK starts a script with the node on PATH

async function run(task: string, o: { plan?: boolean; free?: boolean; answer?: AgentAnswer; allow?: boolean; withoutHooks?: string[]; cwd?: string } = {}) {
  const provider = createProvider({
    config: { value: { providers: { claude: { enabled: true, path: cli } }, agents: { withoutHooks: o.withoutHooks ?? [] } }, onChange() {} }, log: { info() {}, warn() {}, error() {} },
    limits: { fromUsage() {}, fromRateLimit() {}, list: () => [] }, own: new Set(), subagent() {},
  } as unknown as ProviderDeps);
  const session = { id: 's1', provider: 'claude', project: 'project:bakery', cwd: o.cwd ?? dir, state: 'running', controllable: true, title: 'Bake', startedAt: 1, updatedAt: 1, ...(o.plan ? { plan: true } : {}), ...(o.free ? { free: { since: 1 } } : {}) } as Session;
  const items: Item[] = [], asks: AgentAsk[] = [];
  const seen: { extras?: RunExtras } = {};
  const until = async (ok: () => boolean) => { for (let i = 0; !ok(); i++) { if (i > 1500) assert.fail(`waited in vain; heard: ${items.map((x) => x.text).join(' | ')}`); await new Promise((r) => setTimeout(r, 10)); } };
  const ctx = {
    session, task, prompt: task, cwd: session.cwd, signal: new AbortController().signal,
    emit: (i: Partial<Item>) => { const item = { id: `i${items.length}`, session: 's1', turn: 1, ts: items.length, ...i } as Item; items.push(item); return item; },
    update() {}, patch: (f: Partial<Session>) => { Object.assign(session, f); }, extras: (x: RunExtras) => { seen.extras = x; },
    permit: async () => (o.allow === false ? { allow: false, reason: 'said the policy' } : { allow: true }),
    consult: async (a: AgentAsk) => { asks.push(a); return o.answer ?? {}; },
  } as unknown as RunContext;
  const handle = await provider.start(ctx);
  const said = () => items.map((i) => i.text ?? '').join('\n');
  await until(() => session.state !== 'running');
  return { session, items, asks, handle, seen, said, until, end: async () => { await handle.stop(); await handle.done; } };
}

test('a question goes to the owner, and the answer back with the call; the policy\'s no comes first', async () => {
  const r = await run('ask', { answer: { answers: { 'Which flour?': 'Rye' } } });
  assert.deepEqual(r.asks, [{ type: 'questions', questions: [{ question: 'Which flour?', header: 'Flour', options: [{ label: 'Rye', description: 'dark' }] }] }]);
  assert.match(r.said(), /answered .*"behavior":"allow".*"answers":\{"Which flour\?":"Rye"\}/);
  await r.end();
  const none = await run('ask', { answer: { refused: 'Nobody can be asked.' } });
  assert.match(none.said(), /answered .*"behavior":"deny".*Nobody can be asked\./);
  await none.end();
  const denied = await run('ask', { allow: false });
  assert.deepEqual(denied.asks, []);
  assert.match(denied.said(), /said the policy/);
  await denied.end();
});

test('a plan waits for the owner; what they write comes to the agent as their own message', async () => {
  const yes = await run('plan', { plan: true, answer: { approved: true } });
  assert.deepEqual(yes.asks, [{ type: 'plan', plan: '1. Mix' }]);
  assert.match(yes.said(), /args .*--permission-mode=plan/);
  assert.match(yes.said(), /answered .*"behavior":"allow"/);
  await yes.end();
  const no = await run('plan', { plan: true, answer: { approved: false, text: 'use rye' } });
  await no.until(() => no.said().includes('heard use rye'));
  assert.match(no.said(), /"behavior":"deny".*does not approve it yet/);
  await no.end();
  // an Autonomous Loop that plans by itself is not stopped for it; one the owner asked for a plan is
  const loop = await run('plan', { free: true });
  assert.deepEqual(loop.asks, []);
  assert.match(loop.said(), /args .*--permission-mode=default/);
  await loop.end();
});

test('the subscription limit pauses with the time of the reset; another error still is one', async () => {
  const r = await run('limit');
  assert.equal(r.session.state, 'idle');
  assert.deepEqual([r.session.paused?.why, r.session.paused?.until], ['subscription', 4102444800_000]);
  assert.ok(r.items.some((i) => i.type === 'system' && i.text === 'Limit reached'));
  await r.end();
  const other = await run('broken');
  assert.equal(other.session.state, 'failed');
  assert.equal(other.session.paused, undefined);
  await other.end();
});

test('context, commands and servers are reported; effort and planning change between turns', async () => {
  const r = await run('hello');
  await r.until(() => !!r.session.context && !!r.seen.extras);
  assert.deepEqual(r.session.context, { tokens: 30, window: 200, autoAt: 160 });
  assert.deepEqual(r.seen.extras!.commands.map((c) => [c.name, c.kind, c.hint]), [['compact', 'command', undefined], ['bake', 'skill', '<what>']]);
  assert.deepEqual(r.seen.extras!.servers, [{ name: 'shop', status: 'connected', scope: 'project', tools: ['order'] }]);
  assert.ok(!JSON.stringify(r.seen.extras).includes('hidden'), 'a server\'s configuration can hold keys');
  await r.handle.setEffort!('high');
  await r.handle.setPlan!(true);
  await r.until(() => /mode plan/.test(r.said()));
  assert.match(r.said(), /flags \{"effortLevel":"high"\}/);
  await r.end();
});

test('a project can run without hooks and without the servers it brings', async () => {
  const cwd = join(dir, 'bakery', 'oven');
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(dir, 'bakery', '.mcp.json'), JSON.stringify({ mcpServers: { timer: { command: 'x' } } }));
  writeFileSync(join(cwd, '.mcp.json'), '{ broken');
  assert.deepEqual(projectServers(cwd), ['timer']);
  const off = await run('hello', { withoutHooks: ['project:bakery'], cwd });
  assert.match(off.said(), /"disableAllHooks":true/);
  assert.match(off.said(), /"disabledMcpjsonServers":\["timer"\]/);
  await off.end();
  const on = await run('hello', { withoutHooks: ['project:other'], cwd });
  assert.ok(!on.said().includes('disableAllHooks'));
  await on.end();
});

test('questions that are none, long descriptions, and what compacting says', () => {
  assert.equal(questionsOf({}), undefined);
  assert.equal(questionsOf({ questions: [{ header: 'x' }, null] }), undefined);
  assert.deepEqual(questionsOf({ questions: [{ question: 'Q?', multiSelect: true, options: [{ label: 'A' }, { x: 1 }] }] }), [{ question: 'Q?', multiSelect: true, options: [{ label: 'A' }] }]);
  assert.equal(extrasFrom([{ name: '/a', description: 'x'.repeat(400) }], new Set(), []).commands[0].description!.length, 300);
  assert.equal(compactText(undefined), 'Context compacted');
  assert.equal(compactText({ trigger: 'manual', pre_tokens: 27959, post_tokens: 4826 }), 'Context compacted: 28k → 5k tokens');
  assert.equal(compactText({ trigger: 'auto', pre_tokens: 27959 }), 'Context compacted: 28k tokens (by itself, it was almost full)');
});
