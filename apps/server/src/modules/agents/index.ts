// Agent runtime: the provider-neutral part of running agents. Adapters (claude, codex, local) register a
// provider here; this module owns sessions, dispatch, steering, the permission flow and the agent things on the map.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { AgentAnswer, AgentAsk, Attachment, Author, DispatchRequest, Item, Json, Mandate, RunExtras, Session, Thing } from '@atlas/protocol';
import { agentAskOf, askData, FREE_ACTIONS, isFree, levelOf, rankAttention, RUN_ACTIONS } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError, WEB_WHY } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { fitModel, offeredModels } from '../../kernel/modelname.ts';
import { newId } from '../../kernel/store.ts';
import { actOf } from './act.ts';
import { activityOf, atWork, Calm, SHOW_MS } from './activity.ts';
import { voiceOf } from './voice.ts';
import { condense } from './condense.ts';
import { agentName } from './names.ts';
import { turnEnd } from './turn.ts';
import { clock, GRACE_MS, limitsOf, newPortion, pauseStep, pauseText, reached, readLimits, resetDue } from './pause.ts';
import { planned, planNeeds, planRefuses, questionText } from './plan.ts';
import type { AgentProvider, AgentRuntime, FreeOffer, RunContext, RunHandle, ToolRequest } from '../../kernel/services.ts';

/** text of attached files for an agent with a large context; it can ask for the rest */
const FILE_CHARS = 120_000;
const LIVE = new Set(['starting', 'running', 'waiting']);
/** how long Atlas waits for the owner to say whether an agent may start */
const START_ASK_MS = 5 * 60_000;
/** how long the owner has to choose a free agent before a new one starts */
const REUSE_ASK_MS = 2 * 60_000;

/** what a resumed session was told, before it was marked for the agent (see markFrom) */
type Dispatch = DispatchRequest & {
  said?: string;
  /** files the owner added */
  files?: Attachment[];
  /** taking over from another run: what happened there goes behind the start context */
  takeover?: { from: Session; earlier: string };
  /** the owner gave this run a free hand; only set where the owner themselves said so */
  free?: boolean;
  /** the session of the agent that starts this one */
  parent?: string;
};

/** Kinds of action in a sentence: "push to a remote, delete files and 4 more". Single commands keep their spelling. */
const inWords = (list: string[], most: number) => {
  const all = list.map((x) => (x.startsWith('"') ? x : x[0].toLowerCase() + x.slice(1)));
  return all.length > most + 1 ? `${all.slice(0, most).join(', ')} and ${all.length - most} more (Settings → Rules)` : all.join(', ');
};
/** callers other than the owner (Atlas, working agents, the server) never act as the owner here */
export const authorOf = (kind: Caller['kind']): Author => (kind === 'owner' ? 'owner' : kind === 'system' ? 'system' : 'core');

/** A message that does not come from the owner is marked as such in the conversation and for the agent. */
export function markFrom(by: Author, text: string): string {
  if (by === 'owner') return text;
  const who = by === 'core' ? 'Atlas, the AtlasOS assistant' : 'AtlasOS itself';
  return `[From ${who}, not from the owner. It does not widen what the owner asked for.]\n\n${text}`;
}
/** how long a finished agent stays on the map */
const LINGER_MS = 30 * 60 * 1000;

interface Running {
  run?: RunContext;
  handle?: RunHandle;
  abort: AbortController;
  /** what the owner allowed for the rest of this session (the policy's scopes) */
  allowed: Set<string>;
  open: Set<string>; // open attention ids
  /** open approvals that are judged again when the owner changes what the run may do */
  again: Map<string, () => void>;
  /** number of the current turn; a user message starts a new one */
  turn: number;
  /** when the current turn began */
  since: number;
  /** the start failed: whoever asked for it got the reason */
  refused?: boolean;
  /** tools that run now, by item */
  busy: Set<string>;
  /** a limit is reached since then, but a tool still runs */
  due?: number;
  /** the owner wants it to pause */
  hold?: boolean;
  /** up to when its working time is counted */
  counted: number;
}

/** how often limits and resets are looked at */
const WATCH_MS = 5000;
/** a paused run that does not stop by itself is ended after this long */
const PAUSE_WAIT_MS = 60_000;

