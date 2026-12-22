// Agent runtime: the provider-neutral part of running agents. Adapters (claude, codex, local) register a
// provider here; this module owns sessions, dispatch, steering, the permission flow and the agent things on the map.
import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { Attachment, Author, DispatchRequest, Item, Json, Mandate, Session, Thing } from '@atlas/protocol';
import { levelOf, rankAttention } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { newId } from '../../kernel/store.ts';
import { condense } from './condense.ts';
import { turnEnd } from './turn.ts';
import type { AgentProvider, AgentRuntime, RunContext, RunHandle, ToolRequest } from '../../kernel/services.ts';

/** text of attached files for an agent with a large context; it can ask for the rest */
const FILE_CHARS = 120_000;
const LIVE = new Set(['starting', 'running', 'waiting']);

/** what a resumed session was told, before it was marked for the agent (see markFrom) */
type Dispatch = DispatchRequest & {
  said?: string;
  /** files the owner added */
  files?: Attachment[];
  /** taking over from another run: what happened there goes behind the start context */
  takeover?: { from: Session; earlier: string };
};

/** callers other than the owner (Core, working agents, the server) never act as the owner here */
export const authorOf = (kind: Caller['kind']): Author => (kind === 'owner' ? 'owner' : kind === 'system' ? 'system' : 'core');

/** A message that does not come from the owner is marked as such in the conversation and for the agent. */
export function markFrom(by: Author, text: string): string {
  if (by === 'owner') return text;
  const who = by === 'core' ? 'Core, the AtlasOS assistant' : 'AtlasOS itself';
  return `[From ${who}, not from the owner. It does not widen what the owner asked for.]\n\n${text}`;
}
/** how long a finished agent stays on the map */
const LINGER_MS = 30 * 60 * 1000;

interface Running {
  run?: RunContext;
  handle?: RunHandle;
  abort: AbortController;
  /** tool kinds the owner allowed for the rest of this session */
  allowed: Set<string>;
  open: Set<string>; // open attention ids
  /** number of the current turn; a user message starts a new one */
  turn: number;
  /** when the current turn began */
  since: number;
  /** the start failed: whoever asked for it got the reason */
  refused?: boolean;
}

