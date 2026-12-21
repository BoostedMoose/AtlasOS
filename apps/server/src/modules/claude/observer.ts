// Sessions started elsewhere (VS Code, terminal): found in Claude Code's transcripts and refined by its HTTP hooks.
// They are shown view-only through agents.observe(); their items are loaded when someone watches them and then
// followed as the transcript grows. Sessions AtlasOS runs itself are skipped.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { Item, Json, Session, SessionState } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import { headLines, JsonlTail, parseLine, titleOf } from './transcript.ts';
import type { Meta, Step } from './transcript.ts';
import { toolFiles } from './tools.ts';

/** only sessions written within this time are picked up at start and while scanning */
const LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;
/** a transcript written this recently counts as a working session (without hooks) */
const ACTIVE_MS = 90 * 1000;
/** hooks said "working" but nothing happened for this long: it is probably gone */
const HOOK_STALE_MS = 10 * 60 * 1000;
const SCAN_MS = 2000;
const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 256 * 1024;
/** how much of a transcript is loaded as items when someone starts watching */
const ITEM_WINDOW = 2 * 1024 * 1024;
const MAX_TRACKED = 300;

interface Tracked {
  uuid: string;
  file: string;
  meta: Meta;
  tail: JsonlTail;
  mtime: number;
  /** items of this session are kept up to date (someone watched it) */
  follow: boolean;
  turn: number;
  tools: Map<string, Item>;
  hook?: { state: SessionState; step?: string; at: number };
  step?: string;
  sent?: string;
}

