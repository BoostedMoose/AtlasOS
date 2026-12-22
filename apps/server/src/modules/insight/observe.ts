// Observed relations: what sessions, edits and memory entries show about how projects hang together.
// Raw observations are rows in SQLite (one per session, edit minute or memory entry), so they survive a restart;
// relations are computed from the rows inside a time window, so a pair that is not seen again fades out.
import { isAbsolute, resolve } from 'node:path';
import type { Json } from '@atlas/protocol';

export const MINUTE = 60_000;
export const DAY = 86_400_000;

/** Evidence older than this no longer counts: a relation nobody has acted on for a month fades out. */
export const WINDOW_MS = 30 * DAY;
/** Raw rows are kept a while longer than the window (for the status view), then deleted. */
export const RETAIN_MS = 60 * DAY;
/** A session touching more projects than this is a survey (listing, searching everything), not a link between two of them. */
export const MAX_PROJECTS_PER_SESSION = 5;
/** Two sessions that touched both projects make a relation; one chance look is not enough. */
export const MIN_SESSIONS = 2;
/** ...unless the one session edited files in both: that is deliberate work across the border. */
export const MIN_SESSIONS_EDITED = 1;
/** A dispatch, a todo or a briefing written into the other project is explicit: once is enough. */
export const MIN_STRONG = 1;
/** Only naming the other project (in a task or a command) can be a passing remark: it needs two sessions. */
export const MIN_WEAK = 2;
/** Edits in two projects this close together count as one occasion of changing together. */
export const COCHANGE_GAP_MS = 10 * MINUTE;
/** Occasions closer than this belong to the same working stretch and count once. */
export const BURST_GAP_MS = 60 * MINUTE;
/** Three occasions on at least two days are a pattern; once or twice is coincidence. */
export const MIN_COCHANGE = 3;
export const MIN_COCHANGE_DAYS = 2;
/** The occasions must be at least this share of the busier project's working stretches, so an always-busy project does not pair with everything. */
export const MIN_COCHANGE_SHARE = 0.25;
/** A memory entry is owner-confirmed knowledge: one entry about both projects is enough. */
export const MIN_MEMORY = 1;

export type ObservedKind = 'session' | 'handoff' | 'uses' | 'memory' | 'cochange';

/** Relations whose direction carries no meaning are stored with the smaller id first. */
export const SYMMETRIC = new Set<string>(['session', 'memory', 'cochange']);

export const LABEL: Record<ObservedKind, string> = {
  session: 'worked on in the same sessions',
  handoff: 'hands work to',
  uses: 'uses',
  memory: 'shares memory with',
  cochange: 'changes with',
};

export function orderPair(kind: string, a: string, b: string): [string, string] {
  return SYMMETRIC.has(kind) && b < a ? [b, a] : [a, b];
}

// ── signals from one tool call ──

export interface ToolCall {
  name: string;
  input?: Json;
  files?: string[];
}

export interface AppTarget {
  /** thing id, app:… or model:… */
  id: string;
  /** lower-case strings whose appearance in a call means the app is addressed (host:port) */
  needles: string[];
  /** project the app belongs to; a session there using it says nothing new */
  project?: string;
}

export interface Resolver {
  /** project thing id of an absolute path */
  project(path: string): string | undefined;
  /** project thing id of a name the owner or an agent used (AtlasOS tool parameters) */
  named(ref: string): string | undefined;
  /** projects whose distinctive names appear in a text */
  mentioned(text: string): string[];
  apps: AppTarget[];
}

export interface Signals {
  touches: { project: string; edit: boolean }[];
  handoffs: { to: string; strong: boolean; how: string }[];
  uses: { app: string; strong: boolean; how: string }[];
}

