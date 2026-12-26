// ?fixture: run the web app without a server. A stand-in for the WebSocket and the /api routes answers from
// fixture data. The estate, what lies in its folders and the working agents come from the map's demo (map/demo.ts);
// sessions, chats, approvals and limits from fixture-data.ts. Imported for its side effect before the store connects.
//   ?fixture&calm      nobody works, nothing changes       ?fixture&quiet   nothing waits for the owner
//   ?fixture&crew=40   that many agents                    ?fixture&crew=0  no agents
import type { ActionInfo, AtlasEvent, Attachment, AttentionItem, Chat, ChatEntry, CoreMessage, Item, Json, Relation, ServerMessage, Session, Thing } from '@atlas/protocol';
import * as D from './fixture-data.ts';
import { base, inside, norm } from '../map/paths.ts';
import { terminalAction } from './fixture-terminal.ts';
import { gitAction } from './fixture-git.ts';
import { RUN_ACTIONS, RUN_EXTRA, runAction, runAttention } from './fixture-runs.ts';

const query = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
export const FIXTURE = query.has('fixture');

interface World {
  things: Map<string, Thing>;
  relations: Map<string, Relation>;
  sessions: Map<string, Session>;
  attention: Map<string, AttentionItem>;
  items: Item[];
  core: CoreMessage[];
  events: AtlasEvent[];
}

let world: Promise<World> | null = null;
/** loaded with the world: the app without ?fixture does not need it */
let demo: typeof import('../map/demo.ts');
const sockets = new Set<FakeSocket>();
let evId = 1_000_000;

/** The demo's agents and the runs of fixture-data.ts belong together by name; an agent without a run gets one. */
async function load(): Promise<World> {
  demo = await import('../map/demo.ts');
  const crew = query.has('crew') ? Number(query.get('crew')) || 0 : null;
  let agents = demo.demoEstate.things.filter((t) => t.kind === 'agent');
  const rest = demo.demoEstate.things.filter((t) => t.kind !== 'agent' && (t.kind !== 'subagent' || crew !== 0));
  if (crew !== null) {
    const projects = rest.filter((t) => t.kind === 'project');
    const more = Array.from({ length: Math.max(0, crew - agents.length) }, (_, i): Thing => {
      const p = projects[(i * 5) % projects.length], provider = ['claude', 'codex', 'claude', 'local'][i % 4];
      return { id: `agent:more-${i}`, kind: 'agent', name: ['Fix the flaky test', 'Read the datasheet', 'Tidy the imports', 'Port the config', 'Review the last changes'][i % 5], parent: p.id, state: i % 13 === 7 ? 'waiting' : 'running', summary: ['Read README.md', 'Bash npm test', 'Edit index.ts', 'Grep TODO'][i % 4], source: 'fixture', updatedAt: Date.now() - i * 9000, attrs: { session: `more-${i}`, provider, controllable: true, state: 'running', startedAt: Date.now() - i * 70e3, cwd: String(p.attrs.path), startedBy: 'owner', edits: i % 6 } };
    });
    agents = [...agents, ...more].slice(0, crew);
  }
  const sessions = new Map(D.fixtureSessions.map((x): [string, Session] => [x.id, { ...x, ...RUN_EXTRA[x.id] }]));
  const sessionOf = (name: string) => (sessions.has(name) ? name : `s-${name}`);
  const things = [...rest, ...agents].map((t) => (t.kind === 'agent' ? { ...t, attrs: { ...t.attrs, session: sessionOf(t.id.slice(6)) } }
    : t.kind === 'subagent' ? { ...t, attrs: { ...t.attrs, session: sessionOf(String(t.parent).slice(6)) } } : t));
  const known = new Set(things.map((t) => t.id));
  // a run whose agent is not on the map has ended (short-route starts later, see demoLife)
  for (const s of sessions.values()) if (!known.has(`agent:${s.id}`)) sessions.set(s.id, { ...s, state: 'finished', step: 'done' });
  for (const t of things) if (t.kind === 'agent') { const s = sessionFor(t, sessions.get(String(t.attrs.session))); sessions.set(s.id, s); }
  const attention = query.has('quiet') ? [] : [...D.fixtureAttention, ...runAttention];
  return {
    things: new Map(things.map((x) => [x.id, x])),
    relations: new Map(demo.demoEstate.relations.filter((r) => known.has(r.from) && known.has(r.to)).map((x) => [x.id, x])),
    sessions,
    attention: new Map(attention.map((x) => [x.id, x])),
    items: [...D.fixtureItems],
    core: [...D.fixtureCore],
    events: [...D.fixtureEvents],
  };
}