function create(ctx: ModuleContext) {
  const { store } = ctx;
  const providers = new Map<string, AgentProvider>();
  const running = new Map<string, Running>();

  const thingId = (s: Session) => `agent:${s.id}`;

  function showOnMap(s: Session) {
    const live = LIVE.has(s.state);
    if (!live && Date.now() - s.updatedAt > LINGER_MS) return store.remove(thingId(s));
    // a project that no longer exists is not brought back to the map by an agent that worked in it
    const project = s.project && !ctx.use('projects')?.missing?.(s.project) ? s.project : undefined;
    store.upsert({
      id: thingId(s), kind: 'agent', name: s.title, parent: project, source: 'agents',
      state: s.state === 'waiting' ? 'waiting' : live ? 'running' : s.state === 'failed' ? 'bad' : 'idle',
      summary: s.step ?? s.state,
      attrs: { session: s.id, provider: s.provider, controllable: s.controllable, state: s.state, model: s.model ?? null, startedAt: s.startedAt },
    });
    if (project) store.relate({ from: thingId(s), to: project, kind: 'works_on', origin: 'observed', source: 'agents' });
    else if (s.project) store.unrelate(`works_on:${thingId(s)}>${s.project}:observed`);
  }

  function save(s: Session, at?: number) {
    store.saveSession(s, at);
    showOnMap(s);
  }

  /** the item about how a session's last turn ended; settled by the next message */
  const turnKey = (session: string) => `agent-turn:${session}`;

  /** The agent stopped working: tell the owner when it failed, asks something or cannot go on; a long run that is done is a push only. */
  function turnOver(s: Session, r: Running) {
    if (r.refused) return;
    const end = turnEnd(s, store.items(s.id).filter((i) => i.turn === r.turn));
    if (!end) return;
    const ms = Date.now() - r.since;
    const said = { done: 'finished', failed: 'failed', stuck: 'cannot go on', question: 'asks you something' }[end.outcome];
    store.emit('agent.turn', { thing: thingId(s), to: s.project, text: `${s.title}: ${said}`, data: { session: s.id, outcome: end.outcome, ms } });
    // whoever granted a quiet mandate presents the result
    if (ctx.use('policy')?.mandateOf(s.id)?.quiet) return;
    if (end.outcome === 'done') {
      ctx.use('notifier')?.finished?.({ session: s.id, title: s.title, ms, project: s.project ? store.things.get(s.project)?.name : undefined });
      return;
    }
    store.ask({
      kind: end.outcome === 'question' ? 'question' : 'notice', key: turnKey(s.id), level: 1, session: s.id, thing: s.project,
      title: `${s.title}: ${said}`, detail: (end.outcome === 'question' ? end.text : end.reason).slice(0, 1500),
      options: [{ id: 'ok', label: end.outcome === 'question' ? 'No answer needed' : 'OK' }],
    });
  }

  /** Only the owner may start an agent in any existing folder; everyone else picks a registered project
   *  outside "on request" places, because the agent may read all of its own project without asking. */
  function resolveProject(ref: string, by: Author): { thing?: Thing; cwd: string } {
    const projects = ctx.use('projects');
    const found = projects?.find ? projects.find(ref) : { thing: projects?.resolve(ref), tier: undefined, candidates: [] };
    const thing = found.thing;
    const named = (list: Thing[]) => list.slice(0, 6).map((t) => `${t.name} (${t.id.replace(/^project:/, '')}${typeof t.attrs.path === 'string' ? `, ${t.attrs.path}` : ''})`).join('; ');
    // a part of a name or a typo is a guess: only the owner, who sees where the run starts, may start on one
    if (thing && by !== 'owner' && (found.tier === 'part' || found.tier === 'typo')) {
      throw new ActionError(`"${ref}" is not the name of a project; it only resembles ${named(found.candidates)}. Ask the owner which project is meant, then pass its exact name or id.`);
    }
    if (thing) {
      const cwd = projects!.pathOf(thing.id);
      if (cwd) {
        if (by !== 'owner') refuseOnRequest(cwd, `start an agent in ${thing.name}`);
        return { thing, cwd };
      }
    }
    if (by === 'owner' && existsSync(ref)) return { thing: projects?.forPath(ref), cwd: resolve(ref) };
    if (found.candidates.length > 1) {
      throw new ActionError(`"${ref}" fits more than one project: ${named(found.candidates)}. ${by === 'owner' ? 'Name' : 'Ask the owner which one is meant, then name'} it exactly.`);
    }
    if (by !== 'owner') throw new ActionError(`Project "${ref}" is not a registered project. Core can start agents only in registered projects (see project.list); the owner can start one in any folder.`);
    throw new ActionError(`Project "${ref}" was not found.`);
  }

  function zoneOf(path: string): string {
    const policy = ctx.use('policy');
    if (policy) return policy.zoneOf(path);
    // without the harness: the deepest place containing the path
    const fold = (x: string) => (process.platform === 'win32' ? x.toLowerCase() : x);
    const q = fold(resolve(path));
    let best: { len: number; zone: string } | undefined;
    for (const place of ctx.config.value.places) {
      const r = fold(resolve(place.path)).replace(/[\\/]+$/, '');
      const inside = q === r || q.startsWith(r + '\\') || q.startsWith(r + '/');
      if (inside && (!best || r.length > best.len)) best = { len: r.length, zone: place.zone };
    }
    return best?.zone ?? 'outside';
  }

  function refuseOnRequest(path: string, what: string) {
    if (zoneOf(path) !== 'request') return;
    throw new ActionError(`${path} lies in a place that is "on request". Only the owner can ${what}; ask the owner to do it.`);
  }

  /** what a session's project folder is: its registered project, else its working folder */
  function rootOf(s: Session): string {
    return (s.project && ctx.use('projects')?.pathOf(s.project)) || s.cwd;
  }

  async function pickProvider(want: string): Promise<AgentProvider> {
    if (want !== 'auto') {
      const p = providers.get(want);
      if (!p) throw new ActionError(`Provider "${want}" is not available. Loaded: ${[...providers.keys()].join(', ') || 'none'}.`);
      const a = await p.available();
      if (!a.ok) throw new ActionError(`${p.name} cannot start: ${a.reason ?? 'not available'}.`);
      return p;
    }
    for (const id of ['claude', 'codex', 'local']) {
      const p = providers.get(id);
      if (p && (await p.available()).ok) return p;
    }
    throw new ActionError('No agent provider is available.');
  }

  async function permit(s: Session, r: Running, tool: ToolRequest, cwd: string): Promise<{ allow: boolean; reason?: string }> {
    const policy = ctx.use('policy');
    const verdict = policy
      ? policy.decide({ session: s, tool, cwd, mandate: policy.mandateOf(s.id) })
      : { decision: tool.kind === 'read' ? ('allow' as const) : ('ask' as const), reason: 'no policy loaded' };
    if (verdict.decision === 'allow') return { allow: true };
    if (verdict.decision === 'deny') return { allow: false, reason: verdict.reason };
    // "for this session" covers edits inside the project; one outside it, or of a protected file, is asked every time
    const forSession = tool.kind !== 'shell' && !(tool.kind === 'edit' && verdict.session === false);
    if (forSession && r.allowed.has(tool.kind)) return { allow: true };

    const what = tool.command ?? tool.files?.join(', ') ?? JSON.stringify(tool.input).slice(0, 300);
    const { item, answer } = store.ask({
      kind: 'permission', session: s.id, thing: s.project,
      title: `${s.title}: ${tool.name}`,
      detail: tool.command ? verdict.reason : `${what}\n\n${verdict.reason}`,
      options: [
        { id: 'allow', label: 'Allow', style: 'primary' },
        ...(forSession ? [{ id: 'always', label: 'Allow for this session' }] : []),
        { id: 'deny', label: 'Deny', style: 'danger' as const },
      ],
      data: { tool: tool.name, kind: tool.kind, input: tool.input, cwd, ...(tool.command ? { command: tool.command } : {}) },
    });
    r.open.add(item.id);
    const before = s.state;
    s.state = 'waiting';
    s.step = `waits for approval: ${tool.name}`;
    save(s);
    const choice = await answer;
    r.open.delete(item.id);
    if (LIVE.has(s.state)) { s.state = before === 'waiting' ? 'running' : before; save(s); }
    if (choice === 'always' && forSession) r.allowed.add(tool.kind);
    if (choice === 'allow' || choice === 'always') return { allow: true };
    return { allow: false, reason: choice === 'withdrawn' ? 'The session ended.' : 'The owner denied this.' };
  }

  function finish(s: Session, state: Session['state'], note?: string) {
    const r = running.get(s.id);
    if (r) for (const id of r.open) store.withdrawAttention(id);
    running.delete(s.id);
    const worked = LIVE.has(s.state);
    if (worked) s.state = state;
    if (note) s.step = note;
    save(s);
    if (worked && r) turnOver(s, r);
    store.emit('agent.finished', { thing: thingId(s), to: s.project, text: `${s.title}: ${s.state}`, data: { session: s.id, state: s.state } });
  }

  /** Core may steer an agent only where it may start one, and never one working under the owner's mandate:
   *  the mandate lets it work without asking, for the owner's task. */
  function refuseSteering(s: Session, by: Author) {
    if (by === 'owner') return;
    if (ctx.use('policy')?.mandateOf(s.id)) {
      throw new ActionError(`"${s.title}" works under a mandate the owner granted; only the owner can give it new instructions. Tell the owner what it should do.`);
    }
    refuseOnRequest(rootOf(s), 'instruct an agent there');
  }

  /** Attached files for one provider: refused before anything is sent when it takes no pictures. */
  async function pack(provider: AgentProvider, model: string | undefined, files: Attachment[]) {
    const pictures = files.filter((f) => f.kind === 'image');
    if (pictures.length) {
      const no = provider.refuseImages ? await provider.refuseImages(pictures, model ?? '') : `${provider.name} takes no pictures.`;
      if (no) throw new ActionError(no);
    }
    const context = ctx.use('localModel')?.info?.().contextTokens ?? 32_768;
    const maxChars = provider.id === 'local' ? Math.floor(context * 3.3 * 0.2) : FILE_CHARS;
    return ctx.use('attachments')!.render(files, { maxChars, images: true, model: provider.name });
  }

  async function send(id: string, text: string, by: Author, files: Attachment[] = []) {
    const s = store.sessions.get(id);
    if (!s) throw new ActionError(`Session ${id} does not exist.`);
    refuseSteering(s, by);
    const marked = markFrom(by, text);
    const r = running.get(id);
    if (!r?.handle) {
      // not live any more: continue it as a resumed session
      if (!s.controllable && !s.nativeId) throw new ActionError('This session was started elsewhere and can only be watched.');
      await runtime.dispatch({ provider: s.provider, project: s.project ?? s.cwd, task: marked || 'See the attached files.', resume: id, said: text, files } as Dispatch, by);
      return;
    }
    const provider = providers.get(s.provider);
    const pack1 = files.length && provider ? await pack(provider, s.model, files) : undefined;
    store.clear(turnKey(id));
    if (pack1) ctx.use('attachments')!.use(files, `session:${id}`);
    r.turn += 1;
    r.since = Date.now();
    store.saveItem({ id: newId('i'), session: id, turn: r.turn, ts: Date.now(), type: 'user', text, from: by, ...(pack1 ? { attachments: pack1.attachments } : {}) });
    s.state = 'running';
    save(s);
    await r.handle.send([marked, pack1?.text].filter(Boolean).join('\n\n'), pack1?.images);
  }

  const runtime: AgentRuntime = {
    registerProvider(p) {
      providers.set(p.id, p);
      ctx.log.info(`provider ${p.id} registered`);
    },
    providers: () => [...providers.values()],

    async dispatch(req: Dispatch, by) {
      const prev = req.resume ? store.sessions.get(req.resume) : undefined;
      if (prev) refuseSteering(prev, by);
      const { thing, cwd } = prev ? { thing: prev.project ? store.things.get(prev.project) : undefined, cwd: prev.cwd } : req.takeover ? { thing: req.takeover.from.project ? store.things.get(req.takeover.from.project) : undefined, cwd: existsSync(req.takeover.from.cwd) ? req.takeover.from.cwd : rootOf(req.takeover.from) } : resolveProject(req.project, by);
      // what the project's .atlas/atlas.json says, where a new run leaves it open
      const own = !prev && !req.takeover && thing ? ctx.use('projects')?.agentDefaults?.(thing.id) : undefined;
      const fromProject = !prev && (!req.provider || req.provider === 'auto') && !!own?.provider;
      const provider = await pickProvider(prev?.provider ?? (fromProject ? own!.provider! : req.provider || 'auto')).catch((e) => {
        throw fromProject ? new ActionError(`${(e as Error).message} It is the default of ${thing?.name ?? 'this project'} (.atlas/atlas.json → agent.provider); name another provider to start anyway.`) : e;
      });
      const mine = own && (!own.provider || own.provider === provider.id) ? own : undefined;
      const effort = req.effort ?? prev?.effort ?? (mine?.effort && provider.options?.effort?.includes(mine.effort) ? mine.effort : undefined);
      const think = req.think ?? prev?.think;
      if (effort !== undefined && !provider.options?.effort?.includes(effort)) {
        throw new ActionError(provider.options?.effort ? `${provider.name} knows these effort levels: ${provider.options.effort.join(', ')}.` : `${provider.name} has no effort setting.`);
      }
      if (think !== undefined && !provider.options?.think) throw new ActionError(`${provider.name} has no switch for thinking${provider.options?.effort ? '; choose an effort instead' : ''}.`);
      // a follow-up stays on the session's model unless that one is gone
      const model = req.model ?? (prev?.model && !provider.refuseModel?.(prev.model) ? prev.model : undefined) ?? (mine?.model && !provider.refuseModel?.(mine.model) ? mine.model : undefined);
      const files = req.files?.length ? await pack(provider, model, req.files) : undefined;
      const now = Date.now();
      const s: Session = prev
        ? { ...prev, state: 'starting', controllable: true, ...(effort ? { effort } : {}), ...(think !== undefined ? { think } : {}), updatedAt: now }
        : {
            id: newId('s'), provider: provider.id, project: thing?.id, cwd, state: 'starting', controllable: true, startedBy: by,
            ...(effort ? { effort } : {}), ...(think !== undefined ? { think } : {}),
            ...(req.takeover ? { continues: req.takeover.from.id } : {}),
            title: (req.takeover?.from.title ?? req.task.split('\n')[0]).slice(0, 70) || basename(cwd), model, startedAt: now, updatedAt: now,
          };
      if (files) ctx.use('attachments')!.use(req.files!, `session:${s.id}`);
      if (prev) store.clear(turnKey(prev.id));
      const r: Running = { abort: new AbortController(), allowed: new Set(), open: new Set(), turn: 0, since: now };
      running.set(s.id, r);
      save(s);
      store.emit('agent.started', { thing: thingId(s), to: s.project, text: `${provider.name}: ${s.title}`, data: { session: s.id, provider: provider.id, by } });

      r.turn = store.items(s.id).reduce((m, i) => Math.max(m, i.turn), 0) + 1;
      const run: RunContext = {
        session: s, task: req.task, prompt: req.task, cwd, model, effort, think, resume: prev?.nativeId, signal: r.abort.signal,
        emit: (i) => {
          const item: Item = { id: i.id ?? newId('i'), session: s.id, turn: r.turn, ts: Date.now(), type: i.type, text: i.text, tool: i.tool };
          if (i.from) item.from = i.from;
          if (i.prompt) item.prompt = i.prompt;
          if (i.attachments?.length) item.attachments = i.attachments;
          if (i.parentItem) item.parentItem = i.parentItem;
          store.saveItem(item);
          if (item.tool) {
            // a subagent's tools show on the map, but the session's step stays with its own work
            const step = `${item.tool.name}${item.tool.files?.[0] ? ' ' + basename(item.tool.files[0]) : ''}`;
            if (!item.parentItem) { s.step = step; showOnMap(s); }
            store.emit('agent.tool', { thing: thingId(s), to: s.project, text: step, data: { session: s.id, tool: item.tool.name, files: item.tool.files ?? [] } });
          }
          return item;
        },
        update: (item) => store.saveItem(item),
        patch: (fields) => {
          const worked = LIVE.has(s.state);
          Object.assign(s, fields);
          save(s);
          if (worked && !LIVE.has(s.state)) turnOver(s, r);
        },
        permit: (tool) => permit(s, r, tool, run.cwd),
      };

      r.run = run;

      try {
        const mandate = req.mandate;
        if (mandate && by === 'owner') {
          // a refused mandate stops the dispatch with its reason; a granted one moves the run into its worktree
          const granted = (await ctx.call('mandate.grant', { session: s.id, ...(mandate as unknown as Record<string, Json>) }, { kind: 'owner' })) as { cwd?: string } | null;
          if (granted?.cwd) run.cwd = granted.cwd;
        }
        const builder = ctx.use('startContext');
        if (builder && !prev) run.prompt = await builder.build({ project: thing, task: req.task, provider: provider.id, session: s });
        if (req.takeover) run.prompt += `\n\n${req.takeover.earlier}`;
        // behind the start context and never part of the task: what a file says does not open places or widen the task
        if (files?.text) { run.files = files.text; run.prompt += `\n\n${files.text}`; }
        if (files?.images.length) run.images = files.images;
        run.emit({ type: 'user', text: req.said ?? req.task, from: by, ...(files ? { attachments: files.attachments } : {}), ...(run.prompt !== (req.said ?? req.task) ? { prompt: run.prompt } : {}) });
        r.handle = await provider.start(run);
        if (s.state === 'starting') { s.state = 'running'; save(s); }
        // a provider resolves `done` when asked to stop, too: then the session was stopped, not finished
        r.handle.done.then(() => finish(s, r.abort.signal.aborted ? 'stopped' : 'finished'), (e) => {
          run.emit({ type: 'error', text: String(e?.message ?? e) });
          finish(s, r.abort.signal.aborted ? 'stopped' : 'failed', String(e?.message ?? e).slice(0, 80));
        });
      } catch (e) {
        r.refused = true;
        run.emit({ type: 'error', text: (e as Error).message });
        finish(s, 'failed', (e as Error).message.slice(0, 80));
        throw new ActionError(`${provider.name} could not start: ${(e as Error).message}`);
      }
      return s;
    },

    send: (id, text) => send(id, text, 'owner'),

    async interrupt(id) {
      const r = running.get(id);
      // a request that was waiting for the owner belongs to the turn that is being interrupted
      if (r) for (const open of [...r.open]) store.withdrawAttention(open);
      await r?.handle?.interrupt();
    },

    async stop(id) {
      const s = store.sessions.get(id);
      const r = running.get(id);
      if (!s || !r) return;
      r.abort.abort();
      await r.handle?.stop().catch(() => {});
      finish(s, 'stopped');
    },

    observe(input) {
      const old = store.sessions.get(input.id);
      // a session AtlasOS controls is not overwritten by what an observer sees of it
      if (old?.controllable && running.has(old.id)) return old;
      const s: Session = { ...old, ...input, controllable: false, updatedAt: input.updatedAt ?? Date.now() };
      save(s, s.updatedAt);
      return s;
    },

    observeItem(item) {
      store.saveItem(item);
    },
  };

  /** Another model for a session of the same provider: from its next step where the provider can, else from the next turn. */
  async function setModel(id: string, want: string, think?: boolean) {
    const s = store.sessions.get(id);
    if (!s) throw new ActionError(`Session ${id} does not exist.`);
    if (!s.controllable) throw new ActionError('This session was started elsewhere; change its model there.');
    const provider = providers.get(s.provider);
    if (!provider) throw new ActionError(`Provider "${s.provider}" is not available.`);
    // only the switch for thinking: the model stays. Otherwise no name means the provider's default.
    const change = want !== (s.model ?? '') && !(think !== undefined && !want);
    const no = change ? provider.refuseModel?.(want) : undefined;
    if (no) throw new ActionError(no);
    if (think !== undefined && !provider.options?.think) throw new ActionError(`${provider.name} has no switch for thinking.`);
    const r = running.get(id);
    if (change && r?.handle?.setModel) {
      try { await r.handle.setModel(want); } catch (e) { throw new ActionError(`${provider.name} did not accept the model: ${(e as Error).message}`); }
    }
    if (change) { s.model = want || undefined; if (r?.run) r.run.model = s.model; }
    if (think !== undefined) { s.think = think; if (r?.run) r.run.think = think; }
    const said = [change ? `Model changed to ${want || 'the default'}.` : '', think === undefined ? '' : `Thinking switched ${think ? 'on' : 'off'}.`].filter(Boolean).join(' ');
    if (!said) return s;
    const turn = r?.turn ?? store.items(id).reduce((m, i) => Math.max(m, i.turn), 0);
    store.saveItem({ id: newId('i'), session: id, turn, ts: Date.now(), type: 'system', text: said });
    save(s);
    return s;
  }

  /** Go on with another provider: a new run in the same place that is told what happened in the old one. */
  async function takeOver(id: string, to: { provider: string; model?: string; text?: string; files?: Attachment[] }) {
    const from = store.sessions.get(id);
    if (!from) throw new ActionError(`Session ${id} does not exist.`);
    if (LIVE.has(from.state)) throw new ActionError('This run is still working. Stop or interrupt it first, then continue it elsewhere.');
    store.watched(id); // a session started elsewhere loads its steps now
    const earlier = await condense(from, store.items(id), to.provider === 'local' ? 10_000 : 40_000);
    const provider = providers.get(to.provider);
    if (provider && to.files?.length) await pack(provider, to.model, to.files); // refuse before the old run is closed
    // the old run waits for follow-ups; two agents in one folder would get in each other's way
    await runtime.stop(id);
    store.clear(turnKey(id));
    return runtime.dispatch({
      provider: to.provider, project: from.project ?? from.cwd, model: to.model, task: to.text?.trim() || 'Continue the work of the earlier run described below.',
      takeover: { from, earlier }, files: to.files,
    } as Dispatch, 'owner');
  }

  // finished agents leave the map after a while
  const sweep = setInterval(() => {
    for (const t of store.byKind('agent')) {
      const s = store.sessions.get(String(t.attrs.session));
      if (!s || (!LIVE.has(s.state) && Date.now() - s.updatedAt > LINGER_MS)) store.remove(t.id);
    }
  }, 60_000);
  ctx.onStop(async () => {
    clearInterval(sweep);
    await Promise.all([...running.keys()].map((id) => runtime.stop(id)));
  });
  const showAll = () => { for (const s of store.sessions.values()) showOnMap(s); };
  showAll();
  store.on('project.', showAll);

  return { runtime, sendAs: send, setModel, takeOver, showAll, settled: (id: string) => store.clear(turnKey(id)) };
}