const EDIT_TOOL = /^(edit|write|multiedit|notebookedit|apply_patch|str_replace\w*|create_file|write_file|edit_file|patch)$/i;
const SHELL_TOOL = /^(bash|powershell|shell|exec|exec_command|local_shell|run_command|run_terminal_cmd|unified_exec)$/i;
const AGENT_LAUNCH = /(?:^|[\s;&|("'`])(?:codex|claude)(?:\.exe|\.cmd)?(?=\s|$)/i;
const ATLAS_WORK = /^(agent[._]dispatch|todo[._]add|briefing[._]set|sheet[._]put)$/i;
const ATLAS_APP = /^(app[._]start|app[._]open)$/i;
const WORK_FILE = /[\\/]\.atlas[\\/](briefing|tasks|sheets)[\\/]|[\\/](todo|todos)\.md$/i;

const isObj = (v: unknown): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** The command line of a shell call, whatever the provider calls the field. */
export function commandOf(input: Json | undefined): string | undefined {
  if (!isObj(input)) return undefined;
  for (const k of ['command', 'cmd', 'commandLine', 'script']) {
    const v = input[k];
    if (typeof v === 'string') return v;
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return (v as string[]).join(' ');
  }
  return undefined;
}

/** Absolute paths, and paths relative to the working folder that leave it (../x), named in a command line. */
export function pathsInCommand(command: string, cwd?: string): string[] {
  const out = new Set<string>();
  const strip = (p: string) => p.replace(/[)"'`,;]+$/, '');
  for (const m of command.matchAll(/(?<![\w/\\])([A-Za-z]:[\\/][^\s"'`<>|;&*?]+)/g)) out.add(strip(m[1]));
  for (const m of command.matchAll(/(?<=^|[\s"'=(`])(\/(?:home|mnt|Users|srv|opt|data|media)\/[^\s"'`<>|;&*?]+)/g)) out.add(strip(m[1]));
  if (cwd) for (const m of command.matchAll(/(?<=^|[\s"'=(`])(\.\.(?:[\\/][^\s"'`<>|;&*?]+)+)/g)) out.add(resolve(cwd, strip(m[1])));
  return [...out].filter((p) => isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p));
}

/** What one tool call says about the projects and apps its session works with. */
export function signalsOf(call: ToolCall, home: string | undefined, cwd: string | undefined, r: Resolver): Signals {
  const out: Signals = { touches: [], handoffs: [], uses: [] };
  const bare = call.name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '');
  const edit = EDIT_TOOL.test(bare);
  const touch = (project: string | undefined, isEdit: boolean) => {
    if (!project) return;
    const t = out.touches.find((x) => x.project === project);
    if (t) t.edit ||= isEdit;
    else out.touches.push({ project, edit: isEdit });
  };
  const handoff = (to: string | undefined, strong: boolean, how: string) => {
    if (!to || to === home || out.handoffs.some((h) => h.to === to && (h.strong || !strong))) return;
    out.handoffs = out.handoffs.filter((h) => h.to !== to);
    out.handoffs.push({ to, strong, how });
  };
  const use = (app: string, strong: boolean, how: string) => {
    if (out.uses.some((u) => u.app === app && (u.strong || !strong))) return;
    out.uses = out.uses.filter((u) => u.app !== app);
    out.uses.push({ app, strong, how });
  };

  for (const f of call.files ?? []) {
    const p = r.project(f);
    touch(p, edit);
    if (edit && p && p !== home && WORK_FILE.test(f)) handoff(p, true, 'wrote into its briefing or tasks');
  }

  const command = SHELL_TOOL.test(bare) || !call.files?.length ? commandOf(call.input) : undefined;
  if (command) {
    const launches = AGENT_LAUNCH.test(command);
    for (const path of pathsInCommand(command, cwd)) {
      const p = r.project(path);
      if (!p) continue;
      touch(p, false);
      if (launches && p !== home) handoff(p, true, 'started an agent there');
    }
  }

  if (ATLAS_WORK.test(bare) && isObj(call.input)) {
    const target = str(call.input.project);
    const p = target ? r.named(target) : undefined;
    if (p && p !== home) handoff(p, true, /dispatch/i.test(bare) ? 'dispatched an agent there' : 'gave it work through AtlasOS');
  }
  if (ATLAS_APP.test(bare) && isObj(call.input)) {
    const ref = (str(call.input.app) ?? '').toLowerCase();
    const app = r.apps.find((a) => a.id.toLowerCase() === ref || a.id.toLowerCase() === `app:${ref}`);
    if (app && app.project !== home) use(app.id, true, /open/i.test(bare) ? 'opened it' : 'started it');
  }
  if (r.apps.length && call.input !== undefined) {
    const text = (typeof call.input === 'string' ? call.input : JSON.stringify(call.input)).slice(0, 8000).toLowerCase();
    for (const a of r.apps) {
      if (a.project && a.project === home) continue;
      if (a.needles.some((n) => text.includes(n))) use(a.id, false, 'called its address');
    }
  }
  return out;
}

/** Address strings by which a call reaches an app: host:port in the spellings agents use. */
export function needlesFor(url: string): string[] {
  try {
    const u = new URL(url);
    if (!u.port) return [];
    const host = u.hostname.toLowerCase();
    const local = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1'];
    return local.includes(host) ? local.filter((h) => h !== '::1').map((h) => `${h}:${u.port}`) : [`${host}:${u.port}`];
  } catch {
    return [];
  }
}

// ── names ──

const STOP = new Set(['about', 'atlas', 'build', 'claude', 'codex', 'config', 'core', 'data', 'docs', 'files', 'local', 'model', 'notes', 'other', 'project', 'projects', 'scripts', 'server', 'shared', 'source', 'start', 'state', 'stuff', 'tests', 'tools', 'utils', 'website']);

/** Project names distinctive enough that their appearance in a text means the project. */
export function nameMatcher(projects: { id: string; names: string[] }[]): (text: string) => string[] {
  const entries: { id: string; re: RegExp }[] = [];
  for (const p of projects) {
    const names = [...new Set(p.names.map((n) => n.trim()).filter((n) => n.length >= 5 && /[a-z]/i.test(n) && !STOP.has(n.toLowerCase())))];
    if (!names.length) continue;
    const alt = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    entries.push({ id: p.id, re: new RegExp(`(?<![A-Za-z0-9_-])(?:${alt})(?![A-Za-z0-9_-])`, 'i') });
  }
  return (text: string) => (text ? entries.filter((e) => e.re.test(text)).map((e) => e.id) : []);
}

// ── aggregation ──

export interface TouchRow { session: string; project: string; last: number; edited: number }
export interface LinkRow { kind: string; a: string; b: string; key: string; ts: number; strong: number; note: string | null }
export interface EditRow { project: string; minute: number }

export interface PairStat {
  kind: ObservedKind;
  from: string;
  to: string;
  /** sessions, entries or occasions within the window */
  count: number;
  first: number;
  last: number;
  /** explicit ones (edited both, dispatched, started) */
  strong: number;
  /** distinct days (cochange) */
  days?: number;
  /** share of the busier project's working stretches (cochange) */
  share?: number;
  /** session ids or memory notes behind it, newest first */
  keys: string[];
  notes: string[];
}

/** Sessions that touched two projects, per pair. Survey sessions (too many projects) are left out. */
export function sessionPairs(rows: TouchRow[], now: number): PairStat[] {
  const bySession = new Map<string, TouchRow[]>();
  for (const r of rows) {
    if (r.last < now - WINDOW_MS) continue;
    const list = bySession.get(r.session) ?? [];
    list.push(r);
    bySession.set(r.session, list);
  }
  const pairs = new Map<string, PairStat & { order: { key: string; ts: number }[] }>();
  for (const [session, list] of bySession) {
    if (list.length < 2 || list.length > MAX_PROJECTS_PER_SESSION) continue;
    const sorted = [...list].sort((x, y) => x.project.localeCompare(y.project));
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i], b = sorted[j];
        const key = `${a.project}|${b.project}`;
        const ts = Math.max(a.last, b.last);
        const p = pairs.get(key) ?? { kind: 'session' as const, from: a.project, to: b.project, count: 0, first: ts, last: ts, strong: 0, keys: [], notes: [], order: [] };
        p.count++;
        p.first = Math.min(p.first, ts);
        p.last = Math.max(p.last, ts);
        if (a.edited && b.edited) p.strong++;
        p.order.push({ key: session, ts });
        pairs.set(key, p);
      }
    }
  }
  return [...pairs.values()].map(({ order, ...p }) => ({ ...p, keys: order.sort((x, y) => y.ts - x.ts).map((o) => o.key) }));
}

/** Handoffs, app uses and memory entries: one row per session (or entry) and pair. */
export function linkPairs(rows: LinkRow[], now: number): PairStat[] {
  const pairs = new Map<string, PairStat & { order: { key: string; ts: number; note: string | null }[] }>();
  for (const r of rows) {
    if (r.kind !== 'memory' && r.ts < now - WINDOW_MS) continue;
    const [from, to] = orderPair(r.kind, r.a, r.b);
    if (from === to) continue;
    const id = `${r.kind}|${from}|${to}`;
    const p = pairs.get(id) ?? { kind: r.kind as ObservedKind, from, to, count: 0, first: r.ts, last: r.ts, strong: 0, keys: [], notes: [], order: [] };
    p.count++;
    if (r.strong) p.strong++;
    p.first = Math.min(p.first, r.ts);
    p.last = Math.max(p.last, r.ts);
    p.order.push({ key: r.key, ts: r.ts, note: r.note });
    pairs.set(id, p);
  }
  return [...pairs.values()].map(({ order, ...p }) => {
    order.sort((x, y) => y.ts - x.ts);
    return { ...p, keys: order.map((o) => o.key), notes: [...new Set(order.map((o) => o.note).filter((n): n is string => !!n))] };
  });
}

/** Working stretches of one project: edit minutes split wherever nothing happened for BURST_GAP_MS. */
function stretches(minutes: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const m of minutes) {
    const t = m * MINUTE;
    const last = out[out.length - 1];
    if (last && t - last[1] < BURST_GAP_MS) last[1] = t;
    else out.push([t, t]);
  }
  return out;
}

/** Projects whose files change within minutes of each other, again and again. */
export function cochangePairs(rows: EditRow[], now: number): PairStat[] {
  const byProject = new Map<string, number[]>();
  for (const r of rows) {
    if (r.minute * MINUTE < now - WINDOW_MS) continue;
    const list = byProject.get(r.project) ?? [];
    list.push(r.minute);
    byProject.set(r.project, list);
  }
  const ids = [...byProject.keys()].sort();
  for (const id of ids) byProject.set(id, [...new Set(byProject.get(id)!)].sort((a, b) => a - b));
  const out: PairStat[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = byProject.get(ids[i])!, b = byProject.get(ids[j])!;
      const hits: number[] = [];
      let k = 0;
      for (const m of a) {
        const t = m * MINUTE;
        while (k < b.length && b[k] * MINUTE < t - COCHANGE_GAP_MS) k++;
        if (k < b.length && Math.abs(b[k] * MINUTE - t) <= COCHANGE_GAP_MS) hits.push(Math.max(t, b[k] * MINUTE));
      }
      if (!hits.length) continue;
      hits.sort((x, y) => x - y);
      const occasions = stretches(hits.map((h) => Math.floor(h / MINUTE)));
      const busier = Math.max(stretches(a).length, stretches(b).length);
      const days = new Set(occasions.map(([s]) => new Date(s).toISOString().slice(0, 10))).size;
      out.push({
        kind: 'cochange', from: ids[i], to: ids[j], count: occasions.length, first: occasions[0][0], last: occasions[occasions.length - 1][1],
        strong: 0, days, share: busier ? occasions.length / busier : 0, keys: [], notes: [],
      });
    }
  }
  return out;
}

/** Whether a pair has enough evidence to be shown as a relation. */
export function isActive(p: PairStat): boolean {
  switch (p.kind) {
    case 'session': return p.count >= MIN_SESSIONS || p.strong >= MIN_SESSIONS_EDITED;
    case 'handoff': case 'uses': return p.strong >= MIN_STRONG || p.count >= MIN_WEAK;
    case 'memory': return p.count >= MIN_MEMORY;
    case 'cochange': return p.count >= MIN_COCHANGE && (p.days ?? 0) >= MIN_COCHANGE_DAYS && (p.share ?? 0) >= MIN_COCHANGE_SHARE;
  }
}

/** Calendar days in local time: yesterday evening is "yesterday" even if it was ten hours ago. */
export function ago(ts: number, now: number): string {
  const day = (t: number) => { const d = new Date(t); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };
  const days = Math.round((day(now) - day(ts)) / DAY);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const windowDays = Math.round(WINDOW_MS / DAY);

/** Why the relation exists, in plain words. `name` turns a thing id into a name, `title` a session id into its title. */
export function evidence(p: PairStat, now: number, name: (id: string) => string, title?: (session: string) => string | undefined): string {
  const latest = p.keys[0] && title ? title(p.keys[0]) : undefined;
  const tail = `, last ${ago(p.last, now)}${latest ? ` ("${latest}")` : ''}`;
  switch (p.kind) {
    case 'session':
      if (p.count < MIN_SESSIONS && p.strong) return `1 session edited files in both${tail}`;
      return `${plural(p.count, 'session')} touched both in the last ${windowDays} days${p.strong ? ` (${p.strong} edited both)` : ''}${tail}`;
    case 'handoff': {
      const how = p.notes[0] ? `: ${p.notes.slice(0, 2).join(', ')}` : '';
      return p.strong
        ? `${plural(p.strong, 'session')} in ${name(p.from)} handed work to ${name(p.to)}${how}${tail}`
        : `${plural(p.count, 'session')} in ${name(p.from)} named ${name(p.to)} in their work${tail}`;
    }
    case 'uses': {
      const how = p.notes.length ? ` (${p.notes.slice(0, 2).join(', ')})` : '';
      return `${plural(p.count, 'session')} in ${name(p.from)} used ${name(p.to)}${how}${tail}`;
    }
    case 'memory':
      return p.count === 1 && p.notes[0] ? `memory entry "${p.notes[0]}" concerns both` : `${plural(p.count, 'memory entry', 'memory entries')} concern both`;
    case 'cochange':
      return `changed within ${COCHANGE_GAP_MS / MINUTE} minutes of each other on ${plural(p.count, 'occasion')} (${plural(p.days ?? 0, 'day')}) in the last ${windowDays} days, last ${ago(p.last, now)}`;
  }
}
