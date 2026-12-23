// What comes up for the owner while Atlas answers: no approval lines in Atlas's thread, other items as notices held
// until the turn is over, the browser told when Atlas is busy, and the news handed to Atlas in its next turn.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { AttentionItem, CoreMessage, CoreState, Json, ServerMessage } from '@atlas/protocol';
import { Actions } from '../../kernel/actions.ts';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import type { ChatResult, LocalModel, Services } from '../../kernel/services.ts';
import { Store } from '../../kernel/store.ts';
import coreModule, { newsSince, noticeText, timing } from './index.ts';
import { tempDir } from '../../testing/temp.ts';

type Req = Parameters<LocalModel['chat']>[0];
timing.noticeMs = 20;
const db = new Db(join(tempDir('atlas-core-notices-'), 'a.db'));
const store = new Store(db);
const actions = new Actions(store);
const states: CoreState[] = [];
store.setBroadcast((m: ServerMessage) => { if (m.t === 'core.state') states.push({ busy: m.busy, queued: m.queued }); });
const asked: Req[] = [];
let gate: Promise<void> = Promise.resolve();
const chat = async (req: Req): Promise<ChatResult> => {
  asked.push(req);
  await gate;
  return { content: 'ok', toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } };
};
const info = { baseUrl: '', model: 'qwen', models: ['qwen'], imageModels: [] as string[], contextTokens: 32768, up: true };
const services: Partial<Services> = {
  localModel: { available: () => true, info: () => info, chat, utility: async () => null } as unknown as LocalModel,
};
const value = { machine: { id: 'ws', name: 'ws' }, core: { provider: 'local', fallback: 'none', language: 'en', fallbackModel: 'haiku', think: false } as Record<string, Json>, providers: { local: { contextTokens: 32768 }, claude: { enabled: true } } };
const stops: (() => void)[] = [];
await coreModule.setup({
  id: 'core', db, store, actions, log: { info() {}, warn() {}, error() {} },
  config: { value, file: {}, set() {}, onChange() {} },
  action: (d: never) => actions.register('core', d), use: (n: keyof Services) => services[n], onStop: (f: () => void) => stops.push(f), provide() {},
} as unknown as ModuleContext);
after(() => stops.forEach((f) => f()));

const owner = { kind: 'owner' as const };
const history = async () => (await actions.call('core.history', {}, owner)) as unknown as CoreMessage[];
const until = async (what: string, ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 400; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error(`timed out: ${what}`);
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ask = (kind: AttentionItem['kind'], title: string) => store.ask({ kind, title, options: [{ id: 'ok', label: 'OK' }] }).item;
const notices = async () => (await history()).filter((m) => m.notice);

test('the text of a notice names each matter once', () => {
  const item = (kind: AttentionItem['kind'], title: string) => ({ id: title, kind, title, options: [], state: 'open', createdAt: 1 }) as AttentionItem;
  assert.equal(noticeText([item('question', 'Which branch?')], false), 'Question: Which branch?');
  assert.equal(noticeText([item('question', 'Which branch?'), item('question', 'Which branch?')], false), 'Question: Which branch? (2×)');
  assert.equal(noticeText([item('question', 'A'), item('review', 'B')], true), '2 neue Punkte für dich: Frage – A; Zur Durchsicht – B');
});

test('news since the last answer: only open items that need the owner, most urgent first, capped', () => {
  const at = (n: number, kind: AttentionItem['kind'] = 'question', extra: Partial<AttentionItem> = {}) => ({ id: `a${n}`, kind, title: `item ${n}`, options: [], state: 'open', createdAt: n, ...extra }) as AttentionItem;
  assert.equal(newsSince([at(5)], 10), '');
  const text = newsSince([
    at(5), at(12, 'question', { data: { quiet: true } }), at(13, 'question', { state: 'resolved' }), at(14, 'suggestion'),
    at(30, 'review'), at(11, 'permission'), ...[20, 21, 22, 23, 24].map((n) => at(n)),
  ], 10);
  const lines = text.split('\n').slice(1);
  assert.deepEqual(lines, ['- [approval] item 11', '- [question] item 20', '- [question] item 21', '- [question] item 22', '- [question] item 23', '- … and 2 more']);
});

test('while Atlas answers nothing is posted into its thread; afterwards one notice, and Atlas hears of it next turn', async () => {
  let open!: () => void;
  gate = new Promise((r) => { open = r; });
  await actions.call('core.say', { text: 'hello' }, owner);
  assert.deepEqual(states.at(-1), { busy: true, queued: 0 });
  assert.deepEqual((store.snapshot() as Extract<ServerMessage, { t: 'snapshot' }>).core, { busy: true, queued: 0 }, 'a browser that connects now learns it too');
  await until('the model is asked', () => asked.length === 1);
  await actions.call('core.say', { text: 'and also' }, owner);
  assert.deepEqual(states.at(-1), { busy: true, queued: 1 }, 'the second message waits');
  ask('permission', 'Run npm install?');
  ask('question', 'Which branch?');
  await pause(80);
  assert.deepEqual(await notices(), [], 'held while Atlas is busy');
  open();
  await until('Atlas is idle', () => states.at(-1)?.busy === false);
  assert.ok(states.slice(0, -1).every((s) => s.busy), 'busy without a gap between the two answers');
  await until('the notice', async () => (await notices()).length === 1);
  const [n] = await notices();
  assert.equal(n!.text, 'Question: Which branch?');
  assert.equal(n!.role, 'core');
  const h = await history();
  assert.ok(h.findIndex((m) => m.notice) > h.findLastIndex((m) => m.role === 'core' && !m.notice), 'after the answers');
  assert.ok(!h.some((m) => /npm install/.test(m.text)), 'approvals stay out of the thread');
  // the first turn's live state was taken before they came up: the second hears of them, approval included
  assert.match(asked[0]!.messages.at(-1)!.content, /\[Live state\]/);
  assert.doesNotMatch(asked[0]!.messages.at(-1)!.content, /New for the owner/);
  assert.match(asked[1]!.messages.at(-1)!.content, /New for the owner since your last answer[^\n]*\n- \[approval\] Run npm install\?\n- \[question\] Which branch\?/);
  await actions.call('core.say', { text: 'what now?' }, owner);
  await until('the third turn', () => asked.length === 3);
  assert.doesNotMatch(asked[2]!.messages.at(-1)!.content, /New for the owner/, 'said once');
  await until('Atlas is idle', () => states.at(-1)?.busy === false);
});

test('while Atlas is idle a notice comes after the short wait; the same item is not announced twice', async () => {
  const before = (await notices()).length;
  const q = ask('review', 'Ready: the login page');
  await until('the notice', async () => (await notices()).length === before + 1);
  assert.equal((await notices()).at(-1)!.text, 'Ready for review: Ready: the login page');
  store.ask({ ...q, title: 'Ready: the login page (updated)' });
  await pause(60);
  assert.equal((await notices()).length, before + 1);
});

test('stopping Atlas is the owner\'s', async () => {
  await assert.rejects(actions.call('core.stop', {}, { kind: 'core' }), /owner's decision/);
  assert.deepEqual(await actions.call('core.stop', {}, owner), { stopped: true });
});