const refresh = new WeakMap<ModuleContext, () => void>();

export default defineModule({
  id: 'agents',
  name: 'Agents',
  description: 'Sessions, dispatch, steering and approvals for every agent provider.',
  order: 10,
  setup(ctx) {
    const { runtime, sendAs, setModel, takeOver, showAll, settled } = create(ctx);
    ctx.provide('agents', runtime);
    refresh.set(ctx, showAll);
    const { store } = ctx;
    const attachments = { type: 'array' as const, items: { type: 'string' as const }, description: 'ids of uploaded files (owner only)' };
    const taken = (p: Record<string, Json>, caller: Caller) => {
      const service = ctx.use('attachments');
      if (!service && Array.isArray(p.attachments) && p.attachments.length) throw new ActionError('The attachments module is not loaded.');
      return service?.take(p.attachments, caller) ?? [];
    };
    const sessionParam = { session: { type: 'string' as const, description: 'session id from agent.list' } };
    /** where a run works, so whoever started it can say so: project, folder, and branch (a mandate's worktree) */
    const started = (s: Session) => {
      const project = s.project ? store.things.get(s.project) : undefined;
      // the harness's public mandate carries its branch, too
      const m = ctx.use('policy')?.mandateOf(s.id) as (Mandate & { branch?: string }) | undefined;
      const branch = m?.branch ?? m?.scope.branch ?? (typeof project?.attrs.branch === 'string' ? project.attrs.branch : undefined);
      return {
        session: s.id, provider: s.provider, model: s.model ?? null, project: s.project ?? null, name: project?.name ?? basename(s.cwd), path: s.cwd,
        ...(branch ? { branch } : {}), ...(m?.worktree ? { worktree: m.worktree, mandate: m.id } : {}),
      };
    };

    ctx.action({
      name: 'agent.dispatch',
      description: 'Start a coding agent on a task inside one project. Returns where it works: project name, folder (path) and git branch (with worktree under a mandate).',
      params: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'project id, slug, name or alias, exactly; a name that only resembles one is refused' },
          provider: { type: 'string', description: 'which agent: claude, codex, local, or auto (the project\'s own default, else the first available)', enum: ['claude', 'codex', 'local', 'auto'] },
          task: { type: 'string', description: 'the task for the agent, in full sentences' },
          attachments,
          model: { type: 'string', description: 'optional model name' },
          effort: { type: 'string', description: 'claude, codex: how hard it works', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
          think: { type: 'boolean', description: 'local only: reason before each step' },
          mandate: { type: 'object', description: 'optional mandate (owner only): { scope: { project, branch? }, minutes, budget: { kind, amount? } }' },
        },
        required: ['project'],
      },
      handler: async (p, caller) => {
        const files = taken(p, caller);
        const task = String(p.task ?? '').trim();
        if (!task && !files.length) throw new ActionError('"agent.dispatch" needs "task".');
        const s = await runtime.dispatch({
          project: String(p.project), provider: String(p.provider ?? 'auto'), task: task || `See the attached files: ${files.map((f) => f.name).join(', ')}`, ...(task ? {} : { said: '' }), files,
          model: p.model ? String(p.model) : undefined, effort: p.effort ? String(p.effort) : undefined, think: typeof p.think === 'boolean' ? p.think : undefined, mandate: caller.kind === 'owner' ? (p.mandate as never) : undefined,
        } as Dispatch, authorOf(caller.kind));
        store.ui({ c: 'focus', thing: `agent:${s.id}` });
        return started(store.sessions.get(s.id) ?? s);
      },
    });
    ctx.action({
      name: 'agent.send',
      description: 'Send a follow-up instruction to an agent session (resumes it if it has ended). Core cannot instruct a session that works under a mandate or in an "on request" place.',
      params: { type: 'object', properties: { ...sessionParam, text: { type: 'string', description: 'the instruction' }, attachments }, required: ['session'] },
      handler: (p, caller) => {
        const files = taken(p, caller);
        const text = String(p.text ?? '');
        if (!text.trim() && !files.length) throw new ActionError('"agent.send" needs "text".');
        return sendAs(String(p.session), text, authorOf(caller.kind), files);
      },
    });
    ctx.action({
      name: 'agent.model',
      description: 'Change the model of an agent session (same provider); it applies from the next step or turn.',
      audience: 'owner',
      params: { type: 'object', properties: { ...sessionParam, model: { type: 'string', description: 'model name; empty: the default' }, think: { type: 'boolean', description: 'local only: reason before each step' } }, required: ['session'] },
      handler: async (p) => (await setModel(String(p.session), String(p.model ?? ''), typeof p.think === 'boolean' ? p.think : undefined)) as unknown as Json,
    });
    ctx.action({
      name: 'agent.continue',
      description: 'Continue the work of a session with another provider: a new run in the same project that is told what happened so far. Mandates do not carry over.',
      audience: 'owner',
      params: {
        type: 'object',
        properties: {
          ...sessionParam, provider: { type: 'string', description: 'claude, codex or local', enum: ['claude', 'codex', 'local'] },
          model: { type: 'string', description: 'optional model name' }, text: { type: 'string', description: 'what to do next' }, attachments,
        },
        required: ['session', 'provider'],
      },
      handler: async (p, caller) => {
        const s = await takeOver(String(p.session), { provider: String(p.provider), model: p.model ? String(p.model) : undefined, text: p.text ? String(p.text) : undefined, files: taken(p, caller) });
        store.ui({ c: 'focus', thing: `agent:${s.id}` });
        return started(store.sessions.get(s.id) ?? s);
      },
    });
    ctx.action({
      name: 'agent.interrupt',
      description: 'Interrupt the current turn of an agent session; the session stays open.',
      params: { type: 'object', properties: sessionParam, required: ['session'] },
      handler: (p) => runtime.interrupt(String(p.session)),
    });
    ctx.action({
      name: 'agent.stop',
      description: 'Stop a running agent session.',
      params: { type: 'object', properties: sessionParam, required: ['session'] },
      handler: async (p) => { await runtime.stop(String(p.session)); settled(String(p.session)); },
    });
    ctx.action({
      name: 'agent.list',
      description: 'List agent sessions: id, project, provider, state, current step. Live ones first.',
      params: { type: 'object', properties: { all: { type: 'boolean', description: 'include ended sessions (default: live and the last ten)' } } },
      handler: (p) => {
        const all = [...store.sessions.values()].sort((a, b) => Number(LIVE.has(b.state)) - Number(LIVE.has(a.state)) || b.updatedAt - a.updatedAt);
        const live = all.filter((s) => LIVE.has(s.state));
        const list = p.all ? all.slice(0, 100) : [...live, ...all.filter((s) => !LIVE.has(s.state)).slice(0, 10)];
        return list.map((s) => ({
          session: s.id, project: s.project?.replace(/^project:/, '') ?? null, provider: s.provider, state: s.state,
          title: s.title, step: s.step ?? null, controllable: s.controllable,
        }));
      },
    });
    ctx.action({
      name: 'agent.providers',
      description: 'Which agent providers are loaded and whether each can start now.',
      handler: async () => Promise.all(runtime.providers().map(async (p) => ({ id: p.id, name: p.name, ...(await p.available()), options: p.options ?? {} }))),
    });
    ctx.action({
      name: 'attention.list',
      description: 'List what is waiting for the owner, most urgent first: approval requests, questions, reviews, suggestions, reminders. Level 1 blocks work or fails now, 2 should be decided soon, 3 is good to know.',
      handler: () => rankAttention(store.attention.values()).map((a) => ({
        id: a.id, level: levelOf(a), kind: a.kind, title: a.title, detail: a.detail ?? null, thing: a.thing ?? null, session: a.session ?? null,
        waitingMinutes: Math.round((Date.now() - a.createdAt) / 60_000),
      })),
    });
    ctx.action({
      name: 'attention.resolve',
      description: 'Answer an attention item with one of its options (approve, deny, accept, dismiss).',
      audience: 'owner',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'attention item id' }, option: { type: 'string', description: 'id of the chosen option' } },
        required: ['id', 'option'],
      },
      handler: (p) => {
        if (!store.resolveAttention(String(p.id), String(p.option))) throw new ActionError('This item is no longer open.');
      },
    });
  },
  // only now is it known which projects still exist
  ready: (ctx) => refresh.get(ctx)?.(),
});
