// Sessions started elsewhere (VS Code, terminal): found in Claude Code's transcripts and refined by its HTTP hooks.
// They are shown view-only through agents.observe(); their items are loaded when someone watches them and then
// followed as the transcript grows. Sessions AtlasOS runs itself are skipped.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { Item, Json, Session, SessionState } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import { headLines, JsonlTail, parseLine, titleOf } from './transcript.ts';
import type { Meta, Step } from './transcript.ts';
import { actOf } from '../agents/act.ts';
import { activityOf, atWork, launched, SPAWN } from '../agents/activity.ts';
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
/** a session that did nothing for this long has no subagents at work either */
const SUB_LOOK_MS = 60 * 60 * 1000;
/** a subagent that wrote nothing for this long is taken as ended */
const SUB_STALE_MS = 10 * 60 * 1000;
/** how much of a subagent at work is read when AtlasOS starts, to know what it is doing */
const SUB_TAIL = 64 * 1024;
/** how far back the ends of subagents are looked for when AtlasOS starts */
const ENDS_WINDOW = 12 * 1024 * 1024;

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
  /** its subagents as the map shows them, by agent id */
  subs: Map<string, Sub>;
  /** when a subagent last wrote */
  subAt: number;
  /** calls and subagents that are over, by tool call and by agent id */
  ended: Map<string, { ts: number; ok: boolean }>;
  /** `doing`: the call it is at, with more of a command than the map shows */
  hook?: { state: SessionState; step?: string; doing?: string; at: number; asks?: Ask };
  /** when a tool result or a message last arrived in the transcript: what was waited for is over */
  movedAt?: number;
  /** the last thing it said */
  said?: string;
  step?: string;
  sent?: string;
}

interface Sub { item: string; toolUseId: string; name: string; meta: Meta; tail: JsonlTail; mtime: number }

