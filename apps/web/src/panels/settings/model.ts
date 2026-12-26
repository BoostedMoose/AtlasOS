// Settings data: the configuration as the server reports it, saving one section at a time, and the
// actions the pages call. The file (`atlas.config.json`) holds only what the owner set; everything
// else is detected, so a page edits the file's section and shows the detected value where it is silent.
import { useCallback, useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { act, onEvent, useAtlas } from '../../state.ts';

export type Zone = 'read' | 'work' | 'request';
export type Obj = Record<string, unknown>;

/** one empty list, so store selectors return the same value each time */
export const NONE: never[] = [];

export interface PlaceCfg { id: string; name: string; path: string; kind: 'projects' | 'files'; zone: Zone; machine?: string; contentSearch?: boolean }
export interface AppCfg {
  id: string; name: string; url?: string; start?: string; stop?: string; cwd?: string; health?: string;
  gpu?: boolean; machine?: string; project?: string;
  /** the start command comes from the project's Procfile */
  procfile?: boolean;
  /** an app started by AtlasOS keeps running when the server stops; default true */
  keepRunning?: boolean;
}
export interface MachineCfg { id: string; name: string; host?: string }
export interface SourceCfg { id: string; name: string; path: string; enabled: boolean }

export interface Cfg {
  server: { port: number; host: string; https: boolean; httpsPort: number; allowedHosts: string[] };
  machine: { id: string; name: string };
  machines: MachineCfg[];
  places: PlaceCfg[];
  apps: AppCfg[];
  providers: {
    claude: { enabled: boolean; path: string; model: string };
    codex: { enabled: boolean; path: string; model: string };
    /** file, autostart, args: newer servers */
    local: { enabled: boolean; baseUrl: string; model: string; file?: string; autostart?: boolean; autoSleep?: boolean; args?: string; start: string; contextTokens: number };
  };
  core: { provider: 'local' | 'claude'; fallback: 'claude' | 'none'; language: string; fallbackModel?: string; think?: boolean; allow?: Record<string, 'ask' | 'yes'> };
  knowledge: { port: number; sources: SourceCfg[] };
  /** newer servers */
  resources?: { folder: string };
  /** newer servers */
  web?: { enabled: boolean; engine: 'duckduckgo' | 'searxng'; searxngUrl: string };
  editor: string;
  /** newer servers */
  desktop?: { trayIcon: boolean };
  /** newer servers */
  storage?: { observedDays: number; ownDays: number };
  /** newer servers */
  terminal?: { enabled: boolean };
  /** newer servers */
  agents?: { limits: { steps: number; minutes: number; costUsd: number; tokens: number }; continueAfterReset: boolean; withHooks: string[] };
  git: string;
  limits: { memoryChars: number; briefingSectionChars: number; startContextChars: number };
  notifications: { quietHours: { enabled: boolean; from: string; to: string }; agentFinished: { enabled: boolean; minMinutes: number } };
}

export interface ConfigData {
  value: Cfg;
  file: Obj;
  problems: string[];
  /** what this machine yields with an empty file (newer servers) */
  detected?: Cfg;
  /** the config file (newer servers) */
  path?: string;
}

interface SettingsStore {
  data: ConfigData | null;
  error: string | null;
  load(): Promise<void>;
}

export const useSettings = create<SettingsStore>((set) => ({
  data: null,
  error: null,
  load: async () => {
    try {
      const data = await act<ConfigData>('config.get');
      set({ data, error: null });
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },
}));

let following = false;
/** Load the configuration once and follow changes (Settings, Atlas, or the file edited by hand). */
export function useConfig() {
  const data = useSettings((s) => s.data);
  const error = useSettings((s) => s.error);
  const online = useAtlas((s) => s.connection === 'online');
  useEffect(() => {
    if (!following) {
      following = true;
      onEvent((e) => { if (e.type === 'config.changed') void useSettings.getState().load(); });
    }
  }, []);
  useEffect(() => { if (online) void useSettings.getState().load(); }, [online]);
  return { data, error };
}

/** Save one top-level section of the file. Returns the problems the server found afterwards. */
export async function saveSection(section: string, value: unknown): Promise<string[]> {
  const r = await act<{ problems?: string[] } | null>('config.set', { section, value });
  await useSettings.getState().load();
  return r?.problems ?? [];
}

// ── paths inside objects ──

export function getIn(obj: unknown, path: string[]): unknown {
  let cur = obj;
  for (const k of path) {
    if (typeof cur !== 'object' || cur === null) return undefined;
    cur = (cur as Obj)[k];
  }
  return cur;
}

export function setIn(obj: Obj, path: string[], value: unknown): Obj {
  const [k, ...rest] = path;
  const child = obj[k];
  return { ...obj, [k]: rest.length ? setIn(typeof child === 'object' && child && !Array.isArray(child) ? (child as Obj) : {}, rest, value) : value };
}

/** Remove a key; parents left empty are removed too. */
export function unsetIn(obj: Obj, path: string[]): Obj {
  const [k, ...rest] = path;
  if (!(k in obj)) return obj;
  const out = { ...obj };
  if (!rest.length) {
    delete out[k];
    return out;
  }
  const child = obj[k];
  if (typeof child !== 'object' || !child || Array.isArray(child)) return obj;
  const next = unsetIn(child as Obj, rest);
  if (Object.keys(next).length) out[k] = next;
  else delete out[k];
  return out;
}

/** JSON with sorted keys, so two objects compare equal regardless of key order. */
export function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Obj)[k]]))
    : x));
}