/** the run of an agent on the map, brought up to date with it */
function sessionFor(t: Thing, was?: Session): Session {
  const state = t.state === 'waiting' || t.state === 'starting' ? t.state : t.state === 'running' ? 'running' : 'idle';
  return {
    id: String(t.attrs.session), provider: String(t.attrs.provider), project: t.parent, title: t.name, controllable: t.attrs.controllable !== false,
    ...(typeof t.attrs.model === 'string' ? { model: t.attrs.model } : {}), ...(t.attrs.startedBy === 'core' || t.attrs.startedBy === 'owner' ? { startedBy: t.attrs.startedBy } : {}),
    ...was, cwd: String(t.attrs.cwd ?? was?.cwd ?? ''), state, startedAt: Number(t.attrs.startedAt) || Date.now(), updatedAt: t.updatedAt, step: t.summary,
  };
}

function broadcast(msg: ServerMessage) {
  for (const s of sockets) s.deliver(msg);
}

const emit = (w: World, type: string, thing?: string, text?: string, to?: string) => putEvent(w, { id: ++evId, ts: Date.now(), type, thing, text, to });

function putEvent(w: World, event: AtlasEvent) {
  w.events.push(event);
  if (w.events.length > 400) w.events.shift();
  broadcast({ t: 'event', event });
}

function putThing(w: World, thing: Thing) {
  w.things.set(thing.id, thing);
  broadcast({ t: 'things', upsert: [thing] });
}

function dropThing(w: World, id: string) {
  w.things.delete(id);
  const gone = [...w.relations.values()].filter((r) => r.from === id || r.to === id).map((r) => r.id);
  for (const r of gone) w.relations.delete(r);
  if (gone.length) broadcast({ t: 'relations', remove: gone });
  broadcast({ t: 'things', remove: [id] });
}

function putRelation(w: World, r: Relation) {
  w.relations.set(r.id, r);
  broadcast({ t: 'relations', upsert: [r] });
}

function putSession(w: World, s: Session) {
  w.sessions.set(s.id, s);
  broadcast({ t: 'session', session: s });
  const agent = [...w.things.values()].find((t) => t.kind === 'agent' && t.attrs.session === s.id);
  const state = s.state === 'failed' ? 'bad' : s.state === 'finished' || s.state === 'stopped' ? 'idle' : s.state;
  if (agent && (agent.state !== state || agent.summary !== s.step)) putThing(w, { ...agent, state, summary: s.step ?? s.state, updatedAt: Date.now() });
}

function putItem(w: World, item: Item) {
  const i = w.items.findIndex((x) => x.id === item.id);
  if (i >= 0) w.items[i] = item;
  else w.items.push(item);
  broadcast({ t: 'item', item });
}

class Refusal extends Error {}

// ── chats: a stand-in for the model that thinks, writes word by word, and can be stopped ──

const chats = new Map(D.fixtureChats.map((c) => [c.id, c]));
const entries = [...D.fixtureChatEntries];
const writing = new Map<string, () => void>();
const core = { think: true, provider: 'local', model: '' };
const say = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let made = 0;
const fid = (p: string) => `${p}-${Date.now()}-${++made}`;

