// Client state and the connection to the server. Everything the UI does goes through act(name, params):
// the same actions Atlas uses. Live data arrives over one WebSocket and lands in this store.
import { create } from 'zustand';
import type {
  ActionInfo, AtlasEvent, AttentionItem, Chat, ChatEntry, ClientMessage, CoreMessage, CoreState, Item, Json, LimitGauge, MachineStats, ModelJob, Relation, ServerMessage, ServiceEntry, ServiceTalk, Session, Thing, UiCommand, Voice,
} from '@atlas/protocol';

export interface Message { id: number; text: string; level: 'ok' | 'warn' | 'bad'; ts: number }

/** how long a message stays; a failure stays until it is closed */
export const TOAST_MS: Record<Message['level'], number> = { ok: 5000, warn: 10_000, bad: 0 };
const KEEP_MESSAGES = 20;

export interface AtlasState {
  /** offline: no connection. login: the server wants a sign-in. setup: first start, no password yet. */
  connection: 'connecting' | 'online' | 'offline' | 'login' | 'setup';
  /** the server said it goes down on purpose; cleared once it is back */
  goingDown: 'stop' | 'restart' | null;
  /** when it said so */
  downSince: number;
  things: Record<string, Thing>;
  relations: Record<string, Relation>;
  sessions: Record<string, Session>;
  attention: AttentionItem[];
  limits: LimitGauge[];
  stats: Record<string, MachineStats>;
  /** newest last, capped */
  events: AtlasEvent[];
  actions: ActionInfo[];
  core: CoreMessage[];
  /** whether Atlas is answering, as the server says; null: an older server that does not say */
  coreState: CoreState | null;
  /** conversations with single models, the owner's and Atlas's */
  chats: Record<string, Chat>;
  /** entries per chat; a chat is absent until its history was asked for or something arrived */
  chatEntries: Record<string, ChatEntry[]>;
  /** calls AtlasOS makes to a model on its own */
  jobs: Record<string, ModelJob>;
  /** what connected services asked and got; entries only of the ones opened here or running */
  serviceTalks: Record<string, ServiceTalk>;
  serviceEntries: Record<string, ServiceEntry[]>;
  /** thing selected on the map / in a list */
  selected: string | null;
  /** session whose run is open; its items stream in */
  watching: string | null;
  items: Item[];
  /** which panel is open in the side area (panel id), if any */
  panel: string | null;
  toasts: Message[];
  /** the last messages shown as toasts, newest last; the Log panel lists them */
  messages: Message[];
  select(id: string | null): void;
  watch(session: string | null): void;
  openPanel(panel: string | null, thing?: string): void;
  toast(text: string, level?: 'ok' | 'warn' | 'bad'): void;
}

let toastId = 0;

export const useAtlas = create<AtlasState>((set, get) => ({
  connection: 'connecting', goingDown: null, downSince: 0,
  things: {}, relations: {}, sessions: {}, attention: [], limits: [], stats: {}, events: [], actions: [], core: [], coreState: null, chats: {}, chatEntries: {}, jobs: {}, serviceTalks: {}, serviceEntries: {},
  selected: null, watching: null, items: [], panel: null, toasts: [], messages: [],
  select: (id) => set({ selected: id }),
  watch: (session) => {
    set({ watching: session, items: [] });
    send({ t: 'watch', session });
    if (session) void loadItems(session);
  },
  openPanel: (name, thing) => {
    const panel = name === 'agents' ? 'chats' : name; // agent runs live in the Chats workspace; the server may still say "agents"
    set(thing ? { panel, selected: thing } : { panel });
  },
  toast: (text, level = 'ok') => {
    const m: Message = { id: ++toastId, text, level, ts: Date.now() };
    set((s) => ({
      // the same failure again replaces the one still shown
      toasts: [...s.toasts.filter((t) => t.text !== text || t.level !== level), m],
      messages: [...s.messages, m].slice(-KEEP_MESSAGES),
    }));
    if (TOAST_MS[level]) setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== m.id) })), TOAST_MS[level]);
  },
}));

