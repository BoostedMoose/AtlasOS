// Sessions started elsewhere (VS Code, terminal): found in Claude Code's transcripts and refined by its HTTP hooks.
// They are shown view-only through agents.observe(); their items are loaded when someone watches them and then
// followed as the transcript grows. Sessions AtlasOS runs itself are skipped.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { Item, Json, Session, SessionState } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import { headLines, JsonlTail, parseLine, titleOf } from './transcript.ts';
import type { Meta, Step } from './transcript.ts';
import { closingQuestion } from '../agents/turn.ts';
import { toolFiles } from './tools.ts';
import { showImages } from '../attachments/seen.ts';

/** only sessions written within this time are picked up at start and while scanning */
const LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;
/** a transcript written this recently counts as a working session (without hooks) */
const ACTIVE_MS = 90 * 1000;
/** hooks said "working" but nothing happened for this long: it is probably gone */
const HOOK_STALE_MS = 10 * 60 * 1000;
/** someone at the keyboard answers within this time; only what waits longer is announced */
const ASK_AFTER_MS = 20_000;
/** still "waiting" after this long: the window was closed without a word */
const WAIT_STALE_MS = 12 * 60 * 60 * 1000;
const SCAN_MS = 2000;
const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 256 * 1024;
/** how much of a transcript is loaded as items when someone starts watching */
const ITEM_WINDOW = 2 * 1024 * 1024;
const SUBAGENT_WINDOW = 512 * 1024;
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
  /** tool call id → item id of the loaded steps; subagents hang under these */
  itemIds: Map<string, string>;
  /** transcripts of its subagents, by file name; `tool` is the call that started it */
  subagents: Map<string, { tail?: JsonlTail; meta: Meta; tool?: string }>;
  hook?: { state: SessionState; step?: string; at: number; asks?: Ask };
  /** when a tool result or a message last arrived in the transcript: what was waited for is over */
  movedAt?: number;
  /** the last thing it said */
  said?: string;
  step?: string;
  sent?: string;
}

/** what a session outside AtlasOS waits for; the owner answers it where it runs */
interface Ask { kind: 'permission' | 'question'; text: string }