function putChat(c: Chat, patch: Partial<Chat> = {}) {
  const next = { ...c, ...patch, updatedAt: Date.now() };
  chats.set(c.id, next);
  broadcast({ t: 'chat', chat: next });
  return next;
}
function putEntry(e: ChatEntry) {
  const i = entries.findIndex((x) => x.id === e.id);
  if (i >= 0) entries[i] = e;
  else entries.push(e);
  broadcast({ t: 'chat.entry', entry: e });
}
const THOUGHT = 'The owner tries the fixture. I should say so plainly. Then I show a list and some code, so that the formatting can be judged as well. ';
const PROSE = `This is the fixture, not a model. A real answer would stream in here.

- It scrolls along only while you are at the end.
- Stop ends it, and what was written stays.

\`\`\`ts
const answer = await model.reply(question);
\`\`\`
`;
async function stream(set: (reasoning: string, text: string, done: boolean) => void, think: boolean, stopped: () => boolean, long = false) {
  const thought = think ? THOUGHT.repeat(3) : '';
  const prose = long ? PROSE.repeat(6) : PROSE;
  for (let n = 0; n < thought.length && !stopped(); n += 9) { set(thought.slice(0, n), '', false); await say(30); }
  for (let n = 0; n < prose.length && !stopped(); n += 7) { set(thought, prose.slice(0, n + 7), false); await say(25); if (n + 7 >= prose.length) return set(thought, prose, true); }
}
function answer(chatId: string, parent: string, by?: { provider: Chat['provider']; model?: string }) {
  writing.get(chatId)?.();
  const c = putChat(chats.get(chatId)!, { state: 'answering', leaf: parent });
  let stop = false;
  let last: ChatEntry = { id: fid('a'), chat: chatId, parent, role: 'assistant', text: '', ts: Date.now(), done: false, provider: by?.provider ?? c.provider, model: (by ? by.model : c.model) || undefined };
  const end = () => { if (stop) return; stop = true; writing.delete(chatId); putEntry({ ...last, done: true }); putChat(chats.get(chatId)!, { state: 'idle', leaf: last.id }); };
  writing.set(chatId, end);
  const asked = entries.find((e) => e.id === parent)?.text ?? '';
  void say(400).then(() => stream((reasoning, text, done) => { if (stop) return; last = { ...last, reasoning: reasoning || undefined, text }; if (done) end(); else putEntry(last); }, c.think, () => stop, /long/.test(asked)));
}
/** the message's attachments; the files themselves need a server (or a stand-in) behind /api/attachments */
const attached = new Map<string, Attachment>();
const attachments = (p: Record<string, Json>) => (Array.isArray(p.attachments) && p.attachments.length ? { attachments: p.attachments.map((id) => attached.get(String(id)) ?? { id: String(id), name: String(id), mime: '', size: 0, kind: /\.(png|jpe?g|webp)$/i.test(String(id)) ? 'image' as const : 'text' as const }) } : {});
function ask(chatId: string, parent: string | null, text: string, p: Record<string, Json>) {
  const e: ChatEntry = { id: fid('u'), chat: chatId, parent, role: 'user', from: 'owner', text, ts: Date.now(), done: true, ...attachments(p) };
  putEntry(e);
  answer(chatId, e.id);
}
const deepest = (id: string): string => { const kids = entries.filter((e) => e.parent === id); return kids.length ? deepest(kids[kids.length - 1].id) : id; };

function chatAction(name: string, p: Record<string, Json>): Json {
  if (name === 'chat.models') return D.fixtureModels as unknown as Json;
  if (name === 'chat.list') {
    const q = String(p.query ?? '').toLowerCase();
    return [...chats.values()].filter((c) => !q || c.title.toLowerCase().includes(q) || entries.some((e) => e.chat === c.id && e.text.toLowerCase().includes(q))) as unknown as Json;
  }
  if (name === 'chat.create') {
    return putChat({ id: fid('ch'), provider: String(p.provider) as Chat['provider'], model: p.model ? String(p.model) : undefined, title: '', startedBy: 'owner', think: !!p.think, system: p.system ? String(p.system) : undefined, state: 'idle', createdAt: Date.now(), updatedAt: 0 }) as unknown as Json;
  }
  const c = chats.get(String(p.chat));
  if (!c) throw new Refusal('No such chat.');
  const entry = entries.find((e) => e.id === p.entry);
  switch (name) {
    case 'chat.history': return entries.filter((e) => e.chat === c.id) as unknown as Json;
    case 'chat.send': {
      writing.get(c.id)?.();
      const now = chats.get(c.id)!;
      if (!now.title) putChat(now, { title: String(p.text).slice(0, 50) });
      ask(c.id, now.leaf ?? null, String(p.text), p);
      return null;
    }
    case 'chat.stop': writing.get(c.id)?.(); return null;
    case 'chat.edit': ask(c.id, entry!.parent, String(p.text), p); return null;
    case 'chat.retry': answer(c.id, entry!.parent!, p.provider ? { provider: String(p.provider) as Chat['provider'], model: p.model ? String(p.model) : undefined } : undefined); return null;
    case 'chat.select': putChat(c, { leaf: deepest(entry!.id) }); return null;
    case 'chat.delete': chats.delete(c.id); broadcast({ t: 'chat.removed', id: c.id }); return null;
    case 'chat.update': { const { chat: _, ...patch } = p; putChat(c, patch as Partial<Chat>); return null; }
  }
  throw new Refusal(`"${name}" is not available without a server (fixture mode).`);
}