// ── save feedback ──

export type SaveState = { state: 'idle' | 'busy' | 'done' | 'error'; message?: string; warn?: boolean };

/** Runs a save and keeps what the owner should see: working, saved (briefly), or the server's message. */
export function useSaving() {
  const [s, setS] = useState<SaveState>({ state: 'idle' });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const run = useCallback(async (fn: () => Promise<string[] | void>, done = 'Saved') => {
    clearTimeout(timer.current);
    setS({ state: 'busy' });
    const before = useSettings.getState().data?.problems ?? [];
    try {
      const fresh = ((await fn()) ?? []).filter((p) => !before.includes(p));
      setS({ state: 'done', message: fresh.length ? `${done}, but: ${fresh.join(' ')}` : done, warn: fresh.length > 0 });
      timer.current = setTimeout(() => setS({ state: 'idle' }), fresh.length ? 12000 : 3000);
      return true;
    } catch (e) {
      setS({ state: 'error', message: (e as Error).message });
      return false;
    }
  }, []);
  return { ...s, run, clear: () => setS({ state: 'idle' }) };
}

// ── one object section as a draft ──

export interface FieldState<T = unknown> {
  value: T;
  /** set in the file (or in the unsaved draft) */
  set: boolean;
  /** what detection yields; undefined when the server does not say */
  detected: T | undefined;
  change(v: T): void;
  reset(): void;
}

/**
 * Edit one object section (server, providers, core, knowledge, notifications) as the owner's file section.
 * A field shows the owner's value when set, the detected value otherwise.
 */
export function useSectionDraft(section: keyof Cfg, keep: string[] = []) {
  const data = useSettings((s) => s.data);
  const raw = data?.file[section];
  const fileSec = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Obj;
  const strip = (o: Obj) => Object.fromEntries(Object.entries(o).filter(([k]) => !keep.includes(k)));
  const base = stable(strip(fileSec));
  const [draft, setDraft] = useState<Obj>(fileSec);
  const prev = useRef(base);
  useEffect(() => {
    const before = prev.current;
    if (base === before) return;
    prev.current = base;
    const next = JSON.parse(stable(fileSec)) as Obj;
    setDraft((d) => (stable(strip(d)) === before ? next : d));
  }, [base]);
  const saving = useSaving();
  const dirty = stable(strip(draft)) !== base;
  /** the draft, with the `keep` keys as the file has them now (they are edited elsewhere) */
  const merged = () => {
    const latest = (useSettings.getState().data?.file[section] ?? {}) as Obj;
    const out = strip(draft);
    for (const k of keep) if (latest[k] !== undefined) out[k] = latest[k];
    return out;
  };

  const field = <T,>(path: string[]): FieldState<T> => {
    const own = getIn(draft, path);
    const inFile = getIn(fileSec, path) !== undefined;
    const detected = (data?.detected
      ? getIn(data.detected[section], path)
      : inFile ? undefined : getIn(data?.value[section], path)) as T | undefined;
    return {
      value: (own !== undefined ? own : detected) as T,
      set: own !== undefined,
      detected,
      change: (v) => setDraft((d) => setIn(d, path, v)),
      reset: () => setDraft((d) => unsetIn(d, path)),
    };
  };

  return {
    field,
    dirty,
    saving,
    save: () => saving.run(() => saveSection(section, merged())),
    /** save without own feedback, for a page that saves several sections at once */
    commit: () => saveSection(section, merged()),
    discard: () => { setDraft(JSON.parse(base) as Obj); saving.clear(); },
  };
}

// ── actions ──

export const useHas = (name: string) => useAtlas((s) => s.actions.some((a) => a.name === name));

/** Parameter names an action declares, so a page can send what the server expects. */
export function useParams(name: string) {
  const props = useAtlas((s) => s.actions.find((a) => a.name === name)?.params.properties);
  return props ? Object.keys(props) : NONE;
}

export interface Run<T> {
  available: boolean;
  busy: boolean;
  result: T | undefined;
  error: string | undefined;
  run(params?: Record<string, unknown>): Promise<T | undefined>;
}

/** One action with its state, for Test / Detect / Install buttons. */
export function useAction<T = unknown>(name: string, auto?: Record<string, unknown> | true): Run<T> {
  const available = useHas(name);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<T>();
  const [error, setError] = useState<string>();
  const run = useCallback(async (params: Record<string, unknown> = {}) => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await act<T>(name, params);
      setResult(r);
      return r;
    } catch (e) {
      setError((e as Error).message);
      setResult(undefined);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [name]);
  const autoKey = auto ? JSON.stringify(auto) : '';
  useEffect(() => {
    if (available && autoKey) void run(auto === true ? {} : (auto as Record<string, unknown>));
  }, [available, autoKey, run]);
  return { available, busy, result, error, run };
}

// ── names ──

/** An id from a name: "Devserver Development" → "devserver-development", unique among `taken`. */
export function slugFor(name: string, taken: string[]): string {
  const base = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** Last folder name of a path, for a suggested name. */
export function baseName(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function errText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