/** The items of a run so far. What streamed in meanwhile is newer than the answer and wins. */
async function loadItems(session: string) {
  try {
    const items = await api<Item[]>(`/api/sessions/${encodeURIComponent(session)}/items`);
    if (useAtlas.getState().watching !== session) return;
    useAtlas.setState((s) => ({ items: mergeById(items, s.items) }));
  } catch { /* the run shows what streams in */ }
}

/** `older` with the entries of `newer` put in place (same id) or appended. */
export function mergeById<T extends { id: string }>(older: T[], newer: T[]): T[] {
  const live = new Map(newer.map((x) => [x.id, x]));
  const known = new Set(older.map((x) => x.id));
  return [...older.map((x) => live.get(x.id) ?? x), ...newer.filter((x) => !known.has(x.id))];
}

/** One streamed entry: replaces the one with its id, else goes to the end. */
const upsert = <T extends { id: string }>(list: T[], x: T): T[] => {
  const i = list.findIndex((y) => y.id === x.id);
  return i >= 0 ? list.map((y, n) => (n === i ? x : y)) : [...list, x];
};

// ── UI commands from the server (Atlas focusing the map, opening an app) ──

type UiListener = (command: UiCommand) => void;
const uiListeners = new Set<UiListener>();
/** The map and the shell subscribe here to follow what Atlas does. */
export function onUi(fn: UiListener) {
  uiListeners.add(fn);
  return () => { uiListeners.delete(fn); };
}

type EventListener = (event: AtlasEvent) => void;
const eventListeners = new Set<EventListener>();
/** Live events, for drawing flow on the map without going through React state. */
export function onEvent(fn: EventListener) {
  eventListeners.add(fn);
  return () => { eventListeners.delete(fn); };
}

type VoiceListener = (voice: Voice) => void;
const voiceListeners = new Set<VoiceListener>();
/** What agents think and write as it comes, for the map. It is kept nowhere. */
export function onVoice(fn: VoiceListener) {
  voiceListeners.add(fn);
  return () => { voiceListeners.delete(fn); };
}

type SessionListener = (session: Session) => void;
const sessionListeners = new Set<SessionListener>();
/** Sessions that appear while connected (not the ones already there when the page opened). */
export function onNewSession(fn: SessionListener) {
  sessionListeners.add(fn);
  return () => { sessionListeners.delete(fn); };
}

type ChatListener = (chat: Chat) => void;
const chatListeners = new Set<ChatListener>();
/** Chats created while connected. */
export function onNewChat(fn: ChatListener) {
  chatListeners.add(fn);
  return () => { chatListeners.delete(fn); };
}

export interface Back { /** a new server process, not only a new connection */ restarted: boolean; /** ms since the server said it restarts, if it did */ took?: number }
type BackListener = (back: Back) => void;
const backListeners = new Set<BackListener>();
/** The connection is there again after it was lost. */
export function onBack(fn: BackListener) {
  backListeners.add(fn);
  return () => { backListeners.delete(fn); };
}

// ── HTTP ──

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T = unknown>(path: string, body?: unknown, method?: string): Promise<T> {
  const res = await fetch(path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const text = await res.text();
  let data: unknown = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  if (!res.ok) {
    if (res.status === 401) useAtlas.setState({ connection: 'login' });
    throw new ApiError(res.status, (data as { error?: string })?.error ?? res.statusText);
  }
  return data as T;
}

// ── actions ──

let nextCall = 0;
const pending = new Map<string, { resolve: (v: Json) => void; reject: (e: Error) => void }>();

/** Call a server action. Rejects with the server's message; show it to the owner. */
export function act<T = Json>(name: string, params: Record<string, unknown> = {}): Promise<T> {
  if (socket?.readyState === WebSocket.OPEN) {
    const id = String(++nextCall);
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: Json) => void, reject });
      send({ t: 'action', id, name, params: params as Record<string, Json> });
    });
  }
  return api<{ result: T }>(`/api/actions/${name}`, params).then((r) => r.result);
}

// ── WebSocket ──

let socket: WebSocket | null = null;
let retry = 0;
/** the server process of the last connection; null: there was none yet */
let server: { started?: number } | null = null;