const NAMES = ['Smith', 'Jones', 'Brown', 'Johnson', 'Jackson', 'Thompson'];
let named = 0;

/** An agent that thinks and writes, for watching a run live. */
function startAgent(w: World, project: Thing, task: string, by: 'owner' | 'core', more: Partial<Session> = {}): Session {
  const id = `s-${Math.random().toString(16).slice(2, 10)}`;
  const s: Session = { id, provider: 'claude', project: project.id, cwd: String(project.attrs.path ?? ''), title: `Agent ${NAMES[named++ % NAMES.length]}`, task: task.split('\n')[0].slice(0, 70), state: 'starting', controllable: true, startedBy: by, startedAt: Date.now(), updatedAt: Date.now(), step: 'starting', ...more };
  putSession(w, s);
  putThing(w, { id: `agent:${id}`, kind: 'agent', name: s.title, parent: project.id, state: 'starting', summary: 'starting', attrs: { session: id, provider: s.provider, controllable: true, state: 'starting', startedAt: Date.now(), cwd: s.cwd, startedBy: by, edits: 0 }, source: 'fixture', updatedAt: Date.now() });
  if (by === 'core') putRelation(w, { id: `dispatched:core:atlas>agent:${id}`, from: 'core:atlas', to: `agent:${id}`, kind: 'dispatched', origin: 'observed', status: 'active', attrs: { label: 'sent by Atlas' }, source: 'fixture' });
  putItem(w, { id: `${id}-1`, session: id, turn: 1, ts: Date.now(), type: 'user', text: task, from: by, prompt: `# Charter\nWork only inside the project.\n\n# Task\n${task}` });
  emit(w, 'agent.started', `agent:${id}`, `${id} started on ${project.name}`);
  void say(900).then(async () => {
    putSession(w, { ...w.sessions.get(id)!, state: 'running', step: 'reading the briefing', updatedAt: Date.now() });
    const live = () => w.sessions.get(id)?.state !== 'running';
    const ts = Date.now();
    await stream((reasoning, text) => {
      putItem(w, { id: `${id}-2`, session: id, turn: 1, ts, type: 'thinking', text: reasoning || '…' });
      if (text) putItem(w, { id: `${id}-3`, session: id, turn: 1, ts: ts + 1, type: 'assistant', text });
    }, true, live, true);
  });
  return s;
}

