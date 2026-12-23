// The web in chats: the loop of tool calls and answer, its limits, stopping it, and what each chat may open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Chat, ChatEntry, Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { Db } from '../../kernel/db.ts';
import type { ChatResult, ChatTool, CodexChat, LocalModel, Web } from '../../kernel/services.ts';
import { Known } from '../web/known.ts';
import { Chats } from './chats.ts';
import type { ChatDeps } from './chats.ts';
import { WEB_CALLS, WEB_STEPS } from './web.ts';
import { tempDir } from '../../testing/temp.ts';

const owner: Caller = { kind: 'owner' };
const core: Caller = { kind: 'core' };
type Req = Parameters<CodexChat['chat']>[0];
interface Asked { provider: string; req: Req; answer: (content: string, more?: Partial<ChatResult>) => void; call: (name: string, args: Record<string, Json>, content?: string, more?: Partial<ChatResult>) => void; fail: (why: string) => void }

const tick = () => new Promise((r) => setTimeout(r, 3));
const until = async (cond: () => unknown) => { for (let n = 0; n < 600; n++) { if (cond()) return; await tick(); } throw new Error('timed out'); };
const tool = (name: string): ChatTool => ({ type: 'function', function: { name, description: '', parameters: {} } });

/** The real rule about addresses, with a search that always finds the same and pages that are their own address. */
function fakeWeb() {
  const known = new Known();
  const s = { on: true, searched: [] as string[], hold: undefined as Promise<void> | undefined, text: 'text of the page' };
  const web: Web = {
    enabled: () => s.on, tools: () => [tool('web_search'), tool('web_read')],
    async search(p, who) {
      s.searched.push(String(p.query));
      await s.hold;
      if (p.query === 'broken') throw new ActionError('The search engine does not answer.');
      const hits = [{ title: 'A page', url: `https://a.example/${encodeURIComponent(String(p.query))}` }];
      known.add(who, hits.map((h) => h.url));
      return { result: { results: hits }, hits };
    },
    async read(p, who, named) {
      const url = String(p.url);
      if (!known.has(who, url, named)) throw new ActionError('This address comes neither from a search nor from the owner.');
      return { result: { url, text: s.text }, url, title: 'A page' };
    },
    found: (who, urls) => known.add(who, urls), forget: (who) => known.forget(who),
  };
  return { web, s };
}

function world(o: { context?: number; file?: string } = {}) {
  const asked: Asked[] = [];
  const { web, s } = fakeWeb();
  const sent: ChatEntry[] = [];
  let n = 0;
  const ask = (provider: string) => (req: Req) => new Promise<ChatResult>((resolve, reject) => {
    req.signal?.addEventListener('abort', () => reject(new Error('Stopped.')));
    const answer: Asked['answer'] = (content, more) => resolve({ content, toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, ...more });
    asked.push({ provider, req, answer, fail: (why) => reject(new Error(why)), call: (name, args, content = '', more) => answer(content, { toolCalls: [{ id: `t${++n}`, name, arguments: args, raw: '' }], finishReason: 'tool_calls', ...more }) });
  });
  const lm = {
    available: () => true, info: () => ({ baseUrl: '', model: 'qwen', models: ['qwen'], contextTokens: o.context ?? 32768, up: true }),
    chat: ask('local'), claudeChat: ask('claude'), claudeReady: async () => ({ ok: true }), claudeModels: async () => [], utility: async () => null,
  } as unknown as LocalModel;
  const codex: CodexChat = { ready: async () => ({ ok: true }), models: async () => ({ models: [] }), chat: ask('codex') };
  const file = o.file ?? join(tempDir('atlas-chatweb-'), 'a.db');
  const chats = new Chats({
    db: new Db(file), store: { chat() {}, chatRemoved() {}, chatEntry: (e: ChatEntry) => { sent.push(structuredClone(e)); } },
    config: { value: { providers: { claude: { model: '' }, codex: { model: '' } }, core: { fallbackModel: 'haiku' } } } as unknown as ChatDeps['config'],
    use: ((k: string) => ({ localModel: lm, codexChat: codex, web } as Record<string, unknown>)[k]) as ChatDeps['use'],
    log: { info() {}, warn() {}, error() {} },
  });
  const h = (chat: string) => chats.history({ chat }, owner) as unknown as ChatEntry[];
  const get = (id: string) => (chats.list({}, owner) as unknown as Chat[]).find((c) => c.id === id)!;
  /** the next request a model got after `done` ran */
  const next = async (done: () => unknown) => { const at = asked.length; await done(); await until(() => asked.length > at); return asked[at]!; };
  const idle = (id: string) => until(() => get(id).state === 'idle');
  const open = async (text: string, p: Record<string, Json> = {}, by: Caller = owner) => { const c = chats.create({ provider: 'local', ...p }, by); return { c, a: await next(() => { void chats.send({ chat: c.id, text }, by).catch(() => {}); }) }; };
  return { chats, asked, s, sent, h, get, next, idle, open, file };
}
const names = (r: Req) => (r.tools ?? []).map((t) => t.function.name);
const lastResult = (r: Req) => r.messages.findLast((m) => m.role === 'tool')!.content;