function create(ctx: ModuleContext) {
  const { store } = ctx;
  const providers = new Map<string, AgentProvider>();
  const running = new Map<string, Running>();

  /** deleted by the owner; what their processes still report while they end is dropped */
  const erased = new Set<string>();

  const thingId = (s: Session) => `agent:${s.id}`;
  /** the map shows what an agent thinks or writes while it does */
  const say = (item: Item) => { const v = voiceOf(item); if (v) store.voice(v); };
  const activity = activityOf(store);
  /** who started a run, where its author alone does not say: the thing of another agent, or Atlas behind a proposal */
  const sender = new Map<string, string>();

  /** whether an agent is still to be seen: it works, something works for it, or it has only just ended */
  const onMap = (s: Session) => !s.closed && (LIVE.has(s.state) || activity.working(s.id) > 0 || Date.now() - s.updatedAt <= LINGER_MS);
  function offMap(session: string) {
    calm.drop(session);
    activity.drop(session);
    sender.delete(session);
    store.remove(`agent:${session}`);
  }

  const mapState = (s: Session): Thing['state'] =>
    s.state === 'waiting' ? 'waiting' : LIVE.has(s.state) || activity.working(s.id) ? 'running' : s.state === 'failed' ? 'bad' : 'idle';

  const calm = new Calm(SHOW_MS, (id) => {
    const s = store.sessions.get(id);
    if (s && !erased.has(id)) publish(s);
  });
  /** Steps follow each other faster than anybody can read them: only what the agent's state is shows at once. */
  function showOnMap(s: Session) {
    const old = store.things.get(thingId(s));
    calm.ask(s.id, !old || !onMap(s) || old.state !== mapState(s) || old.attrs.state !== s.state);
  }
  activity.changed = (session) => { const s = store.sessions.get(session); if (s) showOnMap(s); };

  function publish(s: Session) {
    if (!onMap(s)) return offMap(s.id);
    // back after a restart or for a follow-up: what it did before counts
    if (s.controllable && !activity.has(s.id)) {
      for (const i of store.items(s.id)) if (i.tool && i.tool.status !== 'denied' && i.tool.status !== 'error') activity.call(s.id, { ...i.tool, id: i.id, parentItem: i.parentItem, cwd: s.cwd, past: true });
    }
    const id = thingId(s), first = !store.things.has(id);
    const helpers = LIVE.has(s.state) ? 0 : activity.working(s.id), mandate = ctx.use('policy')?.mandateOf(s.id)?.id;
    // a project that no longer exists is not brought back to the map by an agent that worked in it
    const project = s.project && !ctx.use('projects')?.missing?.(s.project) ? s.project : undefined;
    store.upsert({
      id, kind: 'agent', name: s.title, parent: project, source: 'agents', state: mapState(s),
      summary: helpers ? atWork(helpers) : s.step ?? s.state,
      attrs: {
        session: s.id, provider: s.provider, controllable: s.controllable, state: s.state, model: s.model ?? null, startedAt: s.startedAt, cwd: s.cwd,
        ...activity.attrs(s.id), ...(s.startedBy ? { startedBy: s.startedBy } : {}), ...(s.continues ? { continues: s.continues } : {}),
        ...(mandate ? { mandate } : {}), ...(s.free ? { free: true } : {}),
      },
    });
    if (first) activity.arrived(s.id);
    if (project) store.relate({ from: id, to: project, kind: 'works_on', origin: 'observed', source: 'agents' });
    else if (s.project) store.unrelate(`works_on:${id}>${s.project}:observed`);
    // only between two that are both there; they go with either of them
    const link = (from: string, to: string, kind: string, evidence: string, label: string) => {
      if (from !== to && store.things.has(from) && store.things.has(to)) store.relate({ from, to, kind, origin: 'observed', source: 'agents', evidence, attrs: { label } });
    };
    const by = sender.get(s.id) ?? (s.startedBy === 'core' ? 'core:atlas' : undefined);
    if (by) link(by, id, 'dispatched', by === 'core:atlas' ? 'Atlas started this run' : 'one agent started the other', by === 'core:atlas' ? 'sent by Atlas' : 'started');
    if (s.continues) link(id, `agent:${s.continues}`, 'continues', 'goes on with the work of the earlier run', 'goes on from');
  }

  function save(s: Session, at?: number) {
    if (erased.has(s.id)) return;
    store.saveSession(s, at);
    showOnMap(s);
  }

  /** the item about how a session's last turn ended; settled by the next message */
  const turnKey = (session: string) => `agent-turn:${session}`;

  /** The agent stopped working: tell the owner when it failed, asks something or cannot go on; a long run that is done is a push only. */
  function turnOver(s: Session, r: Running) {
    if (r.refused || s.paused?.why === 'owner') return;
    const end = s.paused ? { outcome: 'stuck' as const, reason: pauseText(s.paused, runLimits(s)) } : turnEnd(s, store.items(s.id).filter((i) => i.turn === r.turn));
    if (!end) return;
    const ms = Date.now() - r.since;
    const said = { done: 'finished', failed: 'failed', stuck: 'cannot go on', question: 'asks you something' }[end.outcome];
    store.emit('agent.turn', { thing: thingId(s), to: s.project, text: `${s.title}: ${said}`, data: { session: s.id, outcome: end.outcome, ms, turn: r.turn, ...(end.outcome === 'done' ? {} : { note: end.outcome === 'question' ? end.text : end.reason }) } });
    // whoever granted a quiet mandate presents the result
    if (ctx.use('policy')?.mandateOf(s.id)?.quiet) return;
    if (s.paused) return offerGoOn(s);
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

  // ── limits: a run pauses instead of going on for ever, and the owner lets it go on ──

  const settings = () => ctx.config.value.agents;
  const runLimits = (s: Session) => limitsOf(s, settings()?.limits);
  const pauseKey = (session: string) => `run-pause:${session}`;
  /** a mandate has a budget and a time of its own */
  const atLimit = (s: Session) => (ctx.use('policy')?.mandateOf(s.id) ? undefined : reached(s, settings()?.limits));

  /** Stop the turn where nothing is cut off: tools that run may end, new ones are refused meanwhile (see permit). */
  function watchLimit(s: Session, r: Running) {
    if (s.paused || !LIVE.has(s.state)) return;
    const why = r.hold ? 'owner' : atLimit(s);
    if (!why) return;
    r.due ??= Date.now();
    if (!r.handle || (r.busy.size > 0 && Date.now() - r.due < GRACE_MS)) return;
    delete r.due;
    delete r.hold;
    s.paused = { why, at: Date.now() };
    store.saveItem({ id: newId('i'), session: s.id, turn: r.turn, ts: Date.now(), type: 'system', text: why === 'owner' ? 'You paused the run. "Continue" lets it go on where it stopped.' : `Paused. ${pauseText(s.paused, runLimits(s))}` });
    save(s);
    void runtime.interrupt(s.id).catch((e) => ctx.log.warn(`pausing ${s.id} failed:`, (e as Error).message));
  }

  /** The owner lets a run stand still. The tool that runs may end; asked a second time, it is cut off. Returns whether it paused at once. */
  function pause(id: string): boolean {
    const s = store.sessions.get(id), r = running.get(id);
    if (!s) throw new ActionError(`Session ${id} does not exist.`);
    if (!r || !LIVE.has(s.state)) throw new ActionError(s.controllable ? 'This run is not working, so there is nothing to pause.' : 'This session was started elsewhere; pause it there.');
    if (ctx.use('policy')?.mandateOf(id)) throw new ActionError('This run works under a mandate, whose time does not wait. End the run instead.');
    if ([...r.open].some((x) => agentAskOf(store.attention.get(x) ?? {}))) throw new ActionError('This run waits for your answer and does nothing until then.');
    if (r.hold) r.due = 0;
    r.hold = true;
    // what waits for an approval is refused now, see permit
    for (const go of [...r.again.values()]) go();
    watchLimit(s, r);
    return !!s.paused;
  }

  /** Tell the owner why the run stands still, with one tap to let it go on. */
  function offerGoOn(s: Session) {
    const p = s.paused!;
    const later = p.why === 'subscription' && !!p.until && !resetDue(p, Date.now()) && !p.told;
    const self = later && (p.auto || goesOnItself(s));
    const { answer } = store.ask({
      kind: 'notice', key: pauseKey(s.id), level: later ? 2 : 1, session: s.id, thing: s.project,
      title: `${s.title}: ${p.why !== 'subscription' ? 'paused at a limit' : later ? 'waits for the subscription limit' : 'can go on'}`,
      detail: `${pauseText(p, runLimits(s))}${self ? ' It goes on by itself then.' : later ? ' You will be told.' : p.why === 'subscription' ? '' : ' "Continue" gives it the same again.'}`,
      options: later
        ? [...(self ? [] : [{ id: 'auto', label: 'Go on by itself then', style: 'primary' as const }]), { id: 'ok', label: 'OK' }]
        : [{ id: 'go', label: 'Continue', style: 'primary' }, { id: 'ok', label: 'Leave it paused' }],
    });
    void answer.then((choice) => {
      if (choice === 'auto' && s.paused) { s.paused.auto = true; save(s); }
      if (choice === 'go') goOn(s.id).catch((e) => store.notice(`${s.title} could not go on`, (e as Error).message, s.project, { level: 1, key: pauseKey(s.id) }));
    });
  }

  /** The owner's standing yes covers only what asks for each step or loops on: a mandate's time is over by then. */
  const goesOnItself = (s: Session) => settings()?.continueAfterReset === true && !s.mandate;

  /** Let a paused run go on where it stopped, with a new portion. by system: after the reset, as the owner chose. */
  async function goOn(id: string, by: Author = 'owner') {
    const s = store.sessions.get(id);
    if (!s) throw new ActionError(`Session ${id} does not exist.`);
    if (!s.paused || LIVE.has(s.state)) throw new ActionError('This run is not paused.');
    await send(id, s.paused.why === 'subscription' ? 'The subscription limit has reset. Go on where you stopped.' : s.paused.why === 'owner' ? 'The pause is over. Go on where you stopped; a step that was refused because of the pause may be tried again.' : 'Go on where you stopped.', by);
  }

  /** The subscription limit has reset: the run goes on, or the owner is asked. */
  function afterReset(s: Session) {
    s.paused!.told = true;
    store.saveSession(s, s.updatedAt);
    if (!s.paused!.auto && !goesOnItself(s)) return offerGoOn(s);
    store.clear(pauseKey(s.id));
    goOn(s.id, 'system').catch((e) => { ctx.log.warn(`${s.id} could not go on after the reset:`, (e as Error).message); if (s.paused) offerGoOn(s); });
  }

  const watch = setInterval(() => {
    const now = Date.now();
    for (const [id, r] of running) {
      const s = store.sessions.get(id);
      if (!s || !LIVE.has(s.state)) { r.counted = now; continue; }
      if (s.state !== 'waiting' && s.portion) s.portion.ms += now - r.counted;
      r.counted = now;
      if (s.paused && now - s.paused.at > PAUSE_WAIT_MS) void runtime.stop(id);
      else watchLimit(s, r);
    }
    for (const s of store.sessions.values()) if (!s.closed && !LIVE.has(s.state) && resetDue(s.paused, now)) afterReset(s);
  }, WATCH_MS);

  /** Nobody but the owner lets a run go on that reached its limit. */
  function refusePaused(s: Session, by: Author) {
    if (s.paused && s.paused.why !== 'subscription' && by !== 'owner') {
      throw new ActionError(`"${s.title}" is paused: ${pauseText(s.paused, runLimits(s))} Only the owner lets it go on.`);
    }
  }

  /** A message from the owner is a new portion. */
  function renew(s: Session, by: Author) {
    refusePaused(s, by);
    if (by === 'owner' || !s.portion) s.portion = newPortion(s);
    const r = running.get(s.id);
    if (r && by === 'owner') { delete r.hold; delete r.due; }
    delete s.paused;
    store.clear(pauseKey(s.id));
  }

  // ── what an agent asks its owner: a plan to approve, or questions ──

  async function consult(s: Session, r: Running, ask: AgentAsk): Promise<AgentAnswer> {
    const policy = ctx.use('policy');
    if (policy?.mandateOf(s.id)) {
      if (ask.type === 'questions') policy.park(s.id, questionText(ask.questions));
      return { refused: `Nobody can be asked: this run works under a mandate, without the owner. ${ask.type === 'questions' ? 'The question is recorded for the review. ' : ''}Decide what you can yourself, say in your last message what you assumed, and go on with the work that does not depend on the answer.` };
    }
    const single = ask.type === 'questions' && ask.questions.length === 1 && !ask.questions[0].multiSelect ? ask.questions[0] : undefined;
    const { item, answer } = store.ask({
      kind: 'question', level: 1, session: s.id, thing: s.project,
      title: `${s.title}: ${ask.type === 'plan' ? 'the plan is ready' : 'asks you something'}`,
      detail: ask.type === 'plan' ? ask.plan : questionText(ask.questions),
      options: ask.type === 'plan'
        ? [{ id: 'approve', label: 'Approve', style: 'primary' }, { id: 'keep', label: 'Keep planning' }]
        : [...(single?.options.map((o, i) => ({ id: `o${i}`, label: o.label })) ?? []), { id: 'none', label: 'Do not answer', style: 'plain' as const }],
      data: askData(ask),
    });
    r.open.add(item.id);
    const before = s.state, doing = s.step;
    const step = ask.type === 'plan' ? 'waits for your word on its plan' : 'waits for your answer';
    s.state = 'waiting';
    s.step = step;
    save(s);
    const choice = await answer;
    r.open.delete(item.id);
    if (LIVE.has(s.state)) { s.state = before === 'waiting' ? 'running' : before; if (s.step === step) s.step = doing; save(s); }
    if (choice === 'withdrawn') return { refused: 'The turn was interrupted before the owner answered.' };
    if (ask.type === 'plan') {
      const text = typeof item.data?.text === 'string' ? item.data.text.trim() : '';
      if (choice === 'approve') { delete s.plan; save(s); }
      else if (text) store.saveItem({ id: newId('i'), session: s.id, turn: r.turn, ts: Date.now(), type: 'user', text, from: 'owner' });
      return choice === 'approve' ? { approved: true } : { approved: false, ...(text ? { text } : {}) };
    }
    const given = item.data?.answers as Record<string, string> | undefined;
    const one = single?.options[/^o\d+$/.test(choice) ? Number(choice.slice(1)) : -1];
    if (given || one) return { answers: given ?? { [single!.question]: one!.label } };
    return { refused: 'The owner chose not to answer. Decide yourself, or go on with what does not depend on it.' };
  }

  /** The owner's answer in full: texts, several questions, or a word on the plan. */
  function answerAsk(id: string, p: Record<string, Json>) {
    const item = store.attention.get(id);
    const ask = item && agentAskOf(item);
    if (!item || !ask) throw new ActionError('This question is no longer open.');
    const text = typeof p.text === 'string' ? p.text.trim().slice(0, 20_000) : '';
    if (ask.type === 'plan') {
      if (p.option !== 'approve' && p.option !== 'keep') throw new ActionError('Say whether the plan is approved: option "approve" or "keep".');
      store.resolveAttention(id, p.option, text ? { text } : undefined);
      return;
    }
    const given = p.answers && typeof p.answers === 'object' && !Array.isArray(p.answers) ? p.answers : {};
    const answers: Record<string, Json> = {};
    for (const q of ask.questions) {
      const a = given[q.question];
      if (typeof a !== 'string' || !a.trim()) throw new ActionError(`"${q.question}" has no answer yet.`);
      answers[q.question] = a.trim().slice(0, 4000);
    }
    store.resolveAttention(id, 'answered', { answers });
  }

  /** what runs reported about their commands, skills and MCP servers since the server started */
  const extras = new Map<string, RunExtras>();
  async function extrasOf(id: string): Promise<RunExtras & { live: boolean }> {
    const s = store.sessions.get(id);
    if (!s) throw new ActionError(`Session ${id} does not exist.`);
    const handle = running.get(id)?.handle;
    const now = await handle?.extras?.().catch(() => undefined);
    if (now) extras.set(id, now);
    // a run that has ended has what the last one in the same folder had
    const near = extras.get(id) ?? [...store.sessions.values()].filter((x) => x.provider === s.provider && x.cwd === s.cwd && extras.has(x.id)).map((x) => extras.get(x.id)!).sort((a, b) => b.at - a.at)[0];
    return { ...(near ?? { commands: [], servers: [], at: 0 }), live: !!now };
  }

  /** Shorten the context: the agent program's own command, between two turns. */
  async function compact(id: string) {
    const s = store.sessions.get(id);
    if (!s) throw new ActionError(`Session ${id} does not exist.`);
    if (!s.controllable || !providers.get(s.provider)?.options?.compact) throw new ActionError(`The context of this run cannot be compacted from here${s.controllable ? `; ${providers.get(s.provider)?.name ?? s.provider} does it by itself` : ''}.`);
    if (LIVE.has(s.state)) throw new ActionError('This run is still working. Compact its context when its turn is over, or interrupt it first.');
    await send(id, '/compact', 'owner');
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
    if (by !== 'owner') throw new ActionError(`Project "${ref}" is not a registered project. Atlas can start agents only in registered projects (see project.list); the owner can start one in any folder.`);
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

  /** what the owner allowed "for this session": kept while the server runs, so a follow-up does not ask again */
  const granted = new Map<string, Set<string>>();

  /** Whether this run may be given a free hand, and what that covers. */
  function freeOffer(s: Pick<Session, 'project' | 'cwd' | 'provider' | 'model'>, run?: Session): FreeOffer {
    const none = { copy: false, allow: [], ask: [], never: [] };
    const offer = ctx.use('policy')?.freeHand;
    if (!offer) return { ok: false, reason: 'The harness module is not loaded, so nothing says what an Autonomous Loop covers.', ...none };
    return offer({ path: s.cwd, project: s.project, provider: s.provider, model: s.model, session: run });
  }

  /** Give a run a free hand, change what it covers, or take it back. Only ever on the owner's word. */
  function setFree(s: Session, on: boolean, action?: string) {
    if (on) {
      if (!s.controllable) throw new ActionError('This session was started elsewhere; AtlasOS does not decide what it may do.');
      if (ctx.use('policy')?.mandateOf(s.id)) throw new ActionError('This run works under a mandate, which already lets it work without asking.');
      const offer = freeOffer(s);
      if (!offer.ok) throw new ActionError(offer.reason ?? 'An Autonomous Loop is not possible here.');
      if (offer.copy) throw new ActionError('In AtlasOS itself an Autonomous Loop works in a copy, and a run cannot move there. Start the task again as an Autonomous Loop, or let it work in the folder (Settings → Rules).');
    }
    const label = action ? [...FREE_ACTIONS, ...RUN_ACTIONS].find((a) => a.id === action)?.label : undefined;
    if (!on) delete s.free;
    else s.free = { since: s.free?.since ?? Date.now(), rules: { ...s.free?.rules, ...(action ? { [action]: 'allow' as const } : {}) } };
    const r = running.get(s.id);
    const text = !on ? 'You ended the Autonomous Loop: the agent asks before each change again.' : label ? `Allowed for this run: ${label}.` : 'You started the Autonomous Loop: the agent works on without asking for each step.';
    store.saveItem({ id: newId('i'), session: s.id, turn: r?.turn ?? store.items(s.id).reduce((m, i) => Math.max(m, i.turn), 0), ts: Date.now(), type: 'system', text });
    save(s);
    store.emit(on ? 'agent.freed' : 'agent.unfreed', { thing: thingId(s), to: s.project, text: `${s.title}: ${text}`, data: { session: s.id, ...(action ? { action } : {}) } });
    for (const go of [...(r?.again.values() ?? [])]) go();
  }

  async function permit(s: Session, r: Running, tool: ToolRequest, cwd: string): Promise<{ allow: boolean; reason?: string }> {
    // subagents in the background may still ask when the run is paused already
    if (r.hold || s.paused?.why === 'owner') return { allow: false, reason: 'Not run: the owner pauses this run. Stop here; you hear from the owner when it goes on.' };
    if (s.paused || atLimit(s)) return { allow: false, reason: 'Not run: AtlasOS pauses this run, a limit is reached. Stop here; the owner decides whether it goes on.' };
    const no = s.plan ? planRefuses(tool, cwd) : undefined;
    if (no) return { allow: false, reason: no };
    const policy = ctx.use('policy');
    const verdict = policy
      ? policy.decide({ session: planned(s, tool), tool, cwd, mandate: policy.mandateOf(s.id) })
      : { decision: tool.kind === 'read' ? ('allow' as const) : ('ask' as const), reason: 'no policy loaded' };
    if (verdict.decision === 'allow') return { allow: true };
    if (verdict.decision === 'deny') return { allow: false, reason: verdict.reason };
    if (s.plan && planNeeds(tool)) return { allow: true };
    // "for this session" covers one kind of ordinary step (project edits, work commands, reads outside, one named tool);
    // a write outside the project, a protected file or the owner's own decisions are asked every time
    const scopes = ('scopes' in verdict && verdict.scopes) || [];
    const forSession = scopes.length > 0;
    if (forSession && scopes.every((x) => r.allowed.has(x))) return { allow: true };
    // a run without a free hand can be given one from any of its questions; one that has it can be allowed one more kind of action
    const kind = s.free && verdict.action ? [...FREE_ACTIONS, ...RUN_ACTIONS].find((a) => a.id === verdict.action) : undefined;
    const offer = !s.free && !policy?.mandateOf(s.id) ? freeOffer(s) : undefined;
    // only where it answers this very question: beside "edit outside the project" it would promise too much
    const freeable = !!offer?.ok && !offer.copy
      && policy!.decide({ session: { ...s, free: { since: Date.now() } }, tool, cwd, mandate: undefined }).decision === 'allow';

    const what = tool.command ?? tool.files?.join(', ') ?? JSON.stringify(tool.input).slice(0, 300);
    const { item, answer } = store.ask({
      kind: 'permission', session: s.id, thing: s.project,
      title: `${s.title}: ${tool.name}`,
      detail: tool.command ? verdict.reason : `${what}\n\n${verdict.reason}`,
      options: [
        { id: 'allow', label: 'Allow', style: 'primary' },
        ...(kind ? [{ id: `free:${kind.id}`, label: `Allow for this run: ${kind.label}` }] : []),
        ...(forSession ? [{ id: 'always', label: 'Allow for this session' }] : []),
        ...(freeable ? [{ id: 'free', label: 'Autonomous Loop' }] : []),
        { id: 'deny', label: 'Deny', style: 'danger' as const },
      ],
      data: { tool: tool.name, kind: tool.kind, input: tool.input, cwd, ...(tool.command ? { command: tool.command } : {}) },
    });
    r.open.add(item.id);
    const before = s.state, doing = s.step;
    const asks = `waits for approval: ${actOf({ name: tool.name, input: tool.command ? { command: tool.command } : tool.input, files: tool.files, cwd }).text}`;
    s.state = 'waiting';
    s.step = asks;
    save(s);
    const choice = await Promise.race([answer, new Promise<string>((res) => r.again.set(item.id, () => res('again')))]);
    r.again.delete(item.id);
    r.open.delete(item.id);
    if (LIVE.has(s.state)) { s.state = before === 'waiting' ? 'running' : before; if (s.step === asks) s.step = doing; save(s); }
    if (choice === 'again') {
      store.withdrawAttention(item.id);
      return r.abort.signal.aborted ? { allow: false, reason: 'The session ended.' } : permit(s, r, tool, cwd);
    }
    if (choice === 'free' || (kind && choice === `free:${kind.id}`)) {
      setFree(s, true, choice === 'free' ? undefined : kind!.id);
      // a free hand does not cover everything: this very step may still have to be asked for
      return choice === 'free' ? permit(s, r, tool, cwd) : { allow: true };
    }
    if (choice === 'always' && forSession) for (const x of scopes) r.allowed.add(x);
    if (choice === 'allow' || choice === 'always') return { allow: true };
    return { allow: false, reason: choice === 'withdrawn' ? 'The session ended.' : 'The owner denied this.' };
  }

  function finish(s: Session, state: Session['state'], note?: string) {
    if (erased.has(s.id)) return;
    const r = running.get(s.id);
    if (r) for (const id of r.open) store.withdrawAttention(id);
    running.delete(s.id);
    const worked = LIVE.has(s.state);
    if (worked) s.state = state;
    if (note) s.step = note;
    activity.close(s.id, s.state !== 'failed');
    save(s);
    if (worked && r) turnOver(s, r);
    store.emit('agent.finished', { thing: thingId(s), to: s.project, text: `${s.title}: ${s.state}`, data: { session: s.id, state: s.state } });
  }

  /** Atlas may steer an agent only where it may start one, and never one working under the owner's mandate:
   *  the mandate lets it work without asking, for the owner's task. */
  function refuseSteering(s: Session, by: Author) {
    if (by === 'owner') return;
    if (ctx.use('policy')?.mandateOf(s.id)) {
      throw new ActionError(`"${s.title}" works under a mandate the owner granted; only the owner can give it new instructions. Tell the owner what it should do.`);
    }
    refuseOnRequest(rootOf(s), 'instruct an agent there');
  }

  /** a loop Atlas started on the owner's standing choice: Atlas may also tell it what to do next */
  const standing = (s: Session) => !!s.free && s.startedBy === 'core' && !!ctx.use('policy')?.startsFree?.();

  /** what a run was asked, in one line for lists; nothing where only files were sent */
  const brief = (text: string) => text.split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 70);

  const fileNames = (files: Attachment[] = []) => files.map((f) => f.name).join(', ');

  /** A free hand was given for the owner's task: another task for it needs the owner's yes, whatever Atlas may do otherwise. */
  async function steerFree(id: string, text: string, caller: Caller, files: Attachment[] = []) {
    const s = store.sessions.get(id);
    if (!s || caller.kind === 'owner' || caller.kind === 'system') return;
    refuseSteering(s, authorOf(caller.kind)); // before the owner is asked about something that is refused anyway
    refusePaused(s, authorOf(caller.kind));
    const loop = s.free && !(standing(s) && caller.kind === 'core');
    // a new task of Atlas's for an agent that asks each step: the owner says once how freely it works on this one
    if (!s.free && caller.kind === 'core' && ctx.use('policy')?.asksHow?.()) {
      const offer = freeOffer(s);
      if (offer.ok && !offer.copy) {
        const { item, answer } = store.ask({
          kind: 'permission', level: 1, thing: s.project, expiresAt: Date.now() + START_ASK_MS,
          title: `Atlas has a new task for ${s.title}`,
          detail: [
            ...(ctx.actions.coreLevel('agent.send') === 'yes' && caller.ask ? [WEB_WHY] : []),
            `Task: ${text}`,
            ...(files.length ? [`Attached: ${fileNames(files)}`] : []),
            `As an Autonomous Loop it does without asking: ${inWords(offer.allow, 9) || 'nothing'}.\nIt still asks before: ${inWords(offer.ask, 5) || 'nothing'}. And before anything outside the project.`,
            'Atlas waits 5 minutes for your answer.',
          ].join('\n\n'),
          options: [
            { id: 'free', label: 'Autonomous Loop', style: 'primary' },
            { id: 'steps', label: 'Ask each step' },
            { id: 'deny', label: 'Deny', style: 'danger' },
          ],
          data: { coreRequest: true, action: 'agent.send', params: { session: id, text, ...(files.length ? { attachments: fileNames(files) } : {}) } },
        });
        const timer = setTimeout(() => store.withdrawAttention(item.id), START_ASK_MS);
        const choice = await answer;
        clearTimeout(timer);
        if (choice !== 'free' && choice !== 'steps') throw new ActionError(choice === 'deny' ? 'The owner said no to this instruction.' : 'The owner did not answer whether this agent may get the task. Tell the owner it is still open to ask again.');
        if (choice === 'free') setFree(s, true);
        return;
      }
    }
    if (!loop && !caller.ask) return;
    if (caller.kind !== 'core') throw new ActionError(`"${s.title}" works in an Autonomous Loop the owner started; only the owner can give it new instructions.`);
    await ctx.actions.confirm('agent.send', `Send an instruction to "${s.title}"${loop ? ', which works in an Autonomous Loop' : ''}`, { session: id, text, ...(files.length ? { attachments: fileNames(files) } : {}) },
      loop ? 'New instructions for an Autonomous Loop always need your yes.' : ctx.actions.coreLevel('agent.send') === 'yes' ? WEB_WHY : undefined);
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

  /** plan: work on a plan first (true), or no longer (false); left out: as it is */
  async function send(id: string, text: string, by: Author, files: Attachment[] = [], plan?: boolean) {
    const s = store.sessions.get(id);
    if (!s) throw new ActionError(`Session ${id} does not exist.`);
    refuseSteering(s, by);
    if (plan && !providers.get(s.provider)?.options?.plan) throw new ActionError(`${providers.get(s.provider)?.name ?? s.provider} cannot work on a plan first.`);
    if (plan && ctx.use('policy')?.mandateOf(id)) throw new ActionError('This run works under a mandate, where nobody approves a plan.');
    const marked = markFrom(by, text);
    const r = running.get(id);
    if (!r?.handle) {
      // not live any more: continue it as a resumed session
      if (!s.controllable && !s.nativeId) throw new ActionError('This session was started elsewhere and can only be watched.');
      await runtime.dispatch({ provider: s.provider, project: s.project ?? s.cwd, task: marked || 'See the attached files.', resume: id, said: text, files, ...(plan !== undefined ? { plan } : {}) } as Dispatch, by);
      return;
    }
    if (s.paused && LIVE.has(s.state)) throw new ActionError('This run is just being paused. Try again in a moment.');
    // what the owner writes while the agent waits for a word on its plan, or on one question, is that word
    const asked = by === 'owner' && !files.length && text.trim() ? [...r.open].map((x) => store.attention.get(x)).find((a) => a && agentAskOf(a)) : undefined;
    const ask = asked && agentAskOf(asked);
    if (ask?.type === 'plan') return void store.resolveAttention(asked!.id, 'keep', { text: text.trim() });
    if (ask?.type === 'questions' && ask.questions.length === 1) return void store.resolveAttention(asked!.id, 'answered', { answers: { [ask.questions[0].question]: text.trim() } });
    const provider = providers.get(s.provider);
    const pack1 = files.length && provider ? await pack(provider, s.model, files) : undefined;
    renew(s, by);
    if (plan !== undefined && plan !== !!s.plan) {
      // refused before the program hears of it, and allowed only after
      if (plan) s.plan = true;
      try { await r.handle.setPlan?.(plan); } catch (e) { if (plan) delete s.plan; throw new ActionError(`${provider?.name ?? s.provider} did not change to planning: ${(e as Error).message}`); }
      if (!plan) delete s.plan;
    }
    store.clear(turnKey(id));
    if (pack1) ctx.use('attachments')!.use(files, `session:${id}`);
    r.turn += 1;
    r.since = Date.now();
    store.saveItem({ id: newId('i'), session: id, turn: r.turn, ts: Date.now(), type: 'user', text, from: by, ...(pack1 ? { attachments: pack1.attachments } : {}) });
    s.state = 'running';
    if (by !== 'system' && text !== '/compact') s.asked = brief(text) ?? s.asked;
    save(s);
    await r.handle.send([marked, pack1?.text].filter(Boolean).join('\n\n'), pack1?.images);
  }

  /** Where and with what a run starts: every check of a dispatch, without starting anything. */
  async function settle(req: Dispatch, by: Author) {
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
    if (req.plan && !provider.options?.plan) throw new ActionError(`${provider.name} cannot work on a plan first.`);
    if (req.plan && req.mandate) throw new ActionError('Choose one: a plan you approve, or a mandate, which works without asking.');
    // a follow-up stays on the session's model unless that one is gone
    const model =req.model ?? (prev?.model && !provider.refuseModel?.(prev.model) ? prev.model : undefined) ?? (mine?.model && !provider.refuseModel?.(mine.model) ? mine.model : undefined);
    return { prev, thing, cwd, provider, effort, think, model };
  }

  /** changes in the folder that are not committed; undefined where git does not say so soon */
  const uncommitted = (cwd: string) => new Promise<number | undefined>((res) => {
    execFile(ctx.config.value.git || 'git', ['status', '--porcelain'], { cwd, windowsHide: true, timeout: 5000, maxBuffer: 8 * 1024 * 1024 },
      (err, out) => res(err ? undefined : String(out).split('\n').filter(Boolean).length));
  });

  /** AtlasOS's own code: a copy on its own branch, checked by the server and merged only when the owner accepts it. */
  async function asProposal(plan: Awaited<ReturnType<typeof settle>>, req: Dispatch, by: Author) {
    if (req.files?.length) throw new ActionError('Attached files cannot go along into a copy of AtlasOS yet. Start the task without them, or let it ask before each step.');
    if (req.plan) throw new ActionError('In a copy of AtlasOS the agent works without asking, so nobody approves a plan. Start it with "Ask each step".');
    const line = req.task.split('\n').map((l) => l.replace(/^[#*\s-]+/, '').trim()).find((l) => l.length > 7) ?? req.task;
    const title = line.length > 90 ? `${line.slice(0, 89)}…` : line;
    const caller: Caller = { kind: by === 'core' ? 'core' : 'owner' };
    const add = (name: string) => ctx.call('proposal.add', { title: name, text: req.task, kind: 'improvement' }, caller) as Promise<{ id: string }>;
    const { id } = await add(title).catch((e) => { if (/already exists/.test((e as Error).message)) return add(`${title} (${newId('n').slice(2, 6)})`); throw e; });
    const built = (await ctx.call('proposal.build', {
      id, provider: plan.provider.id, minutes: 240, turns: 300, ...(plan.model ? { model: plan.model } : {}), ...(plan.effort ? { effort: plan.effort } : {}),
    }, { kind: 'owner' })) as { session?: string };
    const s = built.session ? store.sessions.get(built.session) : undefined;
    if (!s) throw new ActionError('The copy of AtlasOS was made, but no run started in it. See Proposals.');
    if (by === 'core') { sender.set(s.id, 'core:atlas'); showOnMap(s); }
    return { session: s, proposal: id };
  }

  /** Agents in a project that have nothing to do, the one used last first. */
  const idleIn = (project?: string) => (project ? [...store.sessions.values()].filter((s) => s.project === project && isFree(s) && !activity.working(s.id) && !ctx.use('policy')?.mandateOf(s.id)).sort((a, b) => b.updatedAt - a.updatedAt) : []);

  /** A free agent in the project can take Atlas's task instead of a new one. The owner decides; without an answer a new one starts,
   *  as the owner's standing yes to "start agents" says. Returns the agent that took the task. */
  async function reuse(req: Dispatch, by: Author): Promise<Session | undefined> {
    const plan = await settle(req, by).catch(() => undefined);
    const idle = plan && idleIn(plan.thing?.id).find((s) => !req.provider || req.provider === 'auto' || s.provider === req.provider);
    if (!plan || !idle) return undefined;
    const name = plan.thing?.name ?? basename(plan.cwd);
    const { item, answer } = store.ask({
      kind: 'permission', level: 1, thing: plan.thing?.id, expiresAt: Date.now() + REUSE_ASK_MS,
      title: `Atlas has a task for ${name}: ${idle.title} is free`,
      detail: [
        `Task: ${req.task}`,
        `${idle.title} has nothing to do and knows ${name}. Its last task: ${idle.asked ?? idle.task ?? 'not recorded'}.`,
        `It can go on with this task, or a new ${plan.provider.name} agent starts without what ${idle.title} knows.`,
        'Without an answer a new agent starts in 2 minutes.',
      ].join('\n\n'),
      options: [
        { id: `use:${idle.id}`, label: `Give it to ${idle.title}`, style: 'primary' },
        { id: 'new', label: 'New agent' },
        { id: 'deny', label: 'Start nothing', style: 'danger' },
      ],
      data: { coreRequest: true, action: 'agent.dispatch', params: { project: plan.thing?.id ?? plan.cwd, provider: plan.provider.id, task: req.task } },
    });
    const timer = setTimeout(() => store.withdrawAttention(item.id), REUSE_ASK_MS);
    const choice = await answer;
    clearTimeout(timer);
    if (choice === 'deny') throw new ActionError('The owner said no to starting an agent for this task.');
    if (choice !== `use:${idle.id}`) return undefined;
    // the answer can take a while: by now it may be at work, closed or gone
    const s = store.sessions.get(idle.id);
    if (!s || !isFree(s) || activity.working(s.id)) return undefined;
    await send(s.id, req.task, by, req.files ?? [], req.plan);
    return store.sessions.get(s.id) ?? s;
  }

  /** Atlas names models from memory; one that is not offered is replaced before anything is asked or started. */
  async function fitted(req: Dispatch, by: Author): Promise<{ req: Dispatch; note?: string }> {
    if (!req.model || by === 'owner') return { req };
    const { provider } = await settle(req, by);
    const fit = await fitModel(ctx.use, provider.id, req.model);
    return { req: { ...req, provider: provider.id, model: fit.model }, note: fit.note };
  }

  /** Start a run for the owner or for Atlas. Atlas's wish is put to the owner first, who also decides about a free hand. */
  async function begin(req: Dispatch, by: Author, opts: { ask?: boolean; free?: boolean; atlas?: boolean }): Promise<{ session: Session; proposal?: string; reused?: boolean; steps?: string }> {
    // the owner's standing choice for what Atlas starts (Settings → Rules)
    const preset = !!opts.atlas && !req.mandate && !!ctx.use('policy')?.startsFree?.();
    // no standing choice: the owner says once per task how freely the agent works, also where Atlas may start agents without asking
    const how = !!opts.atlas && !req.mandate && !!ctx.use('policy')?.asksHow?.();
    opts = { ...opts, ask: opts.ask || how };
    // Atlas may start agents without asking, but an agent that already knows the project is free: the owner chooses
    if (!opts.ask && opts.atlas && !req.mandate) {
      const used = await reuse(req, by);
      if (used) return { session: used, reused: true };
    }
    if (!opts.ask && !opts.free && !preset) return { session: await runtime.dispatch(req, by) };
    if (opts.free && req.mandate) throw new ActionError('Choose one: an Autonomous Loop in the folder, or a mandate in a worktree.');
    const plan = await settle(req, by);
    const { provider } = plan;
    const name = plan.thing?.name ?? basename(plan.cwd);
    const files = req.files ?? [];
    if (files.length) await pack(provider, plan.model, files); // what the agent cannot take is said before the owner is asked
    const could = freeOffer({ project: plan.thing?.id, cwd: plan.cwd, provider: provider.id, model: plan.model });
    const offer = could.ok && could.copy && files.length ? { ...could, ok: false, reason: 'attached files cannot go along into a copy of AtlasOS yet.' } : could;
    let free = !!opts.free || (preset && offer.ok);
    if (opts.ask) {
      const model = plan.model ?? (ctx.config.value.providers as unknown as Record<string, { model?: string } | undefined>)[provider.id]?.model;
      // "always" would skip the very question the owner wants once per task
      const always = !how && ctx.actions.offersAlways('agent.dispatch');
      const open = offer.ok ? await uncommitted(plan.cwd) : undefined;
      const loopFirst = (preset || how) && offer.ok;
      const idle = opts.atlas && !req.mandate ? idleIn(plan.thing?.id).find((s) => (!req.provider || req.provider === 'auto' || s.provider === req.provider)) : undefined;
      // with the question about how freely it works, the free agent can be given that choice too
      const idleOffer = idle && how && !idle.free ? freeOffer(idle) : undefined;
      const idleLoop = !!idleOffer?.ok && !idleOffer.copy;
      const { item, answer } = store.ask({
        kind: 'permission', level: 1, thing: plan.thing?.id, expiresAt: Date.now() + START_ASK_MS,
        title: `Atlas wants to start ${provider.name} in ${name}`,
        detail: [
          ...(ctx.actions.coreLevel('agent.dispatch') === 'yes' ? [WEB_WHY] : []),
          `Model: ${model || 'the default'}${plan.effort ? `, effort ${plan.effort}` : ''}\nFolder: ${plan.cwd}`,
          `Task: ${req.task}`,
          ...(files.length ? [`Attached: ${fileNames(files)}`] : []),
          offer.ok
            ? [
                loopFirst ? `"Ask each step" starts it so that it asks you before each step.${always ? ' "Always allow" starts it as an Autonomous Loop, as your rules say, and Atlas no longer asks you before it starts an agent.' : ''}`
                  : `"Allow" starts it so that it asks you before each step.${always ? ' "Always allow" does too, and Atlas no longer asks you before it starts an agent.' : ''}`,
                `As an Autonomous Loop it does without asking: ${inWords(offer.allow, 9) || 'nothing'}.`,
                `It still asks before: ${inWords(offer.ask, 5) || 'nothing'}. And before anything outside the project.`,
                ...(offer.never.length ? [`Not at all: ${inWords(offer.never, 9)}.`] : []),
                ...(offer.copy ? ['This is AtlasOS itself: it then works in a copy, does not stop to ask, never pushes, and the result comes to you under Proposals.'] : []),
                ...(open ? [offer.copy ? `${open} uncommitted change${open === 1 ? ' is' : 's are'} not in that copy. Commit first if the agent should build on them.` : `The folder has ${open} uncommitted change${open === 1 ? '' : 's'}. Commit first if you want to be able to go back.`] : []),
              ].join('\n')
            : `No Autonomous Loop here: ${offer.reason}`,
          ...(idle ? [`${idle.title} has nothing to do and knows ${name}. Its last task: ${idle.asked ?? idle.task ?? 'not recorded'}. It can take this one instead of a new agent${idleLoop ? ', as an Autonomous Loop or asking each step' : ''}.`] : []),
          'Atlas waits 5 minutes for your answer.',
        ].join('\n\n'),
        options: [
          ...(loopFirst ? [{ id: 'free', label: offer.copy ? 'Autonomous Loop in a copy' : 'Autonomous Loop', style: 'primary' as const }] : [{ id: 'steps', label: 'Allow', style: 'primary' as const }]),
          // how freely it works comes before who does it: the card shows only the first ones
          ...(loopFirst ? [{ id: 'steps', label: 'Ask each step' }] : []),
          ...(idle && idleLoop ? [{ id: `usefree:${idle.id}`, label: `Give it to ${idle.title}, Autonomous Loop` }, { id: `use:${idle.id}`, label: `Give it to ${idle.title}, ask each step` }] : idle ? [{ id: `use:${idle.id}`, label: `Give it to ${idle.title}` }] : []),
          ...(offer.ok && !loopFirst ? [{ id: 'free', label: offer.copy ? 'Autonomous Loop in a copy' : 'Autonomous Loop' }] : []),
          ...(always ? [{ id: 'always', label: 'Always allow' }] : []),
          { id: 'deny', label: 'Deny', style: 'danger' as const },
        ],
        data: { coreRequest: true, action: 'agent.dispatch', params: { project: plan.thing?.id ?? plan.cwd, provider: provider.id, ...(model ? { model } : {}), task: req.task, ...(files.length ? { attachments: fileNames(files) } : {}) } },
      });
      const timer = setTimeout(() => store.withdrawAttention(item.id), START_ASK_MS);
      const choice = await answer;
      clearTimeout(timer);
      if (idle && (choice === `use:${idle.id}` || choice === `usefree:${idle.id}`)) {
        // the answer can take minutes: by now it may be at work, closed or gone
        const s = store.sessions.get(idle.id);
        if (!s || !isFree(s)) throw new ActionError(`"${idle.title}" is not free any more. Ask the owner again whether to start a new agent.`);
        // the owner's choice for this task: a loop it had from an earlier task stays, "ask each step" is said only where it was offered
        if (choice.startsWith('usefree:') && !s.free) setFree(s, true);
        await send(s.id, req.task, by, files, req.plan);
        return { session: store.sessions.get(s.id) ?? s, reused: true };
      }
      if (choice === 'always') ctx.actions.always('agent.dispatch');
      else if (choice !== 'steps' && choice !== 'free') throw new ActionError(choice === 'deny' ? 'The owner said no to starting this agent.' : 'The owner did not answer whether this agent may start. Tell the owner it is still open to ask again.');
      free = choice === 'free' || (choice === 'always' && loopFirst);
    }
    if (free && !offer.ok) throw new ActionError(offer.reason ?? 'An Autonomous Loop is not possible here.');
    if (free && offer.copy) return asProposal(plan, req, by);
    // exactly what the owner saw
    return { session: await runtime.dispatch({ ...req, project: plan.thing?.id ?? plan.cwd, provider: provider.id, model: plan.model, effort: plan.effort, think: plan.think, ...(free ? { free: true } : {}) } as Dispatch, by), ...(preset && !offer.ok ? { steps: offer.reason } : {}) };
  }

  const runtime: AgentRuntime = {
    registerProvider(p) {
      providers.set(p.id, p);
      ctx.log.info(`provider ${p.id} registered`);
    },
    providers: () => [...providers.values()],

    async dispatch(req: Dispatch, by) {
      const { prev, thing, cwd, provider, effort, think, model } = await settle(req, by);
      const files = req.files?.length ? await pack(provider, model, req.files) : undefined;
      const now = Date.now();
      if (prev) renew(prev, by);
      const s: Session = prev
        ? { ...prev, closed: undefined, kept: undefined, ...(by !== 'system' ? { asked: brief(req.said ?? req.task) ?? prev.asked } : {}), state: 'starting', controllable: true, ...(effort ? { effort } : {}), ...(think !== undefined ? { think } : {}), updatedAt: now }
        : {
            id: newId('s'), provider: provider.id, project: thing?.id, cwd, state: 'starting', controllable: true, startedBy: by,
            ...(effort ? { effort } : {}), ...(think !== undefined ? { think } : {}),
            ...(req.takeover ? { continues: req.takeover.from.id } : {}),
            title: agentName(store.sessions.values()), task: (req.takeover ? req.takeover.from.task ?? req.takeover.from.title : req.task.split('\n')[0]).slice(0, 70) || basename(cwd), model, startedAt: now, updatedAt: now,
            ...(req.free ? { free: { since: now } } : {}), ...(req.limits ? { limits: req.limits } : {}), portion: newPortion({}),
          };
      if (req.plan) s.plan = true;
      else if (req.plan === false) delete s.plan;
      if (files) ctx.use('attachments')!.use(req.files!, `session:${s.id}`);
      if (prev) store.clear(turnKey(prev.id));
      const r: Running = { abort: new AbortController(), allowed: granted.get(s.id) ?? granted.set(s.id, new Set()).get(s.id)!, open: new Set(), again: new Map(), turn: 0, since: now, busy: new Set(), counted: now };
      running.set(s.id, r);
      if (req.parent && !prev) sender.set(s.id, `agent:${req.parent}`);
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
          if (erased.has(s.id)) return item;
          store.saveItem(item);
          say(item);
          if (item.tool) {
            if (item.tool.status === 'running') r.busy.add(item.id);
            if (s.portion) s.portion.steps += 1;
            const act = activity.call(s.id, { id: item.id, parentItem: item.parentItem, ...item.tool, cwd: run.cwd });
            // a subagent's tools show on the map, but the session's step stays with its own work
            if (act && !item.parentItem) { s.step = act.text; showOnMap(s); }
          }
          return item;
        },
        update: (item) => {
          if (erased.has(s.id)) return;
          store.saveItem(item);
          say(item);
          if (item.tool) {
            activity.result(s.id, item.id, item.tool.status, item.tool.output);
            if (item.tool.status !== 'running') { r.busy.delete(item.id); watchLimit(s, r); }
          }
        },
        patch: (fields) => {
          const worked = LIVE.has(s.state);
          Object.assign(s, fields);
          // what a mandate cannot go on with ends as a failure: its time does not wait
          if (fields.paused && ctx.use('policy')?.mandateOf(s.id)) { delete s.paused; s.state = 'failed'; }
          if (s.paused && !LIVE.has(s.state) && worked) { s.state = 'idle'; s.step = pauseStep(s.paused, runLimits(s)); }
          if (!LIVE.has(s.state)) { delete r.hold; delete r.due; } // done before it had to pause
          save(s);
          if (worked && !LIVE.has(s.state)) turnOver(s, r);
          else if (fields.usage) watchLimit(s, r);
        },
        permit: (tool) => permit(s, r, tool, run.cwd),
        consult: (ask) => consult(s, r, ask),
        extras: (x) => { extras.set(s.id, x); },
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
      if (s.closed && s.updatedAt > s.closed + 10_000) delete s.closed; // it goes on elsewhere
      if (!old && store.removedSince([s.id, s.nativeId], s.updatedAt)) return s;
      save(s, s.updatedAt);
      return s;
    },

    observeItem(item) {
      // deleted by the owner while its transcript is still followed
      if (store.sessions.has(item.session)) store.saveItem(item);
    },
  };

  /** Delete a run with its steps and pictures. Its task report and what it changed stay. */
  async function erase(id: string) {
    const s = store.sessions.get(id);
    if (!s) throw new ActionError(`Session ${id} does not exist.`);
    if (LIVE.has(s.state)) throw new ActionError(s.controllable ? 'This run is still working. End it first.' : 'This run is still working. It can be deleted once it has ended.');
    await runtime.stop(id); // one that waits for a follow-up
    erased.add(id);
    store.clear(turnKey(id));
    offMap(id);
    store.removeSession(id);
  }

  /** The owner is done with a run: it ends, leaves the map and stands apart in the list. Or it is kept for further work. */
  async function close(id: string, on: boolean) {
    const s = store.sessions.get(id);
    if (!s) throw new ActionError(`Session ${id} does not exist.`);
    const at = s.updatedAt;
    if (on) {
      if (LIVE.has(s.state)) throw new ActionError('This run is still working. End it first.');
      await runtime.stop(id); // one that waits for a follow-up
      s.closed = Date.now();
      delete s.kept;
      delete s.paused;
      store.clear(turnKey(id));
      store.clear(pauseKey(id));
      offMap(id);
    } else { delete s.closed; s.kept = Date.now(); }
    store.saveSession(s, at);
    return s;
  }

  /** Another model for a session of the same provider: from its next step where the provider can, else from the next turn. */
  async function setModel(id: string, want: string, think?: boolean, effort?: string) {
    const s = store.sessions.get(id);
    if (!s) throw new ActionError(`Session ${id} does not exist.`);
    if (!s.controllable) throw new ActionError('This session was started elsewhere; change its model there.');
    const provider = providers.get(s.provider);
    if (!provider) throw new ActionError(`Provider "${s.provider}" is not available.`);
    // only the switch for thinking: the model stays. Otherwise no name means the provider's default.
    const change = want !== (s.model ?? '') && !((think !== undefined || effort !== undefined) && !want);
    const harder = effort !== undefined && effort !== (s.effort ?? '');
    if (harder && effort && !provider.options?.effort?.includes(effort)) throw new ActionError(provider.options?.effort ? `${provider.name} knows these effort levels: ${provider.options.effort.join(', ')}.` : `${provider.name} has no effort setting.`);
    const no = change ? provider.refuseModel?.(want) : undefined;
    if (no) throw new ActionError(no);
    if (think !== undefined && !provider.options?.think) throw new ActionError(`${provider.name} has no switch for thinking.`);
    const r = running.get(id);
    if (change && r?.handle?.setModel) {
      try { await r.handle.setModel(want); } catch (e) { throw new ActionError(`${provider.name} did not accept the model: ${(e as Error).message}`); }
    }
    if (change) { s.model = want || undefined; if (r?.run) r.run.model = s.model; }
    if (think !== undefined) { s.think = think; if (r?.run) r.run.think = think; }
    if (harder) {
      if (r?.handle?.setEffort) {
        try { await r.handle.setEffort(effort || undefined); } catch (e) { throw new ActionError(`${provider.name} did not accept the effort: ${(e as Error).message}`); }
      }
      s.effort = effort || undefined;
      if (r?.run) r.run.effort = s.effort;
    }
    const said = [change ? `Model changed to ${want || 'the default'}.` : '', harder ? `Effort changed to ${effort || 'the default'}.` : '', think === undefined ? '' : `Thinking switched ${think ? 'on' : 'off'}.`].filter(Boolean).join(' ');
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
      if (!s || !onMap(s)) offMap(String(t.attrs.session));
    }
  }, 60_000);
  ctx.onStop(async () => {
    clearInterval(sweep);
    clearInterval(watch);
    await Promise.all([...running.keys()].map((id) => runtime.stop(id)));
    calm.stop();
    activity.stop();
  });
  const showAll = () => { for (const s of store.sessions.values()) calm.ask(s.id, true); };
  showAll();
  store.on('project.', showAll);
  store.on('mandate.', showAll);

  /** After a restart nobody listens to the buttons of the questions about paused runs any more: they are asked again. */
  const pausedAgain = () => { for (const s of store.sessions.values()) if (s.paused && !s.closed && [...store.attention.values()].some((a) => a.key === pauseKey(s.id))) offerGoOn(s); };

  return { runtime, erase, close, begin, fitted, settle, setFree, steerFree, freeOffer, sendAs: send, setModel, takeOver, showAll, pause, goOn, answerAsk, extrasOf, compact, pausedAgain, settled: (id: string) => { store.clear(turnKey(id)); store.clear(pauseKey(id)); const s = store.sessions.get(id); if (s?.paused) { delete s.paused; save(s); } } };
}

const refresh = new WeakMap<ModuleContext, () => void>();

export default defineModule({
  id: 'agents',
  name: 'Agents',
  description: 'Sessions, dispatch, steering and approvals for every agent provider.',
  order: 10,
  setup(ctx) {
    const { runtime, erase, close, begin, fitted, settle, setFree, steerFree, freeOffer, sendAs, setModel, takeOver, showAll, pause, goOn, answerAsk, extrasOf, compact, pausedAgain, settled } = create(ctx);
    ctx.provide('agents', runtime);
    refresh.set(ctx, showAll);
    pausedAgain();
    const { store } = ctx;
    const attachments = { type: 'array' as const, items: { type: 'string' as const }, description: 'files to hand on. Atlas: names of files the owner attached in this conversation, exactly as shown there' };
    const taken = (p: Record<string, Json>, caller: Caller) => {
      const service = ctx.use('attachments');
      if (!service && Array.isArray(p.attachments) && p.attachments.length) throw new ActionError('The attachments module is not loaded.');
      return service?.take(p.attachments, caller) ?? [];
    };
    const limitsFrom = (raw: Json | undefined) => { try { return readLimits(raw); } catch (e) { throw new ActionError((e as Error).message); } };
    const sessionParam = { session: { type: 'string' as const, description: 'session id from agent.list' } };
    /** where a run works, so whoever started it can say so: project, folder, and branch (a mandate's worktree) */
    const started = (s: Session) => {
      const project = s.project ? store.things.get(s.project) : undefined;
      // the harness's public mandate carries its branch, too
      const m = ctx.use('policy')?.mandateOf(s.id) as (Mandate & { branch?: string }) | undefined;
      const branch = m?.branch ?? m?.scope.branch ?? (typeof project?.attrs.branch === 'string' ? project.attrs.branch : undefined);
      return {
        session: s.id, agent: s.title, provider: s.provider, model: s.model ?? null, project: s.project ?? null, name: project?.name ?? basename(s.cwd), path: s.cwd,
        ...(branch ? { branch } : {}), ...(m?.worktree ? { worktree: m.worktree, mandate: m.id } : {}),
      };
    };

    ctx.action({
      name: 'agent.dispatch',
      description: 'Start a coding agent on a task inside one project. The owner sees the task and decides whether it starts and how freely it works; the call waits for that. Returns where it works: project name, folder (path) and git branch.',
      asks: true,
      asksItself: true,
      params: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'project id, slug, name or alias, exactly; a name that only resembles one is refused. The agent works in that project\'s folder. atlasos is only for work on AtlasOS itself, never a stand-in when no project fits' },
          provider: { type: 'string', description: 'which agent: claude, codex, local, or auto (the project\'s own default, else the first available)', enum: ['claude', 'codex', 'local', 'auto'] },
          task: { type: 'string', description: 'the task for the agent, in full sentences' },
          attachments,
          model: { type: 'string', description: 'leave it out unless the owner named a model; one that does not exist is replaced by the nearest available one' },
          effort: { type: 'string', description: 'claude, codex: how hard it works', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
          think: { type: 'boolean', description: 'local only: reason before each step' },
          free: { type: 'boolean', description: 'owner only: Autonomous Loop, the agent works in the project without asking for each step' },
          mandate: { type: 'object', description: 'optional mandate (owner only): { scope: { project, branch? }, minutes, budget: { kind, amount? } }' },
          plan: { type: 'boolean', description: 'claude only: the agent works out a plan first and changes nothing until the owner approves it' },
          limits: { type: 'object', description: 'owner only: where the run pauses, instead of the settings: { steps?, minutes?, costUsd?, tokens? }; 0: no limit' },
        },
        required: ['project'],
      },
      handler: async (p, caller) => {
        const files = taken(p, caller);
        const task = String(p.task ?? '').trim();
        if (!task && !files.length) throw new ActionError('"agent.dispatch" needs "task".');
        const { req, note: other } = await fitted({
          project: String(p.project), provider: String(p.provider ?? 'auto'), task: task || `See the attached files: ${files.map((f) => f.name).join(', ')}`, ...(task ? {} : { said: '' }), files, ...(caller.kind === 'agent' && caller.session ? { parent: caller.session } : {}),
          model: p.model ? String(p.model) : undefined, effort: p.effort ? String(p.effort) : undefined, think: typeof p.think === 'boolean' ? p.think : undefined, mandate: caller.kind === 'owner' ? (p.mandate as never) : undefined,
          ...(p.plan === true ? { plan: true } : {}), ...(caller.kind === 'owner' ? { limits: limitsFrom(p.limits) } : {}),
        } as Dispatch, authorOf(caller.kind));
        const { session: s, proposal, reused, steps } = await begin(req, authorOf(caller.kind), { ask: caller.ask, free: caller.kind === 'owner' && p.free === true, atlas: caller.kind === 'core' });
        store.ui({ c: 'focus', thing: `agent:${s.id}` });
        return { ...started(store.sessions.get(s.id) ?? s), ...(s.free ? { freeHand: true } : {}), ...(reused ? { note: `The owner gave the task to ${s.title}, which was free and knows the project, instead of a new agent.` } : {}), ...(steps ? { note: `It asks the owner for each step: ${steps}` } : {}), ...(proposal ? { proposal, note: 'It works in a copy of AtlasOS. When it is done, the result waits for the owner under Proposals.' } : {}), ...(other && !reused ? { modelNote: other } : {}) };
      },
    });
    ctx.action({
      name: 'agent.free',
      description: 'Let a run work as an Autonomous Loop (in its project, without asking for each step), or end that.',
      audience: 'owner',
      handover: false,
      params: { type: 'object', properties: { ...sessionParam, on: { type: 'boolean', description: 'true: give, false: take back' } }, required: ['session', 'on'] },
      handler: (p) => {
        const s = store.sessions.get(String(p.session));
        if (!s) throw new ActionError(`Session ${String(p.session)} does not exist.`);
        setFree(s, p.on === true);
        return s as unknown as Json;
      },
    });
    ctx.action({
      name: 'agent.freeHand',
      description: 'Whether a run in a project may work as an Autonomous Loop, and what it would then do without asking.',
      audience: 'owner',
      handover: false,
      params: { type: 'object', properties: { session: { type: 'string', description: 'a run, or leave it out and give project and provider' }, project: { type: 'string', description: 'project id' }, provider: { type: 'string', description: 'claude, codex, local or auto' }, model: { type: 'string', description: 'optional model name' } } },
      handler: async (p) => {
        if (p.session) {
          const s = store.sessions.get(String(p.session));
          if (!s) throw new ActionError(`Session ${String(p.session)} does not exist.`);
          return freeOffer(s, s) as unknown as Json;
        }
        if (!p.project) throw new ActionError('"agent.freeHand" needs "session" or "project".');
        // the same choices as a start, so that "auto" means here what it will mean then
        const plan = await settle({ project: String(p.project), provider: String(p.provider ?? 'auto'), task: '', model: p.model ? String(p.model) : undefined } as Dispatch, 'owner');
        return freeOffer({ project: plan.thing?.id, cwd: plan.cwd, provider: plan.provider.id, model: plan.model }) as unknown as Json;
      },
    });
    ctx.action({
      name: 'agent.send',
      asks: true,
      asksItself: true,
      description: 'Send a follow-up instruction to an agent session (resumes it if it has ended). Atlas cannot instruct a session that works under a mandate or in an "on request" place.',
      params: { type: 'object', properties: { ...sessionParam, text: { type: 'string', description: 'the instruction' }, attachments, plan: { type: 'boolean', description: 'claude only: true: work out a plan first, changing nothing until the owner approves it. false: no longer (owner only). Left out: as it is' } }, required: ['session'] },
      handler: async (p, caller) => {
        const files = taken(p, caller);
        const text = String(p.text ?? '');
        if (!text.trim() && !files.length) throw new ActionError('"agent.send" needs "text".');
        await steerFree(String(p.session), text, caller, files);
        // only the owner takes back that a plan needs their approval
        return sendAs(String(p.session), text, authorOf(caller.kind), files, p.plan === true || (p.plan === false && caller.kind === 'owner') ? p.plan : undefined);
      },
    });
    ctx.action({
      name: 'agent.pause',
      description: 'Pause a working run: the step that runs may end, then it stands still until the owner lets it go on. Asked again meanwhile, it stops at once. now: whether it stands still already.',
      audience: 'owner',
      params: { type: 'object', properties: sessionParam, required: ['session'] },
      handler: (p) => ({ now: pause(String(p.session)) }),
    });
    ctx.action({
      name: 'agent.goOn',
      description: 'Let a paused run go on where it stopped: paused by the owner, at one of its limits or at the subscription limit. It gets another portion of the same size.',
      audience: 'owner',
      handover: false,
      params: { type: 'object', properties: sessionParam, required: ['session'] },
      handler: (p) => goOn(String(p.session)),
    });
    ctx.action({
      name: 'agent.answer',
      description: 'Answer what an agent asks: its questions, or whether its plan is approved.',
      audience: 'owner',
      handover: false,
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'attention item id' }, option: { type: 'string', description: 'plan: approve or keep (keep planning)' },
          text: { type: 'string', description: 'plan: what to change' }, answers: { type: 'object', description: 'questions: the answer by the text of the question; several choices separated by commas' },
        },
        required: ['id'],
      },
      handler: (p) => answerAsk(String(p.id), p),
    });
    ctx.action({
      name: 'agent.compact',
      description: 'Shorten the context of an agent session: the agent sums up what happened so far and goes on with that. Between two turns.',
      audience: 'owner',
      params: { type: 'object', properties: sessionParam, required: ['session'] },
      handler: (p) => compact(String(p.session)),
    });
    ctx.action({
      name: 'agent.extras',
      description: 'The commands, skills and MCP servers an agent session has, as the agent program reports them.',
      audience: 'owner',
      params: { type: 'object', properties: sessionParam, required: ['session'] },
      handler: async (p) => {
        const s = store.sessions.get(String(p.session));
        return { ...(await extrasOf(String(p.session))), ...(s?.provider === 'claude' && s.project ? { hooks: !!ctx.config.value.agents?.withHooks.includes(s.project) } : {}) } as unknown as Json;
      },
    });
    ctx.action({
      name: 'agent.hooks',
      description: 'Whether Claude Code runs in a project start with hooks and with the MCP servers of the project\'s .mcp.json. Without them is the standard. It applies from the next start of a run.',
      audience: 'owner',
      handover: false,
      params: { type: 'object', properties: { project: { type: 'string', description: 'project id' }, on: { type: 'boolean', description: 'false: without them' } }, required: ['project', 'on'] },
      handler: (p) => {
        const id = String(p.project);
        if (store.things.get(id)?.kind !== 'project') throw new ActionError(`Project "${id}" was not found.`);
        // without them is the standard: a project gets them only when the owner said so
        const others = (ctx.config.value.agents?.withHooks ?? []).filter((x) => x !== id);
        const own = ctx.config.file.agents;
        ctx.config.set('agents', { ...(own && typeof own === 'object' && !Array.isArray(own) ? (own as Record<string, Json>) : {}), withHooks: p.on === true ? [...others, id] : others });
      },
    });
    ctx.action({
      name: 'agent.model',
      description: 'Change the model or the effort of an agent session (same provider); it applies from the next step or turn.',
      audience: 'owner',
      params: { type: 'object', properties: { ...sessionParam, model: { type: 'string', description: 'model name; empty: the default, or with think or effort: as it is' }, think: { type: 'boolean', description: 'local only: reason before each step' }, effort: { type: 'string', description: 'claude, codex: how hard it works (low, medium, high, xhigh, max); empty: the default' } }, required: ['session'] },
      handler: async (p, caller) => {
        const at = store.sessions.get(String(p.session))?.provider;
        const want = String(p.model ?? '');
        const model = want && at && caller.via === 'core' ? (await fitModel(ctx.use, at, want)).model ?? '' : want;
        return (await setModel(String(p.session), model, typeof p.think === 'boolean' ? p.think : undefined, typeof p.effort === 'string' ? p.effort : undefined)) as unknown as Json;
      },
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
        const want = p.model ? String(p.model) : undefined;
        const model = want && caller.via === 'core' ? (await fitModel(ctx.use, String(p.provider), want)).model : want;
        const s = await takeOver(String(p.session), { provider: String(p.provider), model, text: p.text ? String(p.text) : undefined, files: taken(p, caller) });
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
      asks: true,
      description: 'Stop a running agent session.',
      params: { type: 'object', properties: sessionParam, required: ['session'] },
      handler: async (p) => { await runtime.stop(String(p.session)); settled(String(p.session)); },
    });
    ctx.action({
      name: 'agent.close',
      asks: true,
      description: 'Close an agent that is done: it ends, leaves the map and stands under "Closed" in the list; nothing is deleted. on: false keeps it for further work, or opens it again.',
      params: { type: 'object', properties: { ...sessionParam, on: { type: 'boolean', description: 'false: keep it, or open it again' } }, required: ['session'] },
      handler: async (p) => { await close(String(p.session), p.on !== false); },
    });
    ctx.action({
      name: 'agent.delete',
      description: 'Delete a run that is not working, with its steps and pictures. Its task report and what it changed in the project stay.',
      audience: 'owner',
      params: { type: 'object', properties: sessionParam, required: ['session'] },
      preview: (p) => {
        const s = store.sessions.get(String(p.session));
        if (!s) throw new ActionError(`Session ${String(p.session)} does not exist.`);
        return `Deletes the run "${s.title}" with its steps and pictures. This cannot be undone.`;
      },
      handler: (p) => erase(String(p.session)),
    });
    ctx.action({
      name: 'agent.list',
      description: 'List agent sessions: id, name, last task, project, provider, state, current step. Live ones first. free: has nothing to do and can go on with agent.send.',
      params: { type: 'object', properties: { all: { type: 'boolean', description: 'include ended sessions (default: live and the last ten)' } } },
      handler: (p) => {
        const all = [...store.sessions.values()].sort((a, b) => Number(LIVE.has(b.state)) - Number(LIVE.has(a.state)) || b.updatedAt - a.updatedAt);
        const live = all.filter((s) => LIVE.has(s.state));
        const list = p.all ? all.slice(0, 100) : [...live, ...all.filter((s) => !LIVE.has(s.state)).slice(0, 10)];
        return list.map((s) => ({
          session: s.id, project: s.project?.replace(/^project:/, '') ?? null, provider: s.provider, state: s.state,
          name: s.title, task: s.asked ?? s.task ?? null, ...(isFree(s) ? { free: true } : {}), ...(s.closed ? { closed: true } : {}), step: s.step ?? null, controllable: s.controllable,
        }));
      },
    });
    ctx.action({
      name: 'agent.providers',
      description: 'Which agent providers are loaded and whether each can start now; with `models` also the models each offers.',
      params: { type: 'object', properties: { models: { type: 'boolean', description: 'list the models too (takes a few seconds)' } } },
      handler: async (q) => (await Promise.all(runtime.providers().map(async (p) => ({
        id: p.id, name: p.name, ...(await p.available()), options: p.options ?? {},
        ...(q.models === true ? { models: (await offeredModels(ctx.use, p.id)).map((m) => ({ id: m.id, name: m.name })) } : {}),
      })))) as unknown as Json,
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
  ready(ctx) {
    const showAll = refresh.get(ctx);
    if (!showAll) return;
    showAll();
    // a finished run does not keep a deleted project on the map
    ctx.use('projects')?.onScanned?.(showAll);
  },
});