async function action(name: string, p: Record<string, Json>): Promise<Json> {
  const w = await world!;
  if (name === 'attachment.fromFile') {
    const file = String(p.path).split(/[\\/]/).pop()!;
    const a: Attachment = { id: file, name: file, mime: 'text/plain', size: 18_430, kind: 'text' };
    attached.set(a.id, a);
    return a as unknown as Json;
  }
  if (name.startsWith('chat.')) return chatAction(name, p);
  if (name.startsWith('terminal.')) return terminalAction(name, p, w.things, (text) => new Refusal(text));
  if (name.startsWith('git.') || name.startsWith('github.')) return gitAction(name, p, w.things, (text) => new Refusal(text), (project) => emit(w, 'git.changed', project));
  if (RUN_ACTIONS.includes(name)) {
    return runAction(name, p, (id) => w.sessions.get(id), (s) => putSession(w, s), (id, option) => { if (w.attention.has(id)) void action('attention.resolve', { id, option }); },
      (id, text) => putItem(w, { id: `u${Date.now()}`, session: id, turn: 2, ts: Date.now(), type: 'user', from: 'owner', text })) ?? null;
  }
  const thing = (id: unknown) => {
    const x = w.things.get(String(id)) ?? [...w.things.values()].find((t) => t.name === id || t.id.endsWith(`:${id}`));
    if (!x) throw new Refusal(`Nothing called "${id}" here.`);
    return x;
  };
  switch (name) {
    case 'app.list':
      return [...w.things.values()].filter((t) => t.kind === 'app').map((a) => ({ id: a.id, name: a.name, state: a.state ?? 'stopped', url: a.attrs.url ?? null, health: a.attrs.health ?? 'unknown', gpu: !!a.attrs.gpu, machine: a.parent ?? null }));
    case 'app.start': {
      const a = thing(p.app);
      if (!a.attrs.startable) throw new Refusal(`${a.name} has no start command. Add one in Settings → Apps.`);
      putThing(w, { ...a, state: 'starting', updatedAt: Date.now() });
      setTimeout(() => {
        putThing(w, { ...a, state: 'running', attrs: { ...a.attrs, health: 'up', startedAt: Date.now(), pid: 7000 + Math.round(Math.random() * 999) }, updatedAt: Date.now() });
        emit(w, 'app.started', a.id, `${a.name} running`);
      }, 1600);
      return null;
    }
    case 'app.stop': {
      const a = thing(p.app);
      if (a.id === 'app:atlasos') throw new Refusal('Not stopping AtlasOS: you are using it right now.');
      putThing(w, { ...a, state: 'stopped', attrs: { ...a.attrs, health: 'unknown', pid: null }, updatedAt: Date.now() });
      emit(w, 'app.stopped', a.id, `${a.name} stopped`);
      return null;
    }
    case 'app.open': {
      const a = thing(p.app);
      return { url: String(a.attrs.url ?? ''), local: a.parent === 'machine:workstation' };
    }
    case 'attention.resolve': {
      const item = w.attention.get(String(p.id));
      if (!item) throw new Refusal('This item is no longer open.');
      w.attention.delete(item.id);
      broadcast({ t: 'attention', item: { ...item, state: 'resolved', resolution: String(p.option) } });
      emit(w, 'attention.resolved', item.thing, `${item.title}: ${p.option}`);
      if (item.id === 'at-pause' && p.option === 'go') void action('agent.goOn', { session: item.session! });
      if (item.id.startsWith('wants-')) {
        const s = w.sessions.get(item.session!);
        if (s) putSession(w, { ...s, state: 'running', step: 'Bash npm test', updatedAt: Date.now() });
      }
      if (item.session === 'arm-motion' && item.kind === 'permission') {
        const s = w.sessions.get('arm-motion');
        if (s) putSession(w, { ...s, state: 'running', step: p.option === 'allow' ? 'uploading to test arm #2' : 'continues without the upload', updatedAt: Date.now() });
        const tool = w.items.find((x) => x.session === 'arm-motion' && x.tool?.status === 'running');
        if (tool?.tool) putItem(w, { ...tool, tool: { ...tool.tool, status: p.option === 'allow' ? 'ok' : 'denied', output: p.option === 'allow' ? 'Flashing… done. 412 KB written, verified.' : 'denied by owner' } });
      }
      return null;
    }
    case 'attention.list':
      return [...w.attention.values()].map((a) => ({ id: a.id, kind: a.kind, title: a.title }));
    case 'agent.providers':
      return [{ id: 'claude', name: 'Claude', ok: true, options: { effort: ['low', 'medium', 'high', 'xhigh', 'max'], plan: true, compact: true } }, { id: 'codex', name: 'Codex', ok: true }, { id: 'local', name: 'Local model', ok: false, reason: 'The GPU is busy with Image Studio.' }];
    case 'agent.dispatch': {
      const project = thing(p.project);
      const s = startAgent(w, project, String(p.task), 'owner', { ...(p.provider && p.provider !== 'auto' ? { provider: String(p.provider) } : {}), ...(p.model ? { model: String(p.model) } : {}) });
      return { session: s.id, provider: s.provider, project: project.id };
    }
    case 'agent.send': {
      const s = w.sessions.get(String(p.session));
      if (!s) throw new Refusal('No such session.');
      if (!s.controllable) throw new Refusal('This session was started outside AtlasOS and is view-only.');
      putItem(w, { id: `u${Date.now()}`, session: s.id, turn: 2, ts: Date.now(), type: 'user', from: 'owner', text: String(p.text) });
      putSession(w, { ...s, state: 'running', paused: undefined, ...(typeof p.plan === 'boolean' ? { plan: p.plan || undefined } : {}), updatedAt: Date.now() });
      return null;
    }
    case 'agent.interrupt':
    case 'agent.stop': {
      const s = w.sessions.get(String(p.session));
      if (!s) throw new Refusal('No such session.');
      putSession(w, { ...s, state: name === 'agent.stop' ? 'stopped' : 'idle', step: name === 'agent.stop' ? 'stopped by owner' : 'interrupted', updatedAt: Date.now() });
      if (name === 'agent.stop') emit(w, 'agent.finished', `agent:${s.id}`, `${s.id} stopped by owner`);
      return null;
    }
    case 'agent.close': {
      const s = w.sessions.get(String(p.session));
      if (!s) throw new Refusal('No such session.');
      putSession(w, p.on === false ? { ...s, closed: undefined, kept: Date.now() } : { ...s, closed: Date.now(), kept: undefined });
      return null;
    }
    case 'agent.delete':
      w.sessions.delete(String(p.session));
      broadcast({ t: 'session.removed', id: String(p.session) });
      return null;
    case 'agent.model': {
      const s = w.sessions.get(String(p.session))!;
      putSession(w, { ...s, ...(p.model !== undefined ? { model: String(p.model) || undefined } : {}), ...(typeof p.think === 'boolean' ? { think: p.think } : {}), ...(typeof p.effort === 'string' ? { effort: p.effort || undefined } : {}), updatedAt: Date.now() });
      return null;
    }
    case 'agent.continue': {
      const s = w.sessions.get(String(p.session))!;
      const next = startAgent(w, thing(s.project), s.task ?? s.title, 'owner', { provider: String(p.provider), model: p.model ? String(p.model) : undefined, continues: s.id });
      return { session: next.id };
    }
    case 'job.list':
      return D.fixtureJobs as unknown as Json;
    case 'config.get':
      return { value: { core: { think: core.think, provider: core.provider, fallbackModel: core.model || 'claude-haiku-5-5' }, providers: { local: { model: 'demo-7b' } }, agents: { limits: { steps: 1000, minutes: 240, costUsd: 50, tokens: 100_000_000 }, continueAfterReset: false, withHooks: [], filesLanguage: '' }, places: [], machines: [], apps: [] }, file: {}, problems: [] };
    case 'core.think':
      core.think = !!p.on;
      return null;
    case 'core.model':
      core.provider = String(p.provider);
      core.model = String(p.model ?? '');
      return null;
    case 'relation.confirm':
    case 'relation.dismiss': {
      const r = w.relations.get(String(p.id));
      if (!r) throw new Refusal('No such relation.');
      if (name === 'relation.dismiss') {
        w.relations.delete(r.id);
        broadcast({ t: 'relations', remove: [r.id] });
      } else {
        const next: Relation = { ...r, origin: 'declared', status: 'active' };
        putRelation(w, next);
      }
      return null;
    }
    case 'core.history':
      return w.core as unknown as Json;
    case 'core.reset':
      w.core = [];
      return null;
    case 'core.stop':
      writing.get('core')?.();
      return null;
    case 'core.say': {
      const id = `o${Date.now()}`;
      const owner: CoreMessage = { id, role: 'owner', text: String(p.text), ts: Date.now(), done: true };
      w.core.push(owner);
      broadcast({ t: 'core', message: owner });
      const reply: CoreMessage = { id: `r${Date.now()}`, role: 'core', text: '', ts: Date.now(), done: false, via: core.provider as 'local' };
      if (/agent/i.test(owner.text)) {
        // "start an agent …": Atlas dispatches one, so following it can be seen
        void say(600).then(() => {
          const s = startAgent(w, thing('sensor-board'), owner.text, 'core');
          const m: CoreMessage = { id: `x${Date.now()}`, role: 'action', text: 'agent.dispatch sensor-board', ts: Date.now(), done: true, action: { name: 'agent.dispatch', params: { project: 'sensor-board' }, ok: true, opened: { session: s.id } } };
          w.core.push(m);
          broadcast({ t: 'core', message: m });
        });
      }
      let stop = false;
      writing.set('core', () => { stop = true; });
      void say(1200).then(() => stream((reasoning, text, done) => {
        const m = { ...reply, ...(reasoning ? { reasoning } : {}), text, done };
        broadcast({ t: 'core', message: m });
        if (done) w.core.push(m);
      }, core.think, () => stop));
      return { id };
    }
    case 'fs.list': {
      const path = String(p.path ?? ''), all = demo.demoList(path).map((e) => ({ ...e, hidden: e.name.startsWith('.') })).filter((e) => p.hidden || !e.hidden);
      return { path, entries: all, total: all.length, truncated: false };
    }
    case 'file.list': {
      const path = String(p.path ?? '');
      return { path, entries: demo.demoList(path) } as unknown as Json;
    }
    case 'map.pin': {
      const path = String(p.path ?? ''), at = norm(path), all = [...w.things.values()];
      const there = all.find((t) => t.kind === 'pin' && norm(String(t.attrs.path)) === at);
      if (there) return { pin: there.id };
      const drive = all.filter((t) => t.kind === 'drive' && inside(norm(String(t.attrs.mount)), at)).sort((a, b) => String(b.attrs.mount).length - String(a.attrs.mount).length)[0];
      const target = all.find((t) => (t.kind === 'place' || t.kind === 'project') && norm(String(t.attrs.path)) === at);
      const name = String(p.name ?? (base(path) || path));
      const pin: Thing = {
        id: `pin:${at.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}`, kind: 'pin', name, parent: drive?.id ?? 'machine:workstation', source: 'fixture', updatedAt: Date.now(),
        attrs: { path, ...(target ? { target: target.id } : {}), order: 1 + Math.max(-1, ...all.filter((t) => t.kind === 'pin').map((t) => Number(t.attrs.order) || 0)) },
      };
      putThing(w, pin);
      return { pin: pin.id };
    }
    case 'map.unpin': {
      const at = norm(String(p.path ?? ''));
      for (const t of [...w.things.values()]) if (t.kind === 'pin' && norm(String(t.attrs.path)) === at) dropThing(w, t.id);
      return null;
    }
    case 'file.search': {
      const q = String(p.query).toLowerCase();
      const dirs = [...w.things.values()].filter((t) => t.kind === 'project' || t.kind === 'area');
      return dirs.flatMap((d) => demo.demoList(String(d.attrs.path))).filter((f) => !f.dir && f.name.toLowerCase().includes(q)).slice(0, Number(p.limit) || 50) as unknown as Json;
    }
    case 'file.grep':
      return D.fixtureCode.split('\n').map((text, i) => ({ path: 'C:\\Users\\Owner\\Development\\robot-arm\\src\\bus\\motion.c', line: i + 1, text })).filter((x) => x.text.toLowerCase().includes(String(p.query).toLowerCase())).slice(0, 50);
    case 'file.open':
    case 'file.reveal':
      return null;
    case 'file.rename':
    case 'file.move':
    case 'file.delete':
      throw new Refusal('The fixture does not touch the disk.');
    case 'usage.get':
      return { begun: D.fixtureTokens[0].day, rows: D.fixtureTokens.slice(Number(p.days) > 1 ? 0 : 5) } as unknown as Json;
    case 'limits.get':
      return D.fixtureLimits as unknown as Json;
    case 'model.test':
      return { ok: true, seconds: 1.4, tokensPerSec: 47.6 };
    case 'memory.confirm':
    case 'memory.dismiss':
      return null;
    case 'knowledge.search':
      return [{ title: 'Message bus', snippet: 'A message bus lets several parts of a program talk to each other…', ref: 'A/Message_bus', source: 'wikipedia' }];
    default:
      throw new Refusal(`"${name}" is not available without a server (fixture mode).`);
  }
}