const askKey = (uuid: string) => `observed:${uuid}`;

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
    // whether they still wait is not known after a restart; the next hook tells
    for (const a of [...this.ctx.store.attention.values()]) if (a.key?.startsWith('observed:')) this.ctx.store.withdrawAttention(a.id);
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
        if (this.isOwn(f.uuid)) {
          if (this.tracked.delete(f.uuid)) this.ctx.store.clear(askKey(f.uuid));
          continue;
        }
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
        if (t.follow) this.readSubagents(t);
        this.publish(t);
        this.ask(t);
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
    const t: Tracked = { uuid, file, meta, tail: new JsonlTail(file, 0), mtime, follow: false, turn: 0, tools: new Map(), itemIds: new Map(), subagents: new Map() };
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
        if (s.kind === 'assistant') t.said = s.text;
        if (s.kind === 'user') t.said = undefined;
        if (live && (s.kind === 'result' || s.kind === 'user')) t.movedAt = Date.now();
        if (live && t.follow) this.toItem(t, s);
        if (live && s.kind === 'tool' && !t.hook) this.emitTool(t, s.name, s.input);
      }
    }
  }

  /** Claude Code writes each subagent to <session>/subagents/agent-<id>.jsonl; the .meta.json beside it names the
   *  tool call that started it. Older versions wrote them into the main transcript without that link: not shown. */
  private readSubagents(t: Tracked) {
    const dir = join(t.file.replace(/\.jsonl$/, ''), 'subagents');
    let names: string[];
    try { names = readdirSync(dir).filter((n) => n.endsWith('.jsonl')); } catch { return; }
    // a subagent may start another one: go on until nothing new can be placed
    for (let placed = true; placed;) {
      placed = false;
      for (const n of names) {
        let sub = t.subagents.get(n);
        if (!sub) t.subagents.set(n, sub = { meta: {} });
        if (sub.tail) continue;
        if (!sub.tool) {
          try {
            const id = (JSON.parse(readFileSync(join(dir, n.replace(/\.jsonl$/, '.meta.json')), 'utf8')) as { toolUseId?: unknown }).toolUseId;
            if (typeof id === 'string') sub.tool = id;
          } catch { /* not written yet, or an older version */ }
        }
        // the step that started it is not loaded (yet)
        if (!sub.tool || !t.itemIds.has(sub.tool)) continue;
        sub.tail = JsonlTail.fromEnd(join(dir, n), SUBAGENT_WINDOW);
        this.readSubagent(t, sub);
        placed = true;
      }
    }
    for (const sub of t.subagents.values()) this.readSubagent(t, sub);
  }

  private readSubagent(t: Tracked, sub: { tail?: JsonlTail; meta: Meta; tool?: string }) {
    if (!sub.tail || !sub.tool) return;
    const parentItem = t.itemIds.get(sub.tool);
    for (const line of sub.tail.read()) for (const s of parseLine(line, sub.meta, true)) this.toItem(t, s, parentItem);
  }

  private toItem(t: Tracked, s: Step, parentItem?: string) {
    const session = observedId(t.uuid);
    const base = { session, ts: s.ts, ...(parentItem ? { parentItem } : {}) };
    switch (s.kind) {
      case 'user':
        if (parentItem) return; // the prompt of a subagent is the input of the tool that started it
        t.turn += 1;
        this.save({ ...base, id: `${session}-${s.id}`, turn: t.turn, type: 'user', text: s.text, ...byOwner(t.meta) });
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
        t.itemIds.set(s.id, item.id);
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
        // read again whenever the session is watched again: the store keeps each picture once
        if (s.images) showImages(item, s.images, this.ctx.use('attachments'), `session:${session}`, (i) => this.save(i))
          ?.catch((e) => this.ctx.log.warn('pictures of a tool result not kept:', (e as Error).message));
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
    t.itemIds.clear();
    t.subagents.clear();
    const reader = JsonlTail.fromEnd(t.file, ITEM_WINDOW);
    for (let batch = reader.read(); batch.length; batch = reader.read()) {
      for (const line of batch) for (const s of parseLine(line, t.meta)) this.toItem(t, s);
    }
    // the window may reach past where the follower stood; continue from wherever is further
    if (reader.offset > t.tail.offset) t.tail = new JsonlTail(t.file, reader.offset);
    this.readSubagents(t);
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
      if (t.hook.state === 'waiting') {
        if ((t.movedAt ?? 0) > t.hook.at) return 'running';
        return now - t.hook.at > WAIT_STALE_MS ? 'idle' : 'waiting';
      }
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
      ...(byOwner(t.meta).from ? { startedBy: 'owner' as const } : {}),
      ...(project ? { project } : {}),
      ...(t.meta.model ? { model: t.meta.model } : {}),
      ...((t.hook?.step ?? t.step) ? { step: state === 'running' || state === 'waiting' ? (t.hook?.step ?? t.step) : state } : {}),
    };
    const key = JSON.stringify(session);
    if (key === t.sent) return;
    t.sent = key;
    agents.observe({ ...session, updatedAt: Math.max(t.mtime, t.hook?.at ?? 0) });
  }

  /** A session that waits in VS Code or a terminal is put on the owner's list, without buttons: the answer is given
   *  there. The item goes as soon as the session moves on. */
  private ask(t: Tracked) {
    const { store } = this.ctx;
    const h = t.hook;
    // a program that runs Claude answers for itself
    const waits = !!h?.asks && !t.meta.entrypoint?.startsWith('sdk') && (h.asks.kind === 'question' && h.state === 'idle' ? !((t.movedAt ?? 0) > h.at) && Date.now() - h.at < WAIT_STALE_MS : this.stateOf(t) === 'waiting');
    if (!waits) { store.clear(askKey(t.uuid)); return; }
    if (Date.now() - h!.at < ASK_AFTER_MS) return;
    const session = store.sessions.get(observedId(t.uuid));
    const { kind, text } = h!.asks!;
    store.ask({
      kind, key: askKey(t.uuid), level: 1, session: observedId(t.uuid), thing: session?.project,
      title: `${session?.title ?? 'Claude session'}: ${kind === 'permission' ? 'waits for your approval' : 'asks you something'}`,
      detail: `${text}\n\nAnswer it in ${whereRuns(t.meta)}${t.meta.cwd ? ` (${t.meta.cwd})` : ''}; it was not started by AtlasOS.`,
      options: [],
    });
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
        : { uuid, file: input.transcript_path ?? '', meta: { sessionId: uuid }, tail: new JsonlTail(input.transcript_path ?? '', 0), mtime: Date.now(), follow: false, turn: 0, tools: new Map(), itemIds: new Map(), subagents: new Map() };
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
        const question = questionOf(input.tool_name, input.tool_input);
        t.hook = question ? { state: 'waiting', step: 'waits for an answer', at, asks: { kind: 'question', text: question } } : { state: 'running', step, at };
        this.emitTool(t, input.tool_name ?? 'tool', input.tool_input ?? {});
        break;
      }
      case 'Notification':
        if (/permission_prompt$/.test(input.notification_type ?? '')) {
          // a question it asks with a tool is reported as a permission prompt as well
          if (t.hook?.state === 'waiting' && t.hook.asks?.kind === 'question') break;
          const doing = t.hook?.state === 'running' && t.hook.step !== 'thinking' ? t.hook.step : undefined;
          t.hook = { state: 'waiting', step: `waits for approval${input.message ? ': ' + input.message.slice(0, 60) : ''}`, at, asks: { kind: 'permission', text: [doing, input.message].filter(Boolean).join('\n') || 'It wants to use a tool.' } };
        } else if (input.notification_type === 'elicitation_dialog') {
          t.hook = { state: 'waiting', step: 'waits for an answer', at, asks: { kind: 'question', text: input.message ?? 'It waits for your input.' } };
        } else if (input.notification_type === 'idle_prompt') {
          this.consume(t, t.tail.read(), true);
          const question = closingQuestion(t.said);
          t.hook = { state: 'idle', step: 'waits for input', at: Date.now(), ...(question ? { asks: { kind: 'question', text: question } } : {}) };
        }
        break;
      case 'Stop': t.hook = { state: 'idle', step: 'waits for input', at }; break;
      case 'SessionEnd': t.hook = { state: 'finished', step: 'ended', at }; break;
      default: return;
    }
    this.publish(t);
    this.ask(t);
  }

  /** for tests and diagnostics */
  list() {
    return [...this.tracked.values()].map((t) => ({ uuid: t.uuid, title: titleOf(t.meta, ''), cwd: t.meta.cwd, state: this.stateOf(t), follow: t.follow }));
  }
}

/** Prompts typed in VS Code or a terminal are the owner's; a session run by a program (Agent SDK) has an unknown author. */
const byOwner = (meta: Meta): { from?: 'owner' } => (meta.entrypoint && !meta.entrypoint.startsWith('sdk') ? { from: 'owner' } : {});

/** What a call asks the owner directly: a question with choices, or a plan to agree to. */
function questionOf(tool: string | undefined, input: Record<string, unknown> | undefined): string | undefined {
  if (tool === 'ExitPlanMode') return 'It has a plan ready and waits for you to agree to it.';
  if (tool !== 'AskUserQuestion') return undefined;
  const list = Array.isArray(input?.questions) ? (input.questions as { question?: unknown }[]).map((q) => q?.question).filter((q): q is string => typeof q === 'string') : [];
  return list.join('\n') || 'It asks you to choose.';
}

const whereRuns = (meta: Meta) => (/vscode/.test(meta.entrypoint ?? '') ? 'VS Code' : /desktop/.test(meta.entrypoint ?? '') ? 'the Claude app' : /jetbrains/i.test(meta.entrypoint ?? '') ? 'the IDE' : 'its terminal');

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