/** Until the next try: longer each time, but while a restart is awaited the owner is watching. */
const wait = () => {
  const { goingDown, downSince } = useAtlas.getState();
  return goingDown === 'restart' && Date.now() - downSince < 180_000 ? 1000 : Math.min(1000 * 2 ** retry++, 15000);
};

function send(msg: ClientMessage) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

const index = <T extends { id: string }>(list: T[]) => Object.fromEntries(list.map((x) => [x.id, x]));

function receive(msg: ServerMessage) {
  const s = useAtlas.getState();
  switch (msg.t) {
    case 'hello': {
      const was = server, same = was?.started !== undefined && was.started === msg.started;
      server = { started: msg.started };
      // connected once more to the server that is about to end: it is still going down
      useAtlas.setState({ actions: msg.actions, connection: 'online', ...(same && s.goingDown ? {} : { goingDown: null }) });
      if (was && !(same && s.goingDown)) {
        const back: Back = { restarted: !same, ...(s.goingDown === 'restart' ? { took: Date.now() - s.downSince } : {}) };
        for (const fn of backListeners) fn(back);
      }
      if (s.watching) {
        send({ t: 'watch', session: s.watching });
        if (s.items.length) void loadItems(s.watching); // reconnected: fetch what was missed
      }
      act<Chat[]>('chat.list').then((list) => { if (Array.isArray(list)) useAtlas.setState({ chats: index(list) }); }).catch((e) => {
        // an older server has no chats; anything else is said, so an empty list is not mistaken for no chats
        const why = e instanceof Error ? e.message : String(e);
        console.warn('chat.list failed:', why);
        if (!/^(Unknown action|Connection lost)/.test(why)) useAtlas.getState().toast(`The chats could not be loaded: ${why}`, 'warn');
      });
      act<ModelJob[]>('job.list').then((list) => { if (Array.isArray(list)) useAtlas.setState({ jobs: index(list) }); }).catch(() => { /* an older server does not list its jobs */ });
      act<ServiceTalk[]>('gateway.talks', { limit: 300 }).then((list) => { if (Array.isArray(list)) useAtlas.setState({ serviceTalks: index(list) }); }).catch(() => { /* an older server has no connected services */ });
      break;
    }
    case 'snapshot':
      useAtlas.setState({
        things: index(msg.things), relations: index(msg.relations), sessions: index(msg.sessions),
        attention: msg.attention, limits: msg.limits, stats: Object.fromEntries(msg.stats.map((x) => [x.machine, x])), coreState: msg.core ?? null,
      });
      break;
    case 'things': {
      const things = { ...s.things };
      for (const t of msg.upsert ?? []) things[t.id] = t;
      for (const id of msg.remove ?? []) delete things[id];
      useAtlas.setState({ things });
      break;
    }
    case 'relations': {
      const relations = { ...s.relations };
      for (const r of msg.upsert ?? []) relations[r.id] = r;
      for (const id of msg.remove ?? []) delete relations[id];
      useAtlas.setState({ relations });
      break;
    }
    case 'event':
      if (msg.event.type === 'server.stopping') useAtlas.setState({ goingDown: 'stop', downSince: Date.now() });
      if (msg.event.type === 'server.restarting') useAtlas.setState({ goingDown: 'restart', downSince: Date.now() });
      useAtlas.setState({ events: [...s.events.slice(-299), msg.event] });
      for (const fn of eventListeners) fn(msg.event);
      break;
    case 'session':
      useAtlas.setState({ sessions: { ...s.sessions, [msg.session.id]: msg.session } });
      if (!s.sessions[msg.session.id]) for (const fn of sessionListeners) fn(msg.session);
      break;
    case 'session.removed': {
      const { [msg.id]: _session, ...sessions } = s.sessions;
      useAtlas.setState({ sessions, ...(s.watching === msg.id ? { items: [] } : {}) });
      break;
    }
    case 'voice':
      for (const fn of voiceListeners) fn(msg.voice);
      break;
    case 'item':
      if (msg.item.session === s.watching) {
        useAtlas.setState({ items: upsert(s.items, msg.item) });
      }
      break;
    case 'attention':
      useAtlas.setState({
        attention: msg.item.state === 'open'
          ? [...s.attention.filter((a) => a.id !== msg.item.id), msg.item]
          : s.attention.filter((a) => a.id !== msg.item.id),
      });
      break;
    case 'limits':
      useAtlas.setState({ limits: msg.limits });
      break;
    case 'stats':
      useAtlas.setState({ stats: { ...s.stats, [msg.stats.machine]: msg.stats } });
      break;
    case 'core': {
      useAtlas.setState({ core: upsert(s.core, msg.message).slice(-200) });
      break;
    }
    case 'core.state':
      useAtlas.setState({ coreState: { busy: msg.busy, queued: msg.queued } });
      break;
    case 'chat':
      useAtlas.setState({ chats: { ...s.chats, [msg.chat.id]: msg.chat } });
      if (!s.chats[msg.chat.id] && Date.now() - msg.chat.createdAt < 60_000) for (const fn of chatListeners) fn(msg.chat);
      break;
    case 'chat.removed': {
      const { [msg.id]: _chat, ...chats } = s.chats;
      const { [msg.id]: _entries, ...chatEntries } = s.chatEntries;
      useAtlas.setState({ chats, chatEntries });
      break;
    }
    case 'chat.entry':
      useAtlas.setState({ chatEntries: { ...s.chatEntries, [msg.entry.chat]: upsert(s.chatEntries[msg.entry.chat] ?? [], msg.entry) } });
      break;
    case 'service.talk':
      useAtlas.setState({ serviceTalks: { ...s.serviceTalks, [msg.talk.id]: msg.talk } });
      break;
    case 'service.removed': {
      const { [msg.id]: _talk, ...serviceTalks } = s.serviceTalks;
      const { [msg.id]: _entries, ...serviceEntries } = s.serviceEntries;
      useAtlas.setState({ serviceTalks, serviceEntries });
      break;
    }
    case 'service.entry':
      useAtlas.setState({ serviceEntries: { ...s.serviceEntries, [msg.entry.talk]: upsert(s.serviceEntries[msg.entry.talk] ?? [], msg.entry) } });
      break;
    case 'job':
      useAtlas.setState({ jobs: { ...s.jobs, [msg.job.id]: msg.job } });
      break;
    case 'ui':
      if (msg.command.c === 'toast') s.toast(msg.command.text, msg.command.level);
      if (msg.command.c === 'focus') s.select(msg.command.thing);
      if (msg.command.c === 'panel') s.openPanel(msg.command.panel, msg.command.thing);
      for (const fn of uiListeners) fn(msg.command);
      break;
    case 'result': {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.ok) p?.resolve(msg.result ?? null);
      else p?.reject(new Error(msg.error ?? 'failed'));
      break;
    }
  }
}

/** Open the live connection. Finds out first whether a sign-in is needed. Call once at start and after login. */
export async function connect() {
  socket?.close();
  try {
    const status = await api<{ configured: boolean; signedIn: boolean }>('/api/access/status');
    if (!status.configured) return useAtlas.setState({ connection: 'setup' });
    if (!status.signedIn) return useAtlas.setState({ connection: 'login' });
  } catch (e) {
    // no access module (development on this machine): go on; anything else: retry
    if (!(e instanceof ApiError && e.status === 404)) {
      useAtlas.setState({ connection: 'offline' });
      return void setTimeout(connect, wait());
    }
  }
  if (useAtlas.getState().goingDown === 'restart') useAtlas.setState({ connection: 'connecting' }); // it answers again
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket = ws;
  ws.onopen = () => { retry = 0; };
  ws.onmessage = (e) => receive(JSON.parse(e.data));
  ws.onclose = () => {
    if (socket !== ws) return;
    for (const p of pending.values()) p.reject(new Error('Connection lost'));
    pending.clear();
    if (useAtlas.getState().connection === 'online' || useAtlas.getState().connection === 'connecting') useAtlas.setState({ connection: 'offline' });
    setTimeout(connect, wait());
  };
}