const RealWebSocket = typeof WebSocket !== 'undefined' ? WebSocket : (undefined as never);

/** the ones the interface looks for before it offers them */
const ACTIONS: ActionInfo[] = ['fs.list', 'map.pin', 'map.unpin', 'file.open', 'file.reveal', 'agent.stop', 'usage.get', 'terminal.open', 'terminal.list', 'git.run.changes', ...RUN_ACTIONS].map((name) => ({ name, description: '', params: { type: 'object', properties: {} }, audience: 'owner', module: 'fixture' }));

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  url: string;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;

  constructor(url: string | URL, protocols?: string | string[]) {
    this.url = String(url);
    if (!/\/ws$/.test(new URL(this.url, location.href).pathname)) return new RealWebSocket(url, protocols) as unknown as FakeSocket;
    sockets.add(this);
    world ??= load();
    world.then(async (w) => {
      this.readyState = 1;
      this.onopen?.(new Event('open'));
      this.deliver({ t: 'hello', version: 'fixture', actions: ACTIONS, user: { signedIn: true } });
      this.deliver({
        t: 'snapshot', things: [...w.things.values()], relations: [...w.relations.values()], sessions: [...w.sessions.values()],
        attention: [...w.attention.values()], limits: D.fixtureLimits, stats: D.fixtureStats,
      });
      life(w);
    });
  }

  deliver(msg: ServerMessage) {
    if (this.readyState !== 1) return;
    const data = JSON.stringify(msg);
    queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
  }

  send(raw: string) {
    const msg = JSON.parse(raw) as { t: string; id?: string; name?: string; params?: Record<string, Json> };
    if (msg.t !== 'action') return;
    action(msg.name!, msg.params ?? {}).then(
      (result) => this.deliver({ t: 'result', id: msg.id!, ok: true, result }),
      (e: Error) => this.deliver({ t: 'result', id: msg.id!, ok: false, error: e.message }),
    );
  }

  close() {
    this.readyState = 3;
    sockets.delete(this);
  }

  addEventListener() {}
  removeEventListener() {}
}