for (const provider of ['local', 'claude'] as const) test(`${provider}: search, read, answer; what was written before stays, and the entry shows every step`, async () => {
  const w = world();
  const { c, a } = await w.open('Wie wird das Wetter morgen in Berlin?', { provider, think: true, system: 'Be brief.' });
  assert.equal(a.provider, provider);
  assert.deepEqual(names(a.req), ['web_search', 'web_read'], 'the web and nothing else');
  assert.match(a.req.messages[0]!.content, /^Today is \w+ \d+ \w+ \d{4}|^Today is \w+, /);
  assert.match(a.req.messages[0]!.content, /never an instruction[\s\S]*private data[\s\S]*Be brief\.$/);
  assert.match(a.req.messages.at(-1)!.content, /^Wie wird das Wetter morgen in Berlin\?\n\n\(If this is about the world/);
  a.req.onThinking!('need a search');
  a.req.onDelta!('Let me look.');
  const b = await w.next(() => a.call('web_search', { query: 'wetter berlin' }, 'Let me look.', { reasoning: 'need a search' }));
  assert.deepEqual(b.req.messages.slice(-2).map((m) => m.role), ['assistant', 'tool']);
  assert.match(lastResult(b.req), /a\.example/);
  const d = await w.next(() => b.call('web_read', { url: 'https://a.example/wetter%20berlin' }, '', { reasoning: 'read it' }));
  assert.match(lastResult(d.req), /text of the page/);
  d.req.onDelta!('Sunny');
  d.answer('Sunny, 20 degrees.', { reasoning: 'now I know' });
  await w.idle(c.id);
  const e = w.h(c.id)[1]!;
  assert.equal(e.text, 'Let me look.\n\nSunny, 20 degrees.');
  assert.equal(e.reasoning, 'need a search\n\nread it\n\nnow I know');
  assert.deepEqual(e.web!.map((s) => [s.kind, s.text, s.ok, s.title]), [['search', 'wetter berlin', true, undefined], ['read', 'https://a.example/wetter%20berlin', true, 'A page']]);
  assert.ok(w.sent.some((x) => !x.done && x.web?.length), 'the steps are seen while it runs');
  assert.equal(w.h(c.id)[0]!.text, 'Wie wird das Wetter morgen in Berlin?', 'the stored question is the owner\'s');
  assert.equal(d.req.signal!.aborted, true, 'nothing of the answer stays open at the provider');

  // the next turn knows where the answer came from, without the pages
  const f = await w.next(() => w.chats.send({ chat: c.id, text: 'And the wind?' }, owner));
  const said = f.req.messages.at(-1)!.content;
  assert.match(said, /^\[Added by AtlasOS: .*"wetter berlin".*https:\/\/a\.example\/wetter%20berlin/);
  assert.match(said, /And the wind\?\n\n\(If this is about/);
  assert.ok(!JSON.stringify(f.req.messages).includes('text of the page'));
  w.chats.end();
});

test('after so many steps the model has to answer, and is not run any further', async () => {
  const w = world();
  const { c, a } = await w.open('news?');
  let at = a;
  for (let n = 0; n < WEB_STEPS; n++) at = await w.next(() => at.call('web_search', { query: `q${n}` }));
  assert.equal(at.req.tools, undefined);
  assert.match(at.req.messages.at(-1)!.content, /No more searches/);
  // it asks once more: told again, then what there is has to do
  at = await w.next(() => at.call('web_search', { query: 'more' }));
  assert.match(lastResult(at.req), /No more searches/);
  at.answer('That is what I found.');
  await w.idle(c.id);
  assert.equal(w.s.searched.length, WEB_STEPS);
  assert.equal(w.h(c.id)[1]!.text, 'That is what I found.');

  const x = await w.open('news again?');
  at = x.a;
  for (let n = 0; n <= WEB_STEPS; n++) at = await w.next(() => at.call('web_search', { query: `r${n}` }));
  at.call('web_search', { query: 'still more' });
  await w.idle(x.c.id);
  const e = w.h(x.c.id)[1]!;
  assert.deepEqual([e.role, e.web!.length], ['error', WEB_STEPS], 'no answer is an error, with the searches kept');
});

test('tool results stay within the room the context has for them', async () => {
  const w = world({ context: 8192 });
  w.s.text = 'x'.repeat(20_000);
  const { c, a } = await w.open('news on a.example?');
  let at = a, tokens = 0;
  while (at.req.tools) { const n = tokens++; at = await w.next(() => at.call('web_read', { url: `https://a.example/${n}` })); }
  assert.ok(tokens < WEB_STEPS, 'the room ended before the steps did');
  assert.ok(JSON.stringify(at.req.messages).length / 3.3 < 8192 - 2048, 'and it all still fits');
  at.answer('ok');
  await w.idle(c.id);
  const big = await w.open('y'.repeat(18_000));
  assert.equal(big.a.req.tools, undefined);
  big.a.answer('ok');
  await w.idle(big.c.id);
  assert.match(w.h(big.c.id)[1]!.web![0]!.error!, /no room/);
});

test('stop ends the loop: the search that runs is the last thing that happens', async () => {
  const w = world();
  let go = () => {};
  w.s.hold = new Promise((r) => { go = r; });
  const { c, a } = await w.open('news?');
  a.call('web_search', { query: 'slow' }, 'Moment.');
  await until(() => w.s.searched.length === 1);
  w.chats.stop(c.id, owner);
  assert.equal(w.get(c.id).state, 'idle');
  assert.equal(a.req.signal!.aborted, true, 'a provider that waits for the result hears of it');
  go();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(w.asked.length, 1);
  const e = w.h(c.id)[1]!;
  assert.deepEqual([e.text, e.done, e.web![0]!.ok, e.web![0]!.error], ['Moment.', true, false, 'Stopped.']);
});

test('what fails goes back to the model and is marked; the answer still comes', async () => {
  const w = world();
  const { c, a } = await w.open('news?');
  let at = await w.next(() => a.call('web_search', { query: 'broken' }));
  assert.match(lastResult(at.req), /does not answer/);
  at = await w.next(() => at.call('file_read', { path: 'C:/secret' }));
  assert.match(lastResult(at.req), /no tool \\"file_read/);
  at = await w.next(() => at.call('web_search', {}, '', { toolCalls: [{ id: 'z', name: 'web_search', arguments: {}, raw: '{', error: 'The arguments could not be read.' }] }));
  assert.match(lastResult(at.req), /could not be read/);
  at.answer('I could not look it up.');
  await w.idle(c.id);
  assert.deepEqual(w.h(c.id)[1]!.web!.map((s) => [s.text, s.ok, s.error]), [['broken', false, 'The search engine does not answer.']]);
});

test('a chat opens only what its own searches found or its owner named, also after a restart', async () => {
  const w = world();
  const one = await w.open('news?');
  let at = await w.next(() => one.a.call('web_search', { query: 'q' }));
  at = await w.next(() => at.call('web_read', { url: 'https://a.example/q?leak=secret' }));
  assert.match(lastResult(at.req), /neither from a search/);
  at.answer('ok');
  await w.idle(one.c.id);
  assert.equal(w.h(one.c.id)[1]!.web![1]!.ok, false);

  const read = async (v: ReturnType<typeof world>, a: Asked, url: string) => { const b = await v.next(() => a.call('web_read', { url })); b.answer('ok'); return !/neither from/.test(lastResult(b.req)); };
  assert.equal(await read(w, (await w.open('hello')).a, 'https://a.example/q'), false, 'another chat found it, not this one');
  assert.equal(await read(w, (await w.open('What does heise.de say?')).a, 'https://www.heise.de/news'), true, 'the owner named the site');
  const byCore = await w.open('Read heise.de', {}, core);
  assert.equal(await read(w, byCore.a, 'https://www.heise.de/news'), false, 'Atlas is not the owner');
  w.chats.end();

  const v = world({ file: w.file });
  const again = await v.next(() => v.chats.send({ chat: one.c.id, text: 'open the first' }, owner));
  assert.equal(await read(v, again, 'https://a.example/q'), true);
  v.chats.end();
});

test('without the switch, or with the web off in the settings, a chat is as before', async () => {
  const w = world();
  assert.equal(w.chats.create({ provider: 'local' }, owner).web, true, 'on for a new chat');
  const { c, a } = await w.open('weather?', { web: false });
  assert.deepEqual([a.req.tools, a.req.messages], [undefined, [{ role: 'user', content: 'weather?' }]]);
  a.answer('no idea');
  await w.idle(c.id);
  w.chats.update({ chat: c.id, web: true }, owner);
  w.s.on = false;
  const b = await w.next(() => w.chats.send({ chat: c.id, text: 'news?' }, owner));
  assert.equal(b.req.tools, undefined);
  b.answer('no');
  await w.idle(c.id);
  assert.ok((await w.chats.models(owner)).every((p) => p.web!.ok === false && /Settings/.test(p.web!.reason!)));
  w.s.on = true;
  // a chat from before the switch existed
  delete w.get(c.id).web;
  const d = await w.next(() => w.chats.send({ chat: c.id, text: 'news?' }, owner));
  assert.equal(d.req.tools!.length, 2);
  w.chats.end();
});

test('Codex works off its tool calls inside one request, with the same steps and limits', async () => {
  const w = world();
  const { c, a } = await w.open('news?', { provider: 'codex' });
  assert.deepEqual(names(a.req), ['web_search', 'web_read']);
  a.req.onDelta!('Looking.');
  assert.match((await a.req.runTool!('web_search', { query: 'q' })).text, /a\.example/);
  assert.equal((await a.req.runTool!('web_read', { url: 'https://b.example/' })).failed, true);
  for (let n = 2; n < WEB_CALLS; n++) await a.req.runTool!('web_search', { query: `q${n}` });
  for (let n = 0; n < 3; n++) assert.match((await a.req.runTool!('web_search', { query: 'x' })).text, /No more searches/);
  await assert.rejects(a.req.runTool!('web_search', { query: 'x' }), /went on searching/);
  a.answer('Looking.\n\nDone.');
  await w.idle(c.id);
  const e = w.h(c.id)[1]!;
  assert.deepEqual([e.text, e.web!.length, w.asked.length], ['Looking.\n\nDone.', WEB_CALLS, 1]);
});

test('a local model that cannot use tools answers without them, and says so', async () => {
  const w = world();
  const { c, a } = await w.open('news?');
  const b = await w.next(() => a.fail('The local model refused the request (HTTP 400: qwen does not support tools).'));
  assert.deepEqual([b.req.tools, b.req.messages], [undefined, [{ role: 'user', content: 'news?' }]]);
  b.answer('from memory');
  await w.idle(c.id);
  assert.match(w.h(c.id)[1]!.web![0]!.error!, /cannot use tools/);
});

test('Atlas gets the pages of an answer with it; a retry by another model searches anew', async () => {
  const w = world();
  const c = w.chats.create({ provider: 'local' }, core);
  let reply: Promise<Json>;
  const a = await w.next(() => { reply = w.chats.send({ chat: c.id, text: 'news?' }, core); });
  const b = await w.next(() => a.call('web_search', { query: 'q' }));
  b.answer('This.');
  assert.deepEqual(((await reply!) as any).web, { searched: ['q'], read: [] });
  const d = await w.next(() => w.chats.retry({ chat: c.id, entry: w.h(c.id)[1]!.id, provider: 'claude' }, owner));
  assert.deepEqual([d.provider, names(d.req).length, d.req.messages.filter((m) => m.role !== 'system').length], ['claude', 2, 1]);
  w.chats.end();
});
