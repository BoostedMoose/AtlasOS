// Client state and the connection to the server. Everything the UI does goes through act(name, params):
// the same actions Core uses. Live data arrives over one WebSocket and lands in this store.
import { create } from 'zustand';
import type {
  ActionInfo, AtlasEvent, AttentionItem, ClientMessage, CoreMessage, Item, Json, LimitGauge, MachineStats, Relation, ServerMessage, Session, Thing, UiCommand,
} from '@atlas/protocol';

export interface AtlasState {
  /** offline: no connection. login: the server wants a sign-in. setup: first start, no password yet. */
  connection: 'connecting' | 'online' | 'offline' | 'login' | 'setup';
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
  /** thing selected on the map / in a list */
  selected: string | null;
  /** session whose run is open; its items stream in */
  watching: string | null;
  items: Item[];
  /** which panel is open in the side area (panel id), if any */
  panel: string | null;
  toasts: { id: number; text: string; level: 'ok' | 'warn' | 'bad' }[];
  select(id: string | null): void;
  watch(session: string | null): void;
  openPanel(panel: string | null, thing?: string): void;
  toast(text: string, level?: 'ok' | 'warn' | 'bad'): void;
}

let toastId = 0;

export const useAtlas = create<AtlasState>((set, get) => ({
  connection: 'connecting',
  things: {}, relations: {}, sessions: {}, attention: [], limits: [], stats: {}, events: [], actions: [], core: [],
  selected: null, watching: null, items: [], panel: null, toasts: [],
  select: (id) => set({ selected: id }),
  watch: (session) => {
    set({ watching: session, items: [] });
    send({ t: 'watch', session });
    if (session) {
      api<Item[]>(`/api/sessions/${encodeURIComponent(session)}/items`).then((items) => {
        if (get().watching === session) set({ items });
      }).catch(() => {});
    }
  },
  openPanel: (panel, thing) => set(thing ? { panel, selected: thing } : { panel }),
  toast: (text, level = 'ok') => {
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts, { id, text, level }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 5000);
  },
}));

// ── UI commands from the server (Core focusing the map, opening an app) ──

type UiListener = (command: UiCommand) => void;
const uiListeners = new Set<UiListener>();
/** The map and the shell subscribe here to follow what Core does. */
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

function send(msg: ClientMessage) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

const index = <T extends { id: string }>(list: T[]) => Object.fromEntries(list.map((x) => [x.id, x]));

function receive(msg: ServerMessage) {
  const s = useAtlas.getState();
  switch (msg.t) {
    case 'hello':
      useAtlas.setState({ actions: msg.actions, connection: 'online' });
      if (s.watching) send({ t: 'watch', session: s.watching });
      break;
    case 'snapshot':
      useAtlas.setState({
        things: index(msg.things), relations: index(msg.relations), sessions: index(msg.sessions),
        attention: msg.attention, limits: msg.limits, stats: Object.fromEntries(msg.stats.map((x) => [x.machine, x])),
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
      useAtlas.setState({ events: [...s.events.slice(-299), msg.event] });
      for (const fn of eventListeners) fn(msg.event);
      break;
    case 'session':
      useAtlas.setState({ sessions: { ...s.sessions, [msg.session.id]: msg.session } });
      break;
    case 'item':
      if (msg.item.session === s.watching) {
        const i = s.items.findIndex((x) => x.id === msg.item.id);
        useAtlas.setState({ items: i >= 0 ? s.items.map((x, n) => (n === i ? msg.item : x)) : [...s.items, msg.item] });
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
      const i = s.core.findIndex((m) => m.id === msg.message.id);
      useAtlas.setState({ core: i >= 0 ? s.core.map((m, n) => (n === i ? msg.message : m)) : [...s.core.slice(-199), msg.message] });
      break;
    }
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
      return void setTimeout(connect, Math.min(1000 * 2 ** retry++, 15000));
    }
  }
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket = ws;
  ws.onopen = () => { retry = 0; };
  ws.onmessage = (e) => receive(JSON.parse(e.data));
  ws.onclose = () => {
    if (socket !== ws) return;
    for (const p of pending.values()) p.reject(new Error('Connection lost'));
    pending.clear();
    if (useAtlas.getState().connection === 'online' || useAtlas.getState().connection === 'connecting') useAtlas.setState({ connection: 'offline' });
    setTimeout(connect, Math.min(1000 * 2 ** retry++, 15000));
  };
}