let living = false;
function life(w: World) {
  if (living) return;
  living = true;
  if (query.has('calm')) return;
  demo.demoLife({
    get: (id) => w.things.get(id),
    remove: (id) => dropThing(w, id),
    put: (t) => {
      const agent = t.kind === 'agent' && typeof t.attrs.session === 'string' ? { ...t, attrs: { ...t.attrs, session: w.sessions.has(t.name) ? t.name : t.attrs.session } } : t;
      putThing(w, agent);
      if (agent.kind !== 'agent') return;
      const s = sessionFor(agent, w.sessions.get(String(agent.attrs.session)));
      putSession(w, s);
      // what it waited for was answered or is no longer needed
      if (s.state !== 'waiting') for (const a of w.attention.values()) if (a.session === s.id && a.id.startsWith('wants-')) { w.attention.delete(a.id); broadcast({ t: 'attention', item: { ...a, state: 'resolved' } }); }
    },
    voice: (voice) => broadcast({ t: 'voice', voice }),
    event: (e) => {
      const agent = e.type === 'attention.added' ? w.things.get(e.thing ?? '') : undefined;
      if (!agent) return putEvent(w, e);
      const item: AttentionItem = { id: `wants-${e.id}`, kind: 'permission', title: `Run \`npm run bench\``, detail: 'Measures the event bus under load, about a minute', thing: agent.id, session: String(agent.attrs.session), options: [{ id: 'allow', label: 'Approve', style: 'primary' }, { id: 'deny', label: 'Deny', style: 'danger' }], state: 'open', createdAt: Date.now(), data: { command: 'npm run bench', cwd: String(agent.attrs.cwd) } };
      if (!query.has('quiet')) { w.attention.set(item.id, item); broadcast({ t: 'attention', item }); }
      putEvent(w, { ...e, data: { ...e.data, id: item.id } });
    },
  });
  setInterval(() => {
    const ws = D.fixtureStats[0];
    const gpu = ws.gpu!;
    gpu.utilPct = Math.max(4, Math.min(96, gpu.utilPct + (Math.random() - 0.5) * 8));
    ws.cpuPct = Math.max(5, Math.min(90, ws.cpuPct + (Math.random() - 0.5) * 6));
    ws.ts = Date.now();
    broadcast({ t: 'stats', stats: { ...ws, gpu: { ...gpu } } });
  }, 3000);
}

function respond(body: unknown, status = 200) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json' } });
}

function install() {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return realFetch(input, init);
    world ??= load();
    const w = await world;
    const path = url.pathname;
    if (path === '/api/access/status') return respond({ error: 'Not found' }, 404);
    const items = /^\/api\/sessions\/([^/]+)\/items$/.exec(path);
    if (items) return respond(w.items.filter((x) => x.session === decodeURIComponent(items[1])));
    if (path === '/api/events') {
      const thing = url.searchParams.get('thing');
      return respond(w.events.filter((e) => !thing || e.thing === thing || e.to === thing).slice(-Number(url.searchParams.get('limit') ?? 200)));
    }
    if (path === '/api/files/content') return respond(D.fixtureCode);
    const act = /^\/api\/actions\/(.+)$/.exec(path);
    if (act) {
      try {
        const params = init?.body ? JSON.parse(String(init.body)) : {};
        return respond({ ok: true, result: await action(act[1], params) });
      } catch (e) {
        return respond({ ok: false, error: (e as Error).message }, 400);
      }
    }
    return respond({ error: 'Not available in fixture mode.' }, 404);
  };
  (window as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
}

if (FIXTURE) install();
