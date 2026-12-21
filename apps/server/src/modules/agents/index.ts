// Agent runtime: the provider-neutral part of running agents. Adapters (claude, codex, local) register a
// provider here; this module owns sessions, dispatch, steering, the permission flow and the agent things on the map.
import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { DispatchRequest, Item, Json, Session, Thing } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { newId } from '../../kernel/store.ts';
import type { AgentProvider, AgentRuntime, RunContext, RunHandle, ToolRequest } from '../../kernel/services.ts';

const LIVE = new Set(['starting', 'running', 'waiting']);

/** who wrote a task or message: only the owner's own words count as the owner naming a place */
type Author = 'owner' | 'core' | 'system';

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
  handle?: RunHandle;
  abort: AbortController;
  /** tool kinds the owner allowed for the rest of this session */
  allowed: Set<string>;
  open: Set<string>; // open attention ids
  /** number of the current turn; a user message starts a new one */
  turn: number;
}

function create(ctx: ModuleContext): { runtime: AgentRuntime; sendAs: (id: string, text: string, by: Author) => Promise<void> } {
  const { store } = ctx;
  const providers = new Map<string, AgentProvider>();
  const running = new Map<string, Running>();

  const thingId = (s: Session) => `agent:${s.id}`;

  function showOnMap(s: Session) {
    const live = LIVE.has(s.state);
    if (!live && Date.now() - s.updatedAt > LINGER_MS) return store.remove(thingId(s));
    store.upsert({
      id: thingId(s), kind: 'agent', name: s.title, parent: s.project, source: 'agents',
      state: s.state === 'waiting' ? 'waiting' : live ? 'running' : s.state === 'failed' ? 'bad' : 'idle',
      summary: s.step ?? s.state,
      attrs: { session: s.id, provider: s.provider, controllable: s.controllable, state: s.state, model: s.model ?? null, startedAt: s.startedAt },
    });
    if (s.project) store.relate({ from: thingId(s), to: s.project, kind: 'works_on', origin: 'observed', source: 'agents' });
  }

  function save(s: Session) {
    store.saveSession(s);
    showOnMap(s);
  }

  /** Only the owner may start an agent in any existing folder; everyone else picks a registered project
   *  outside "on request" places, because the agent may read all of its own project without asking. */
  function resolveProject(ref: string, by: Author): { thing?: Thing; cwd: string } {
    const projects = ctx.use('projects');
    const thing = projects?.resolve(ref);
    if (thing) {
      const cwd = projects!.pathOf(thing.id);
      if (cwd) {
        if (by !== 'owner') refuseOnRequest(cwd, `start an agent in ${thing.name}`);
        return { thing, cwd };
      }
    }
    if (by === 'owner' && existsSync(ref)) return { thing: projects?.forPath(ref), cwd: resolve(ref) };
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
    if (r.allowed.has(tool.kind) && tool.kind !== 'shell') return { allow: true };

    const what = tool.command ?? tool.files?.join(', ') ?? JSON.stringify(tool.input).slice(0, 300);
    const { item, answer } = store.ask({
      kind: 'permission', session: s.id, thing: s.project,
      title: `${s.title}: ${tool.name}`,
      detail: `${what}\n\n${verdict.reason}`,
      options: [
        { id: 'allow', label: 'Allow', style: 'primary' },
        ...(tool.kind !== 'shell' ? [{ id: 'always', label: 'Allow for this session' }] : []),
        { id: 'deny', label: 'Deny', style: 'danger' as const },
      ],
      data: { tool: tool.name, kind: tool.kind, input: tool.input },
    });
    r.open.add(item.id);
    const before = s.state;
    s.state = 'waiting';
    s.step = `waits for approval: ${tool.name}`;
    save(s);
    ctx.use('notifier')?.notify({ title: 'Approval needed', body: `${s.title}: ${tool.name}`, thing: s.project }).catch(() => {});
    const choice = await answer;
    r.open.delete(item.id);
    if (LIVE.has(s.state)) { s.state = before === 'waiting' ? 'running' : before; save(s); }
    if (choice === 'always') r.allowed.add(tool.kind);
    if (choice === 'allow' || choice === 'always') return { allow: true };
    return { allow: false, reason: choice === 'withdrawn' ? 'The session ended.' : 'The owner denied this.' };
  }

  function finish(s: Session, state: Session['state'], note?: string) {
    const r = running.get(s.id);
    if (r) for (const id of r.open) store.withdrawAttention(id);
    running.delete(s.id);
    if (LIVE.has(s.state)) s.state = state;
    if (note) s.step = note;
    save(s);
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

  async function send(id: string, text: string, by: Author) {
    const s = store.sessions.get(id);
    if (!s) throw new ActionError(`Session ${id} does not exist.`);
    refuseSteering(s, by);
    const marked = markFrom(by, text);
    const r = running.get(id);
    if (!r?.handle) {
      // not live any more: continue it as a resumed session
      if (!s.controllable && !s.nativeId) throw new ActionError('This session was started elsewhere and can only be watched.');
      await runtime.dispatch({ provider: s.provider, project: s.project ?? s.cwd, task: marked, resume: id }, by);
      return;
    }
    r.turn += 1;
    store.saveItem({ id: newId('i'), session: id, turn: r.turn, ts: Date.now(), type: 'user', text: marked });
    s.state = 'running';
    save(s);
    await r.handle.send(marked);
  }

  const runtime: AgentRuntime = {
    registerProvider(p) {
      providers.set(p.id, p);
      ctx.log.info(`provider ${p.id} registered`);
    },
    providers: () => [...providers.values()],

    async dispatch(req: DispatchRequest, by) {
      const prev = req.resume ? store.sessions.get(req.resume) : undefined;
      if (prev) refuseSteering(prev, by);
      const provider = await pickProvider(prev?.provider ?? req.provider);
      const { thing, cwd } = prev ? { thing: prev.project ? store.things.get(prev.project) : undefined, cwd: prev.cwd } : resolveProject(req.project, by);
      const now = Date.now();
      const s: Session = prev
        ? { ...prev, state: 'starting', controllable: true, updatedAt: now }
        : {
            id: newId('s'), provider: provider.id, project: thing?.id, cwd, state: 'starting', controllable: true,
            title: req.task.split('\n')[0].slice(0, 70) || basename(cwd), model: req.model, startedAt: now, updatedAt: now,
          };
      const r: Running = { abort: new AbortController(), allowed: new Set(), open: new Set(), turn: 0 };
      running.set(s.id, r);
      save(s);
      store.emit('agent.started', { thing: thingId(s), to: s.project, text: `${provider.name}: ${s.title}`, data: { session: s.id, provider: provider.id, by } });

      r.turn = store.items(s.id).reduce((m, i) => Math.max(m, i.turn), 0) + 1;
      const run: RunContext = {
        session: s, task: req.task, prompt: req.task, cwd, model: req.model, resume: prev?.nativeId, signal: r.abort.signal,
        emit: (i) => {
          const item: Item = { id: i.id ?? newId('i'), session: s.id, turn: r.turn, ts: Date.now(), type: i.type, text: i.text, tool: i.tool };
          store.saveItem(item);
          if (item.tool) {
            s.step = `${item.tool.name}${item.tool.files?.[0] ? ' ' + basename(item.tool.files[0]) : ''}`;
            showOnMap(s);
            store.emit('agent.tool', { thing: thingId(s), to: s.project, text: s.step, data: { session: s.id, tool: item.tool.name, files: item.tool.files ?? [] } });
          }
          return item;
        },
        update: (item) => store.saveItem(item),
        patch: (fields) => { Object.assign(s, fields); save(s); },
        permit: (tool) => permit(s, r, tool, run.cwd),
      };

      try {
        const mandate = req.mandate;
        if (mandate && by === 'owner') {
          // a refused mandate stops the dispatch with its reason; a granted one moves the run into its worktree
          const granted = (await ctx.call('mandate.grant', { session: s.id, ...(mandate as unknown as Record<string, Json>) }, { kind: 'owner' })) as { cwd?: string } | null;
          if (granted?.cwd) run.cwd = granted.cwd;
        }
        const builder = ctx.use('startContext');
        if (builder && !prev) run.prompt = await builder.build({ project: thing, task: req.task, provider: provider.id, session: s });
        run.emit({ type: 'user', text: req.task });
        r.handle = await provider.start(run);
        if (s.state === 'starting') { s.state = 'running'; save(s); }
        // a provider resolves `done` when asked to stop, too: then the session was stopped, not finished
        r.handle.done.then(() => finish(s, r.abort.signal.aborted ? 'stopped' : 'finished'), (e) => {
          run.emit({ type: 'error', text: String(e?.message ?? e) });
          finish(s, r.abort.signal.aborted ? 'stopped' : 'failed', String(e?.message ?? e).slice(0, 80));
        });
      } catch (e) {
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
      const s: Session = { ...old, ...input, controllable: false, updatedAt: Date.now() };
      save(s);
      return s;
    },

    observeItem(item) {
      store.saveItem(item);
    },
  };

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
  for (const s of store.sessions.values()) showOnMap(s);

  return { runtime, sendAs: send };
}

export default defineModule({
  id: 'agents',
  name: 'Agents',
  description: 'Sessions, dispatch, steering and approvals for every agent provider.',
  order: 10,
  setup(ctx) {
    const { runtime, sendAs } = create(ctx);
    ctx.provide('agents', runtime);
    const { store } = ctx;
    const sessionParam = { session: { type: 'string' as const, description: 'session id from agent.list' } };

    ctx.action({
      name: 'agent.dispatch',
      description: 'Start a coding agent on a task inside one project.',
      params: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'project name or id' },
          provider: { type: 'string', description: 'which agent: claude, codex, local, or auto', enum: ['claude', 'codex', 'local', 'auto'] },
          task: { type: 'string', description: 'the task for the agent, in full sentences' },
          model: { type: 'string', description: 'optional model name' },
          mandate: { type: 'object', description: 'optional mandate (owner only): { scope: { project, branch? }, minutes, budget: { kind, amount? } }' },
        },
        required: ['project', 'task'],
      },
      handler: async (p, caller) => {
        const s = await runtime.dispatch({
          project: String(p.project), provider: String(p.provider ?? 'auto'), task: String(p.task),
          model: p.model ? String(p.model) : undefined, mandate: caller.kind === 'owner' ? (p.mandate as never) : undefined,
        }, authorOf(caller.kind));
        store.ui({ c: 'focus', thing: `agent:${s.id}` });
        return { session: s.id, provider: s.provider, project: s.project ?? null };
      },
    });
    ctx.action({
      name: 'agent.send',
      description: 'Send a follow-up instruction to an agent session (resumes it if it has ended). Core cannot instruct a session that works under a mandate or in an "on request" place.',
      params: { type: 'object', properties: { ...sessionParam, text: { type: 'string', description: 'the instruction' } }, required: ['session', 'text'] },
      handler: (p, caller) => sendAs(String(p.session), String(p.text), authorOf(caller.kind)),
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
      handler: (p) => runtime.stop(String(p.session)),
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
      handler: async () => Promise.all(runtime.providers().map(async (p) => ({ id: p.id, name: p.name, ...(await p.available()) }))),
    });
    ctx.action({
      name: 'attention.list',
      description: 'List what is waiting for the owner: approval requests, parked questions, reviews, suggestions, reminders.',
      handler: () => [...store.attention.values()].map((a) => ({ id: a.id, kind: a.kind, title: a.title, detail: a.detail ?? null, thing: a.thing ?? null })),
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
});