export const observedId = (uuid: string) => `cc-${uuid}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface HookInput {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  transcript_path?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  notification_type?: string;
  message?: string;
  reason?: string;
  source?: string;
  prompt?: string;
}

export class Observer {
  private ctx: ModuleContext;
  private root: string;
  private own: Set<string>;
  private tracked = new Map<string, Tracked>();
  private projects = new Map<string, { id?: string; at: number }>();
  private timer?: NodeJS.Timeout;
  private scanning = false;

  constructor(ctx: ModuleContext, root: string, own: Set<string>) {
    this.ctx = ctx;
    this.root = root;
    this.own = own;
  }

  start() {
    this.scan(true);
    this.timer = setInterval(() => this.scan(false), SCAN_MS);
    this.ctx.store.onWatch((session) => this.watch(session));
  }

  stop() {
    clearInterval(this.timer);
  }

  /** a session AtlasOS runs (now or earlier) */
  private isOwn(uuid: string): boolean {
    if (this.own.has(uuid)) return true;
    for (const s of this.ctx.store.sessions.values()) if (s.controllable && s.nativeId === uuid) { this.own.add(uuid); return true; }
    return false;
  }

  private files(): { uuid: string; file: string; mtime: number; size: number }[] {
    if (!existsSync(this.root)) return [];
    const out: { uuid: string; file: string; mtime: number; size: number }[] = [];
    let dirs: string[];
    try { dirs = readdirSync(this.root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(this.root, d.name)); } catch { return []; }
    const since = Date.now() - LOOKBACK_MS;
    for (const dir of dirs) {
      let names: string[];
      try { names = readdirSync(dir).filter((n) => n.endsWith('.jsonl')); } catch { continue; }
      for (const n of names) {
        const uuid = n.slice(0, -6);
        if (!UUID.test(uuid)) continue;
        const file = join(dir, n);
        try {
          const st = statSync(file);
          if (st.mtimeMs >= since) out.push({ uuid, file, mtime: st.mtimeMs, size: st.size });
        } catch { /* vanished */ }
      }
    }
    return out.sort((a, b) => b.mtime - a.mtime).slice(0, MAX_TRACKED);
  }

  scan(initial: boolean) {
    if (this.scanning) return;
    this.scanning = true;
    try {
      for (const f of this.files()) {
        if (this.isOwn(f.uuid)) { this.tracked.delete(f.uuid); continue; }
        let t = this.tracked.get(f.uuid);
        if (!t || !samePath(t.file, f.file)) {
          const hook = t?.hook;
          t = this.track(f.uuid, f.file, initial || f.size > HEAD_BYTES);
          t.hook = hook;
          this.tracked.set(f.uuid, t);
          this.publish(t);
          continue;
        }
        if (f.mtime !== t.mtime) {
          t.mtime = f.mtime;
          this.consume(t, t.tail.read(), true);
        }
        this.publish(t);
      }
    } catch (e) {
      this.ctx.log.warn('transcript scan failed:', (e as Error).message);
    } finally {
      this.scanning = false;
    }
  }

  /** Learn what a session is about from its start and its last part; follow it from the end. */
  private track(uuid: string, file: string, fromEnd: boolean): Tracked {
    const meta: Meta = { sessionId: uuid };
    let mtime = Date.now();
    try { mtime = statSync(file).mtimeMs; } catch { /* keep now */ }
    const t: Tracked = { uuid, file, meta, tail: new JsonlTail(file, 0), mtime, follow: false, turn: 0, tools: new Map() };
    if (fromEnd) {
      for (const l of headLines(file, HEAD_BYTES)) parseLine(l, meta);
      const firstPrompt = meta.firstPrompt;
      const startedAt = meta.startedAt;
      t.tail = JsonlTail.fromEnd(file, TAIL_BYTES);
      this.consume(t, t.tail.read(), false);
      meta.firstPrompt = firstPrompt ?? meta.firstPrompt;
      meta.startedAt = startedAt ?? meta.startedAt;
    } else {
      this.consume(t, t.tail.read(), true);
    }
    return t;
  }

  /** Lines appended to a transcript: update meta, and items when the session is followed. */
  private consume(t: Tracked, lines: string[], live: boolean) {
    for (const line of lines) {
      const steps = parseLine(line, t.meta);
      for (const s of steps) {
        if (s.kind === 'tool') t.step = stepText(s.name, s.input, t.meta.cwd);
        if (s.kind === 'user') t.step = 'thinking';
        if (live && t.follow) this.toItem(t, s);
        if (live && s.kind === 'tool' && !t.hook) this.emitTool(t, s.name, s.input);
      }
    }
  }

  private toItem(t: Tracked, s: Step) {
    const session = observedId(t.uuid);
    const base = { session, ts: s.ts };
    switch (s.kind) {
      case 'user':
        t.turn += 1;
        this.save({ ...base, id: `${session}-${s.id}`, turn: t.turn, type: 'user', text: s.text });
        return;
      case 'assistant': case 'thinking':
        this.save({ ...base, id: `${session}-${s.id}`, turn: t.turn, type: s.kind, text: s.text });
        return;
      case 'system':
        this.save({ ...base, id: `${session}-${s.id}`, turn: t.turn, type: 'system', text: s.text });
        return;
      case 'tool': {
        const files = toolFiles(s.name, s.input, t.meta.cwd ?? '');
        const item: Item = { ...base, id: `${session}-${s.id}`, turn: t.turn, type: 'tool', tool: { name: s.name, input: s.input as Json, status: 'running', ...(files.length ? { files } : {}) } };
        t.tools.set(s.id, item);
        if (t.tools.size > 200) t.tools.delete(t.tools.keys().next().value!);
        this.save(item);
        return;
      }
      case 'result': {
        const item = t.tools.get(s.toolUseId);
        if (!item?.tool) return;
        item.tool.status = s.isError ? (/permission|denied|doesn't want to proceed|rejected/i.test(s.output) ? 'denied' : 'error') : 'ok';
        item.tool.output = s.output;
        t.tools.delete(s.toolUseId);
        this.save(item);
      }
    }
  }

  private save(item: Item) {
    this.ctx.use('agents')?.observeItem(item);
  }

  /** Someone opened a session: load its recent items and keep following it. */
  watch(session: string) {
    if (!session.startsWith('cc-')) return;
    const uuid = session.slice(3);
    let t = this.tracked.get(uuid);
    if (!t) {
      // an older session from the list: find its transcript
      const file = this.findFile(uuid);
      if (!file || this.isOwn(uuid)) return;
      t = this.track(uuid, file, true);
      this.tracked.set(uuid, t);
    }
    if (t.follow) return;
    t.follow = true;
    t.turn = 0;
    t.tools.clear();
    const reader = JsonlTail.fromEnd(t.file, ITEM_WINDOW);
    for (let batch = reader.read(); batch.length; batch = reader.read()) {
      for (const line of batch) for (const s of parseLine(line, t.meta)) this.toItem(t, s);
    }
    // the window may reach past where the follower stood; continue from wherever is further
    if (reader.offset > t.tail.offset) t.tail = new JsonlTail(t.file, reader.offset);
  }

  private findFile(uuid: string): string | undefined {
    if (!UUID.test(uuid) || !existsSync(this.root)) return undefined;
    try {
      for (const d of readdirSync(this.root, { withFileTypes: true })) {
        const f = join(this.root, d.name, `${uuid}.jsonl`);
        if (d.isDirectory() && existsSync(f)) return f;
      }
    } catch { /* unreadable folder */ }
    return undefined;
  }

  private projectOf(cwd: string): string | undefined {
    if (!cwd) return undefined;
    const hit = this.projects.get(cwd);
    if (hit && Date.now() - hit.at < 60_000) return hit.id;
    const id = this.ctx.use('projects')?.forPath(cwd)?.id;
    this.projects.set(cwd, { id, at: Date.now() });
    return id;
  }

  private emitTool(t: Tracked, name: string, input: Record<string, unknown>) {
    const s = this.ctx.store.sessions.get(observedId(t.uuid));
    const files = toolFiles(name, input, t.meta.cwd ?? '');
    this.ctx.store.emit('agent.tool', {
      thing: `agent:${observedId(t.uuid)}`, to: s?.project, text: stepText(name, input, t.meta.cwd),
      data: { session: observedId(t.uuid), tool: name, files },
    });
  }

  private stateOf(t: Tracked): SessionState {
    const now = Date.now();
    if (t.hook) {
      if (t.hook.state === 'finished') return 'finished';
      const last = Math.max(t.hook.at, t.mtime);
      if (t.hook.state === 'running' && now - last > HOOK_STALE_MS) return 'idle';
      // a transcript write after "idle" means it went on without a hook we saw
      if (t.hook.state === 'idle' && t.mtime > t.hook.at + 5000 && now - t.mtime < ACTIVE_MS) return 'running';
      return t.hook.state;
    }
    return now - t.mtime < ACTIVE_MS ? 'running' : 'idle';
  }

  /** Hand the session to the agent runtime when something visible changed. */
  private publish(t: Tracked) {
    const agents = this.ctx.use('agents');
    if (!agents) return;
    const cwd = t.meta.cwd ?? '';
    const project = this.projectOf(cwd);
    const state = this.stateOf(t);
    const session: Omit<Session, 'controllable' | 'updatedAt'> = {
      id: observedId(t.uuid), provider: 'claude', nativeId: t.uuid, cwd,
      title: titleOf(t.meta, cwd ? basename(cwd) : 'Claude session'),
      state, startedAt: t.meta.startedAt ?? t.mtime,
      ...(project ? { project } : {}),
      ...(t.meta.model ? { model: t.meta.model } : {}),
      ...((t.hook?.step ?? t.step) ? { step: state === 'running' || state === 'waiting' ? (t.hook?.step ?? t.step) : state } : {}),
    };
    const key = JSON.stringify(session);
    if (key === t.sent) return;
    t.sent = key;
    agents.observe(session);
  }

  /** A Claude Code hook posted to /api/claude/hook. */
  hook(input: HookInput) {
    const uuid = input.session_id;
    if (!uuid || !UUID.test(uuid) || this.isOwn(uuid)) return;
    let t = this.tracked.get(uuid);
    if (!t) {
      const file = input.transcript_path && existsSync(input.transcript_path) ? input.transcript_path : undefined;
      t = file
        ? this.track(uuid, file, true)
        : { uuid, file: input.transcript_path ?? '', meta: { sessionId: uuid }, tail: new JsonlTail(input.transcript_path ?? '', 0), mtime: Date.now(), follow: false, turn: 0, tools: new Map() };
      this.tracked.set(uuid, t);
    }
    if (input.cwd) t.meta.cwd = input.cwd;
    t.meta.startedAt ??= Date.now();
    const at = Date.now();
    switch (input.hook_event_name) {
      case 'SessionStart': t.hook = { state: 'idle', step: 'started', at }; break;
      case 'UserPromptSubmit':
        t.hook = { state: 'running', step: 'thinking', at };
        if (input.prompt && !t.meta.firstPrompt) t.meta.firstPrompt = input.prompt;
        break;
      case 'PreToolUse': {
        const step = stepText(input.tool_name ?? 'tool', input.tool_input ?? {}, t.meta.cwd);
        t.hook = { state: 'running', step, at };
        this.emitTool(t, input.tool_name ?? 'tool', input.tool_input ?? {});
        break;
      }
      case 'Notification':
        if (/permission_prompt$/.test(input.notification_type ?? '')) t.hook = { state: 'waiting', step: `waits for approval${input.message ? ': ' + input.message.slice(0, 60) : ''}`, at };
        else if (input.notification_type === 'idle_prompt') t.hook = { state: 'idle', step: 'waits for input', at };
        break;
      case 'Stop': t.hook = { state: 'idle', step: 'waits for input', at }; break;
      case 'SessionEnd': t.hook = { state: 'finished', step: 'ended', at }; break;
      default: return;
    }
    this.publish(t);
  }

  /** for tests and diagnostics */
  list() {
    return [...this.tracked.values()].map((t) => ({ uuid: t.uuid, title: titleOf(t.meta, ''), cwd: t.meta.cwd, state: this.stateOf(t), follow: t.follow }));
  }
}

function samePath(a: string, b: string): boolean {
  if (!a || !b) return a === b;
  const x = resolve(a), y = resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

function stepText(name: string, input: Record<string, unknown>, cwd?: string): string {
  const files = toolFiles(name, input, cwd ?? '');
  if (files[0]) return `${name} ${basename(files[0])}`;
  if (typeof input.command === 'string') return `${name}: ${input.command.split('\n')[0].slice(0, 50)}`;
  return name;
}