const newTracked = (uuid: string, file: string, tail: JsonlTail, mtime: number): Tracked => ({
  uuid, file, meta: { sessionId: uuid }, tail, mtime, follow: false, turn: 0, tools: new Map(), itemIds: new Map(), subagents: new Map(), subs: new Map(), subAt: 0, ended: new Map(),
});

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
  tool_use_id?: string;
  /** set when a subagent makes the call */
  agent_id?: string;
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
      const listed = new Set<string>();
      for (const f of this.files()) {
        listed.add(f.uuid);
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
          if (initial) this.readEnds(t);
          this.followSubagents(t, true);
          this.publish(t);
          continue;
        }
        // before the session itself: what it says about their end comes after what they did
        this.followSubagents(t);
        if (f.mtime !== t.mtime) {
          t.mtime = f.mtime;
          this.consume(t, t.tail.read(), true);
        }
        if (t.follow) this.readSubagents(t);
        this.publish(t);
        this.ask(t);
      }
      // too old for the list, as after the computer slept for days, or without a transcript
      for (const t of this.tracked.values()) if (!listed.has(t.uuid) && this.silent(t) && activityOf(this.ctx.store).working(observedId(t.uuid))) this.publish(t);
    } catch (e) {
      this.ctx.log.warn('transcript scan failed:', (e as Error).message);
    } finally {
      this.scanning = false;
    }
  }

  /** Learn what a session is about from its start and its last part; follow it from the end. */
  private track(uuid: string, file: string, fromEnd: boolean): Tracked {
    let mtime = Date.now();
    try { mtime = statSync(file).mtimeMs; } catch { /* keep now */ }
    const t = newTracked(uuid, file, new JsonlTail(file, 0), mtime), { meta } = t;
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
        if (s.kind === 'tool') t.step = this.words(t, s.name, s.input);
        if (s.kind === 'user') t.step = 'thinking';
        if (s.kind === 'assistant') t.said = s.text;
        if (s.kind === 'user') t.said = undefined;
        if (live && (s.kind === 'result' || s.kind === 'user')) t.movedAt = Date.now();
        if (live && t.follow) this.toItem(t, s);
        this.report(t, s, !live);
      }
    }
  }

  /** Tell the map about a step. While hooks report the session's calls, those in the transcript are no news; a call of a
   *  subagent counts from wherever it is heard first. */
  private report(t: Tracked, s: Step, past: boolean, sub?: Sub) {
    const session = observedId(t.uuid);
    if (s.kind === 'tool') {
      if (past ? sub || Date.now() - t.mtime < SUB_LOOK_MS : sub || !t.hook) this.call(t, s.name, s.input, s.id, sub?.item, past);
    } else if (s.kind === 'result') {
      activityOf(this.ctx.store).result(session, `${session}-${s.toolUseId}`, s.isError ? 'error' : 'ok', s.output);
      if (!launched(s.output)) this.over(t, s.toolUseId, s);
    } else if (s.kind === 'ended') {
      const known = t.subs.get(s.task) ?? [...t.subs.values()].find((x) => x.toolUseId === s.toolUseId);
      const item = known?.item ?? (s.toolUseId ? `${session}-${s.toolUseId}` : undefined);
      if (item) activityOf(this.ctx.store).end(session, item, s.ok, s.cut);
      this.over(t, s.task, s);
      if (s.toolUseId) this.over(t, s.toolUseId, s);
    }
  }

  /** Which subagents had ended before AtlasOS started: a session with pictures in it says so far above its last part. */
  private readEnds(t: Tracked) {
    if (Date.now() - t.mtime > SUB_LOOK_MS || !existsSync(join(t.file.replace(/\.jsonl$/, ''), 'subagents'))) return;
    for (const line of JsonlTail.fromEnd(t.file, ENDS_WINDOW).read(ENDS_WINDOW)) {
      if (!line.includes('<task-notification>')) continue;
      for (const s of parseLine(line, { sessionId: t.uuid })) if (s.kind === 'ended') { this.over(t, s.task, s); if (s.toolUseId) this.over(t, s.toolUseId, s); }
    }
  }

  private over(t: Tracked, id: string, s: { ts: number; ok?: boolean; isError?: boolean }) {
    t.ended.delete(id);
    t.ended.set(id, { ts: s.ts, ok: s.ok ?? !s.isError });
    if (t.ended.size > 500) t.ended.delete(t.ended.keys().next().value!);
  }

  /** The subagents of a session for the map. They write files of their own, often long after the session itself fell
   *  silent: one in the background works on while its session waits. `first`: AtlasOS sees the session for the first time. */
  private followSubagents(t: Tracked, first = false) {
    const now = Date.now();
    if (!t.file || this.silent(t)) return;
    const dir = join(t.file.replace(/\.jsonl$/, ''), 'subagents');
    let names: string[];
    try { names = readdirSync(dir).filter((n) => /^agent-.+\.jsonl$/.test(n)); } catch { return; }
    const activity = activityOf(this.ctx.store), session = observedId(t.uuid);
    for (const n of names) {
      const agent = n.slice(6, -6), file = join(dir, n);
      let mtime: number;
      try { mtime = statSync(file).mtimeMs; } catch { continue; }
      let sub = t.subs.get(agent), past = false;
      if (!sub) {
        if (now - mtime > SUB_STALE_MS) continue;
        const about = subagentAbout(dir, n);
        if (!about) continue; // not written yet, or an older version
        sub = { item: `${session}-${about.toolUseId}`, ...about, meta: { cwd: t.meta.cwd }, mtime: 0, tail: first ? JsonlTail.fromEnd(file, SUB_TAIL) : new JsonlTail(file, 0) };
        t.subs.set(agent, sub);
        past = first;
      }
      if (mtime === sub.mtime) {
        if (now - mtime > SUB_STALE_MS) activity.end(session, sub.item, true);
        continue;
      }
      sub.mtime = mtime;
      t.subAt = Math.max(t.subAt, mtime);
      const end = Math.max(t.ended.get(agent)?.ts ?? 0, t.ended.get(sub.toolUseId)?.ts ?? 0);
      // a last write may come with its end; a real one afterwards means that it was sent on
      const over = end > 0 && mtime <= end + 5000;
      const lines = sub.tail.read();
      if (!over) activity.start(session, sub.item, { name: sub.name, cwd: sub.meta.cwd });
      for (const line of lines) for (const s of parseLine(line, sub.meta, true)) this.report(t, s, past || over || s.ts <= end, sub);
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
        sub.tool ??= subagentAbout(dir, n)?.toolUseId;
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
      case 'ended': {
        // a subagent in the background: its call returned long ago
        const id = t.itemIds.get(s.toolUseId ?? t.subs.get(s.task)?.toolUseId ?? '');
        const item = id ? this.ctx.store.item(id) : undefined;
        if (item?.tool && SPAWN.test(item.tool.name)) this.save({ ...item, subagent: { state: s.cut ? 'stopped' : s.ok ? 'done' : 'failed', endedAt: s.ts } });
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
    activityOf(this.ctx.store).recorded(session);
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
    // right after the start the projects are still being looked for
    if (hit && Date.now() - hit.at < (hit.id ? 60_000 : 3000)) return hit.id;
    const id = this.ctx.use('projects')?.forPath(cwd)?.id;
    this.projects.set(cwd, { id, at: Date.now() });
    return id;
  }

  private call(t: Tracked, name: string, input: Record<string, unknown>, id?: string, parentItem?: string, past = false) {
    const session = observedId(t.uuid), cwd = t.meta.cwd;
    activityOf(this.ctx.store).call(session, { name, input, files: cwd ? toolFiles(name, input, cwd) : [], cwd, ...(id ? { id: `${session}-${id}` } : {}), parentItem, past });
  }

  private words(t: Tracked, name: string, input: Record<string, unknown>) {
    return actOf({ name, input, files: toolFiles(name, input, t.meta.cwd ?? ''), cwd: t.meta.cwd }).text;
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

  /** neither the session nor a subagent of it was heard of for so long that nothing can be at work */
  private silent(t: Tracked) {
    return Date.now() - Math.max(t.mtime, t.subAt, t.hook?.at ?? 0) > SUB_LOOK_MS;
  }

  /** Hand the session to the agent runtime when something visible changed. */
  private publish(t: Tracked) {
    const agents = this.ctx.use('agents');
    if (!agents) return;
    const cwd = t.meta.cwd ?? '';
    const project = this.projectOf(cwd);
    let state = this.stateOf(t);
    let step = t.hook?.step ?? t.step;
    // not every subagent leaves word of its end: a remote one has no file here, and a window may close without a word
    if (this.silent(t)) activityOf(this.ctx.store).close(observedId(t.uuid));
    // it waits for them: to the owner it is at work
    const helpers = state === 'idle' ? activityOf(this.ctx.store).working(observedId(t.uuid)) : 0;
    if (helpers) { state = 'running'; step = atWork(helpers); }
    const session: Omit<Session, 'controllable' | 'updatedAt'> = {
      id: observedId(t.uuid), provider: 'claude', nativeId: t.uuid, cwd,
      title: titleOf(t.meta, cwd ? basename(cwd) : 'Claude session'),
      state, startedAt: t.meta.startedAt ?? t.mtime,
      ...(byOwner(t.meta).from ? { startedBy: 'owner' as const } : {}),
      ...(project ? { project } : {}),
      ...(t.meta.model ? { model: t.meta.model } : {}),
      ...(step ? { step: state === 'running' || state === 'waiting' ? step : state } : {}),
    };
    const key = JSON.stringify(session);
    if (key === t.sent) return;
    t.sent = key;
    agents.observe({ ...session, updatedAt: Math.max(t.mtime, t.subAt, t.hook?.at ?? 0) });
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
        : newTracked(uuid, input.transcript_path ?? '', new JsonlTail(input.transcript_path ?? '', 0), Date.now());
      this.tracked.set(uuid, t);
      this.followSubagents(t, true);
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
        const name = input.tool_name ?? 'tool', args = input.tool_input ?? {};
        if (input.agent_id) {
          // a subagent's call: what the session itself does or waits for stays as it is, except that an approval was given
          if (t.hook?.asks?.kind === 'permission') t.movedAt = at;
          if (!t.subs.has(input.agent_id)) this.followSubagents(t);
          t.subAt = at;
          this.call(t, name, args, input.tool_use_id, t.subs.get(input.agent_id)?.item);
          break;
        }
        const question = questionOf(name, input.tool_input);
        t.hook = question ? { state: 'waiting', step: 'waits for an answer', at, asks: { kind: 'question', text: question } } : { state: 'running', step: this.words(t, name, args), doing: stepText(name, args, t.meta.cwd), at };
        this.call(t, name, args, input.tool_use_id);
        break;
      }
      case 'Notification':
        if (/permission_prompt$/.test(input.notification_type ?? '')) {
          // a question it asks with a tool is reported as a permission prompt as well
          if (t.hook?.state === 'waiting' && t.hook.asks?.kind === 'question') break;
          const doing = t.hook?.state === 'running' ? t.hook.doing : undefined;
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
      case 'SessionEnd':
        t.hook = { state: 'finished', step: 'ended', at };
        activityOf(this.ctx.store).close(observedId(uuid));
        break;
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

/** What Claude Code notes beside a subagent's transcript: the call that started it, and its description. */
function subagentAbout(dir: string, transcript: string): { toolUseId: string; name: string } | undefined {
  try {
    const m = JSON.parse(readFileSync(join(dir, transcript.replace(/\.jsonl$/, '.meta.json')), 'utf8')) as { toolUseId?: unknown; description?: unknown; agentType?: unknown };
    if (typeof m.toolUseId !== 'string') return undefined;
    return { toolUseId: m.toolUseId, name: String(m.description || m.agentType || '').slice(0, 60) };
  } catch { return undefined; }
}

function samePath(a: string, b: string): boolean {
  if (!a || !b) return a === b;
  const x = resolve(a), y = resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** a step with the beginning of its command, for the owner who is asked about it */
function stepText(name: string, input: Record<string, unknown>, cwd?: string): string {
  const files = toolFiles(name, input, cwd ?? '');
  if (files[0]) return `${name} ${basename(files[0])}`;
  if (typeof input.command === 'string') return `${name}: ${input.command.split('\n')[0].slice(0, 50)}`;
  return name;
}
