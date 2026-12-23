// Atlas: the resident agent. A standing conversation with the owner on the local model (or on Claude while
// the local model cannot answer, when the settings allow it); its tools are the server's actions (audience
// core), every call is shown as a CoreMessage and the map follows.
import type { AtlasEvent, Attachment, AttentionItem, CoreMessage, Json } from '@atlas/protocol';
import { compareAttention, isQuiet, needsYou } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import { fitModel } from '../../kernel/modelname.ts';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { newId, slug } from '../../kernel/store.ts';
import { THINK_ROOM } from '../../kernel/services.ts';
import type { ChatMessage, ChatResult, ChatTool, LocalModel } from '../../kernel/services.ts';
import { claudeRefuses } from '../attachments/image.ts';
import { IMAGE_TOKENS } from '../attachments/render.ts';
import { createGuests } from './guests.ts';
import { digest, guessLanguage, languageName, systemPrompt, viewLine, wantsWeb } from './prompt.ts';
import { agentReport, REPORT_HEAD } from './report.ts';
import type { AgentReport, Outcome } from './report.ts';
import { estimateTokens, ownerWish, requestTool, toolFor, ToolNames, trimResult } from './tools.ts';

/** model calls per owner message */
const MAX_STEPS = 8;
const RESULT_CHARS = 5000;
/** room for a drawing or a proposed change to a file, which are written as one tool call */
const MAX_OUTPUT = 2500;
/** on Claude a step may be longer: a cut-off step loses the whole task it was writing for an agent */
const MAX_OUTPUT_CLAUDE = 4000;
const STREAM_EVERY_MS = 120;
/** history above this is summarised, even when the context would hold more: long prompts slow every turn */
const HISTORY_CAP_TOKENS = 8000;
/** the conversation is read ahead again after this long, to stay in the model's cache */
const AHEAD_AGAIN_MS = 10 * 60_000;
/** room kept free for the digest, the owner's message, this run's tool results and the answer */
const RESERVE_TOKENS = 8000;

/** context assumed for Claude when budgeting history (the history cap is far below it anyway) */
const CLAUDE_CONTEXT_TOKENS = 200_000;
/** text of attached files in one message to Atlas */
const FILE_CHARS: Record<Via, number> = { local: 13_000, claude: 40_000 };

type Via = 'local' | 'claude';
interface Turn { seq: number; msg: ChatMessage }
/** what Atlas answers: the owner, or the report about an agent it sent */
type Job = { owner: CoreMessage } | { report: AgentReport };
interface Toolset { key: string; tools: ChatTool[]; names: ToolNames; knowledge: boolean; system: string; systemClaude: string; fixedTokens: number }
/** why the local model cannot answer now */
type LocalDown = { kind: 'missing' } | { kind: 'asleep'; by?: string } | { kind: 'gpu'; app: string } | { kind: 'off' } | { kind: 'down'; where: string; detail: string };
type Route = { via: 'local' } | { via: 'claude'; configured: boolean; down?: LocalDown } | { via: 'none'; text: string };

/** The run or chat an action started or wrote to, so the owner can open it from Atlas's message. */
export function openedBy(action: string, args: Record<string, Json>, result?: Json): { session?: string; chat?: string } | undefined {
  if (!['agent.dispatch', 'agent.send', 'chat.create', 'chat.send'].includes(action)) return undefined;
  const r = result && typeof result === 'object' && !Array.isArray(result) ? result : {};
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  if (action.startsWith('agent.')) { const session = text(r.session) ?? text(args.session); return session ? { session } : undefined; }
  const chat = action === 'chat.create' ? text(r.id) : text(args.chat);
  return chat ? { chat } : undefined;
}

// approvals are left out: the toast and the push announce them, and they come many at a time
const ATTENTION_LABEL: Record<string, [string, string]> = {
  question: ['Frage', 'Question'],
  review: ['Zur Durchsicht', 'Ready for review'],
  decision: ['Entscheidung', 'Decision'],
  reminder: ['Erinnerung', 'Reminder'],
  proposal: ['Vorschlag', 'Proposal'],
  // only what fails now, see the proactive line
  notice: ['Achtung', 'Attention'],
};
/** items that come up together are said in one notice; tests shorten the wait */
export const timing = { noticeMs: 4000, /** after an answer, before the conversation is read ahead for the next message */ aheadMs: 1500 };
const NEWS_ITEMS = 5;
const NEWS_LABEL: Record<string, string> = { permission: 'approval' };

/** What came up for the owner since Atlas last looked, for its next turn: most urgent first, short, capped. */
export function newsSince(items: AttentionItem[], since: number): string {
  const fresh = items.filter((a) => a.createdAt > since && needsYou(a) && !isQuiet(a)).sort(compareAttention);
  if (!fresh.length) return '';
  const cut = (s: string) => (s.length > 90 ? `${s.slice(0, 89)}…` : s);
  const lines = fresh.slice(0, NEWS_ITEMS).map((a) => `- [${NEWS_LABEL[a.kind] ?? a.kind}] ${cut(a.title)}${a.session ? ` (session ${a.session})` : ''}`);
  if (fresh.length > NEWS_ITEMS) lines.push(`- … and ${fresh.length - NEWS_ITEMS} more`);
  return `New for the owner since your last answer (already shown to them; mention only if it matters now):\n${lines.join('\n')}`;
}

/** Notice text for items that came up together; the same matter twice is said once. */
export function noticeText(items: AttentionItem[], de: boolean): string {
  const lbl = (k: string) => ATTENTION_LABEL[k]?.[de ? 0 : 1] ?? k;
  const merged = new Map<string, { a: AttentionItem; n: number }>();
  for (const a of items) {
    const k = `${a.kind}\n${a.title}`;
    const m = merged.get(k);
    if (m) m.n++;
    else merged.set(k, { a, n: 1 });
  }
  const list = [...merged.values()];
  const one = ({ a, n }: { a: AttentionItem; n: number }) => `${a.title}${n > 1 ? ` (${n}×)` : ''}`;
  if (list.length === 1) return `${lbl(list[0]!.a.kind)}: ${one(list[0]!)}`;
  return `${de ? `${list.length} neue Punkte für dich` : `${list.length} new items for you`}: ${list.slice(0, 4).map((x) => `${lbl(x.a.kind)} – ${one(x)}`).join('; ')}${list.length > 4 ? ' …' : ''}`;
}

function createCore(ctx: ModuleContext) {
  const { db, store } = ctx;
  db.migrate('core', [
    `CREATE TABLE core_messages (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, json TEXT NOT NULL);
     CREATE INDEX core_messages_ts ON core_messages (ts);
     CREATE TABLE core_turns (seq INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, json TEXT NOT NULL);
     CREATE TABLE core_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  ]);

  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const german = () => (ctx.config.value.core.language || 'de').toLowerCase().startsWith('de');
  const say = (de: string, en: string) => (german() ? de : en);

  // ── messages to the owner ──

  function post(m: CoreMessage) {
    store.core({ ...m });
    if (m.done) db.run('INSERT INTO core_messages (id, ts, json) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json', m.id, m.ts, JSON.stringify(m));
  }

  /** An Atlas text message that is written piece by piece. */
  function writer(via: Via) {
    let msg: CoreMessage | undefined;
    let last = 0;
    let timer: NodeJS.Timeout | undefined;
    const flush = () => { clearTimeout(timer); timer = undefined; last = Date.now(); if (msg) store.core({ ...msg }); };
    const start = () => msg ??= { id: newId('cm'), role: 'core', text: '', ts: Date.now(), done: false, via };
    const show = () => {
      if (!msg?.text.trim() && !msg?.reasoning?.trim()) return;
      if (Date.now() - last >= STREAM_EVERY_MS) flush();
      else timer ??= setTimeout(flush, STREAM_EVERY_MS);
    };
    return {
      delta(t: string) {
        start().text += t;
        show();
      },
      thinking(t: string) {
        const m = start();
        m.reasoning = (m.reasoning ?? '') + t;
        show();
      },
      finish(text?: string) {
        clearTimeout(timer);
        timer = undefined;
        if (text !== undefined) {
          if (!msg && text.trim()) msg = { id: newId('cm'), role: 'core', text: '', ts: Date.now(), done: false, via };
          if (msg) msg.text = text;
        }
        if (!msg) return;
        msg.text = msg.text.trim();
        msg.done = true;
        if (msg.reasoning !== undefined) msg.reasoning = msg.reasoning.trim() || undefined;
        if (msg.text || msg.reasoning) post(msg);
        else store.core({ ...msg, text: '' });
        msg = undefined;
      },
      get started() { return !!msg; },
    };
  }

  const coreLine = (text: string, extra: Partial<CoreMessage> = {}) => post({ id: newId('cm'), role: 'core', text, ts: Date.now(), done: true, ...extra });

  // ── history ──

  const loadTurns = (): Turn[] => db.all<{ seq: number; json: string }>('SELECT seq, json FROM core_turns ORDER BY seq').map((r) => ({ seq: r.seq, msg: JSON.parse(r.json) }));
  const addTurn = (msg: ChatMessage) => Number(db.run('INSERT INTO core_turns (ts, json) VALUES (?, ?)', Date.now(), JSON.stringify(msg)).lastInsertRowid);
  const getSummary = () => db.get<{ value: string }>("SELECT value FROM core_state WHERE key = 'summary'")?.value ?? '';
  const setSummary = (v: string) => db.run("INSERT INTO core_state (key, value) VALUES ('summary', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", v);

  const turnTokens = (t: Turn) => estimateTokens(t.msg.content + JSON.stringify(t.msg.tool_calls ?? '')) + (t.msg.images?.length ?? 0) * IMAGE_TOKENS + 6;

  function render(turns: Turn[]): string {
    return turns.map(({ msg }) => {
      if (msg.role === 'user') return msg.content.startsWith(REPORT_HEAD) ? msg.content.slice(0, 3000) : `Owner: ${msg.content}`;
      if (msg.role === 'tool') return `  result: ${msg.content.slice(0, 300)}`;
      const calls = (msg.tool_calls ?? []).map((c) => `  Atlas called ${c.function.name} ${c.function.arguments.slice(0, 200)}`);
      return [msg.content ? `Atlas: ${msg.content}` : '', ...calls].filter(Boolean).join('\n');
    }).join('\n');
  }

  /** Keep the history within budget: older turns are summarised (by a utility job) and removed. */
  async function compact(lm: LocalModel, budget: number, force = false, onClaude = false, limit = budget) {
    const turns = loadTurns();
    const total = turns.reduce((s, t) => s + turnTokens(t), 0);
    if (!force && total <= limit) return;
    const keepBudget = Math.floor(budget * (force ? 0.35 : 0.6));
    let kept = 0;
    let cut = turns.length;
    for (let i = turns.length - 1; i >= 0; i--) {
      kept += turnTokens(turns[i]);
      if (kept > keepBudget) break;
      cut = i;
    }
    while (cut < turns.length && turns[cut].msg.role !== 'user') cut++;
    if (cut === 0) return;
    const old = turns.slice(0, cut);
    const previous = getSummary();
    const summary = await lm.utility(
      `${previous ? `Summary so far:\n${previous}\n\n` : ''}Conversation to add:\n${render(old).slice(-24000)}\n\nWrite the updated summary.`,
      {
        purpose: 'Summarise the older part of the conversation with Atlas',
        system: 'You summarise the earlier part of a conversation between the owner and Atlas, the assistant of the AtlasOS control center. At most 10 short bullet points. Keep what may matter later: what the owner asked for and prefers, what was done (actions, session ids, projects, times), open questions. No preamble.',
        maxTokens: 500,
        // while Atlas itself runs on Claude, its summary may too
        fallback: onClaude,
      },
    );
    db.tx(() => {
      db.run('DELETE FROM core_turns WHERE seq < ?', cut < turns.length ? turns[cut].seq : Number.MAX_SAFE_INTEGER);
      if (summary) setSummary(summary.trim().slice(0, 3000));
    });
    ctx.log.info(`history compacted: ${old.length} turns ${summary ? 'summarised' : 'dropped (no model for a summary)'}`);
  }

  // ── tools ──

  let toolset: Toolset | undefined;
  function tools(): Toolset {
    const knowledgeService = ctx.use('knowledge');
    const knowledgeUp = !!knowledgeService?.available();
    const infos = ctx.actions.list('core')
      .filter((a) => !a.name.startsWith('core.'))
      .filter((a) => !(knowledgeService && !knowledgeUp && a.name.startsWith('knowledge.')));
    const own = knowledgeUp ? ['knowledge.search', 'knowledge.read'].filter((n) => !ctx.actions.has(n)) : [];
    const key = JSON.stringify([infos.map((a) => (a.audience === 'owner' ? [a, ctx.actions.grant(a.name)] : [a.name, ctx.actions.coreLevel(a.name)])), own, ctx.actions.onceList().map((a) => a.name), ctx.config.value.core.language]);
    if (toolset?.key === key) return toolset;
    const names = new ToolNames([...infos.map((a) => a.name), ...own]);
    const list: ChatTool[] = infos.map((a) => toolFor(a, names.tool(a.name)!));
    if (own.includes('knowledge.search')) {
      list.push(toolFor({
        name: 'knowledge.search', description: 'Search the offline encyclopedia (Wikipedia and other archives). Returns titles, snippets and refs.',
        params: { type: 'object', properties: { query: { type: 'string', description: 'search words' }, limit: { type: 'number', description: 'max hits, default 5' } }, required: ['query'] },
      }, names.tool('knowledge.search')!));
    }
    if (own.includes('knowledge.read')) {
      list.push(toolFor({
        name: 'knowledge.read', description: 'Read an article of the offline encyclopedia as plain text.',
        params: { type: 'object', properties: { ref: { type: 'string', description: 'ref from knowledge_search' }, maxChars: { type: 'number', description: 'default 4000' } }, required: ['ref'] },
      }, names.tool('knowledge.read')!));
    }
    list.sort((a, b) => a.function.name.localeCompare(b.function.name));
    const knowledge = list.some((t) => names.action(t.function.name) === 'knowledge.search');
    const handed = infos.filter((a) => a.audience === 'owner').map((a) => ({ name: a.name, grant: ctx.actions.grant(a.name) ?? 'ask' }));
    const asked = infos.filter((a) => a.audience !== 'owner' && ctx.actions.coreLevel(a.name) === 'ask').map((a) => a.name);
    const once = ctx.actions.onceList();
    if (once.length) list.push(requestTool(once));
    const web = infos.some((a) => a.name === 'web.search');
    const system = systemPrompt({ language: ctx.config.value.core.language || 'de', knowledge, web, timeZone, handed, asked, once: once.length > 0 });
    const systemClaude = systemPrompt({ language: ctx.config.value.core.language || 'de', knowledge, web, timeZone, engine: 'claude', handed, asked, once: once.length > 0 });
    const fixedTokens = estimateTokens(system + JSON.stringify(list));
    toolset = { key, tools: list, names, knowledge, system, systemClaude, fixedTokens };
    ctx.log.info(`${list.length} tools, about ${estimateTokens(JSON.stringify(list))} tokens for the tool list, ${estimateTokens(system)} for the system prompt`);
    return toolset;
  }

  function unknownTool(tool: string): string {
    const owner = ctx.actions.list().find((a) => a.audience === 'owner' && (a.name === tool || a.name.replace(/\./g, '_') === tool));
    if (owner) return `"${owner.name}" is the owner's decision; Atlas cannot do it. Tell the owner, and point to the attention panel or the settings (Settings can hand single owner actions to Atlas).`;
    return `There is no tool named "${tool}". Use one of the tools you were given.`;
  }

  /** whether text from the web is part of what the model reads now, and whether it came with this request */
  function readsWeb(): 'now' | 'earlier' | undefined {
    const turns = loadTurns();
    const at = turns.findLastIndex((t) => t.msg.tool_calls?.some((c) => /^web[_.]/.test(c.function.name)));
    return at < 0 ? undefined : at > turns.findLastIndex((t) => t.msg.role === 'user') ? 'now' : 'earlier';
  }

  async function execute(action: string, args: Record<string, Json>, web = false): Promise<{ ok: boolean; result?: Json; error?: string }> {
    try {
      if (ctx.actions.has(action)) return { ok: true, result: await ctx.actions.call(action, args, { kind: 'core', mayAsk: true, web: web ? 'now' : readsWeb() }) };
      const k = ctx.use('knowledge');
      if (k && action === 'knowledge.search') return { ok: true, result: await k.search(String(args.query ?? ''), Number(args.limit) || 5) };
      if (k && action === 'knowledge.read') return { ok: true, result: await k.read(String(args.ref ?? ''), Number(args.maxChars) || 4000) };
      return { ok: false, error: unknownTool(action) };
    } catch (e) {
      return { ok: false, error: (e as Error).message || String(e) };
    }
  }

  /** Let the map follow what Atlas did. (Opening an app's page is done by app.open itself.) */
  function follow(action: string, args: Record<string, Json>, result: Json | undefined) {
    if (action === 'agent.dispatch') return; // the agent runtime focuses the new agent itself
    const has = (id: string) => (store.things.has(id) ? id : undefined);
    const r = result && typeof result === 'object' && !Array.isArray(result) ? result : {};
    let target: string | undefined;
    if (typeof args.app === 'string') target = has(args.app.startsWith('app:') ? args.app : `app:${slug(args.app)}`);
    if (!target && typeof args.session === 'string') target = has(`agent:${args.session}`);
    if (!target && typeof args.project === 'string') target = ctx.use('projects')?.resolve(args.project)?.id;
    if (!target && typeof args.thing === 'string') target = has(args.thing);
    if (!target && typeof r.session === 'string') target = has(`agent:${r.session}`);
    if (target) store.ui({ c: 'focus', thing: target });
  }

  const label = (action: string, args: Record<string, Json>) => {
    const parts = Object.entries(args).filter(([, v]) => v !== null && v !== '' && v !== undefined)
      .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`.slice(0, 90));
    return parts.length ? `${action} · ${parts.join(', ')}` : action;
  };

  // ── the loop ──

  let current: AbortController | undefined;
  let generation = 0;
  let chain: Promise<void> = Promise.resolve();

  function localDown(lm: LocalModel | undefined): LocalDown {
    if (!lm) return { kind: 'missing' };
    const info = lm.info?.();
    if (info?.asleep) return { kind: 'asleep', by: info.asleep.why === 'gpu' ? info.asleep.by ?? '' : undefined };
    const holder = ctx.use('supervisor')?.gpuHolder();
    if (info?.up && holder && /holds the GPU/.test(info.reason ?? '')) return { kind: 'gpu', app: store.things.get(holder)?.name ?? holder.replace(/^app:/, '') };
    if (!ctx.config.value.providers.local.enabled) return { kind: 'off' };
    const where = info?.baseUrl ?? ctx.config.value.providers.local.baseUrl;
    return { kind: 'down', where, detail: info?.reason && !/^(Nothing answers|No answer)/.test(info.reason) ? ` (${info.reason})` : '' };
  }

  /** Plain words for the owner when Atlas cannot answer at all; `claude` says why Claude cannot stand in. */
  function unavailable(lm: LocalModel | undefined, claude?: { reason?: string; offline?: boolean }): string {
    const d = localDown(lm);
    const local = d.kind === 'missing'
      ? say('Atlas ist nicht verfügbar: das Modul für das lokale Modell ist nicht geladen.', 'Atlas is unavailable: the local model module is not loaded.')
      : d.kind === 'asleep'
        ? d.by !== undefined
          ? say(`Atlas schläft, solange ${d.by || 'ein anderes Programm'} die GPU nutzt, und wacht danach von selbst auf.`, `Atlas is asleep while ${d.by || 'another program'} uses the GPU, and wakes up by itself afterwards.`)
          : say('Atlas schläft. „Aufwecken“ über der Unterhaltung holt mich zurück.', 'Atlas is asleep. "Wake" above the conversation brings me back.')
      : d.kind === 'gpu'
        ? say(`Atlas ist gerade nicht verfügbar, weil ${d.app} die GPU belegt; sobald ${d.app} beendet ist, bin ich wieder da.`, `Atlas is unavailable while ${d.app} holds the GPU; once ${d.app} is stopped I am back.`)
        : d.kind === 'off'
          ? say('Atlas ist nicht verfügbar: das lokale Modell ist ausgeschaltet (Einstellungen → Models).', 'Atlas is unavailable: the local model is switched off (Settings → Models).')
          : say(
            `Atlas ist nicht verfügbar: das lokale Modell unter ${d.where} antwortet nicht${d.detail}. Sobald es wieder läuft, bin ich da; „Test“ unter Einstellungen → Models prüft es.`,
            `Atlas is unavailable: the local model at ${d.where} does not answer${d.detail}. As soon as it runs again I am back; "Test" in Settings → Models checks it.`,
          );
    const why = !claude
      ? ''
      : claude.offline
        ? say(' Claude kann nicht einspringen: es gibt keine Netzverbindung.', ' Claude cannot stand in: there is no network connection.')
        : !ctx.config.value.providers.claude.enabled
          ? say(' Claude kann nicht einspringen: es ist ausgeschaltet (Einstellungen → Models).', ' Claude cannot stand in: it is switched off (Settings → Models).')
          : /not found/i.test(claude.reason ?? '')
            ? say(' Claude kann nicht einspringen: Claude Code wurde nicht gefunden (Einstellungen → Models).', ' Claude cannot stand in: Claude Code was not found (Settings → Models).')
            : claude.reason ? say(` Claude kann nicht einspringen: ${claude.reason}`, ` Claude cannot stand in: ${claude.reason}`) : '';
    return `${local}${why} ${say('Die Oberfläche funktioniert weiter von Hand.', 'The interface still works by hand.')}`;
  }

  async function route(lm: LocalModel | undefined): Promise<Route> {
    const cfg = ctx.config.value.core;
    const localOk = !!lm?.available();
    const wantClaude = cfg.provider === 'claude';
    if (!wantClaude && localOk) return { via: 'local' };
    if (lm?.claudeChat && lm.claudeReady && (wantClaude || cfg.fallback === 'claude')) {
      const r = await lm.claudeReady();
      if (r.ok) return wantClaude ? { via: 'claude', configured: true } : { via: 'claude', configured: false, down: localDown(lm) };
      if (localOk) return { via: 'local' };
      return { via: 'none', text: unavailable(lm, r) };
    }
    if (localOk) return { via: 'local' };
    return { via: 'none', text: unavailable(lm) };
  }

  const getVia = () => db.get<{ value: string }>("SELECT value FROM core_state WHERE key = 'via'")?.value as Via | undefined;
  const setVia = (v: Via) => db.run("INSERT INTO core_state (key, value) VALUES ('via', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", v);

  /** One quiet line when Atlas moves between the local model and Claude. */
  function announce(r: Exclude<Route, { via: 'none' }>) {
    const before = getVia();
    if (before === r.via) return;
    setVia(r.via);
    if (r.via === 'local') {
      if (before) coreLine(say('Atlas läuft wieder auf dem lokalen Modell.', 'Atlas is back on the local model.'), { via: 'local', notice: true });
      return;
    }
    const model = ctx.config.value.core.fallbackModel || 'haiku';
    const d = r.down;
    const text = r.configured
      ? say(`Atlas läuft auf Claude (${model}), wie in den Einstellungen gewählt.`, `Atlas runs on Claude (${model}), as chosen in the settings.`)
      : d?.kind === 'asleep'
        ? d.by !== undefined
          ? say(`Atlas läuft jetzt auf Claude (${model}): das lokale Modell schläft, solange ${d.by || 'ein anderes Programm'} die GPU nutzt.`, `Atlas now runs on Claude (${model}): the local model sleeps while ${d.by || 'another program'} uses the GPU.`)
          : say(`Atlas läuft jetzt auf Claude (${model}), weil das lokale Modell schläft.`, `Atlas now runs on Claude (${model}) because the local model is asleep.`)
      : d?.kind === 'gpu'
        ? say(`Atlas läuft jetzt auf Claude (${model}), weil ${d.app} die GPU belegt.`, `Atlas now runs on Claude (${model}) because ${d.app} holds the GPU.`)
        : d?.kind === 'off'
          ? say(`Atlas läuft jetzt auf Claude (${model}), weil das lokale Modell ausgeschaltet ist.`, `Atlas now runs on Claude (${model}) because the local model is switched off.`)
          : say(`Atlas läuft jetzt auf Claude (${model}), weil das lokale Modell nicht antwortet.`, `Atlas now runs on Claude (${model}) because the local model does not answer.`);
    coreLine(text, { via: 'claude', notice: true });
  }

  function buildDigest(): string {
    const info = ctx.use('localModel')?.info?.();
    return digest({
      now: new Date(), timeZone,
      projects: store.byKind('project'),
      sessions: [...store.sessions.values()].filter((s) => Date.now() - s.updatedAt < 24 * 3_600_000 || ['running', 'waiting', 'starting'].includes(s.state)),
      apps: store.byKind('app'),
      attention: [...store.attention.values()],
      model: info ? { ok: !info.reason, reason: info.reason } : undefined,
      todos: todoCache,
      reminders: reminderCache,
    });
  }

  /** attention since the last live state Atlas was given (none the first time: the digest lists what is open) */
  function news(): string {
    const at = Date.now();
    const seen = Number(db.get<{ value: string }>("SELECT value FROM core_state WHERE key = 'seen'")?.value) || 0;
    db.run("INSERT INTO core_state (key, value) VALUES ('seen', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", String(at));
    return seen ? newsSince([...store.attention.values()], seen) : '';
  }

  let todoCache: { text: string; project?: string | null }[] | undefined;
  let reminderCache: { text: string; when: string }[] | undefined;
  async function refreshLists() {
    try {
      if (ctx.actions.has('todo.list')) {
        const list = (await ctx.actions.call('todo.list', {}, { kind: 'system' })) as { text: string; project: string | null; done: boolean }[];
        todoCache = list.filter((t) => !t.done).map((t) => ({ text: t.text, project: t.project }));
      }
      if (ctx.actions.has('reminder.list')) {
        const list = (await ctx.actions.call('reminder.list', {}, { kind: 'system' })) as { text: string; when: string; state: string }[];
        reminderCache = list.filter((r) => r.state === 'pending').map((r) => ({ text: r.text, when: r.when }));
      }
    } catch (e) {
      ctx.log.warn('digest lists failed:', (e as Error).message);
    }
  }

  /** Atlas's local model takes pictures (Claude always does) */
  const localSees = (lm: LocalModel) => { const i = lm.info?.(); return !!i?.imageModels?.includes(i.model); };

  /** The conversation as the model gets it; `now` is what the owner's latest message becomes. */
  function conversation(system: string, sees: boolean, now?: { seq: number; msg: ChatMessage }): ChatMessage[] {
    const summary = getSummary();
    const msgs: ChatMessage[] = [{ role: 'system', content: system }];
    if (summary) msgs.push({ role: 'user', content: `(Summary of our earlier conversation)\n${summary}` }, { role: 'assistant', content: say('Verstanden.', 'Understood.') });
    for (const t of loadTurns()) {
      if (t.seq === now?.seq) msgs.push(now.msg);
      else if (t.msg.images && !sees) msgs.push({ role: 'user', content: `${t.msg.content}\n[The pictures of this message are left out: this model takes none.]` });
      else msgs.push(t.msg);
    }
    return msgs;
  }

  /** tokens the history may take */
  const historyBudget = (contextTokens: number, fixedTokens: number, thinkRoom: number) => Math.max(1500, Math.min(HISTORY_CAP_TOKENS, contextTokens - fixedTokens - RESERVE_TOKENS - thinkRoom));

  /** what lay in front of the owner when they wrote a message, by message id, until it is answered */
  const views = new Map<string, string>();

  /** the language the owner wrote in last, for a message they did not ask for in words */
  function ownerLanguage() {
    const r = db.get<{ json: string }>("SELECT json FROM core_messages WHERE json_extract(json, '$.role') = 'owner' ORDER BY ts DESC, rowid DESC LIMIT 1");
    return r ? guessLanguage((JSON.parse(r.json) as CoreMessage).text) : undefined;
  }

  async function run(job: Job, gen: number) {
    const report = 'report' in job ? job.report : undefined;
    const owner = 'owner' in job ? job.owner : undefined;
    const text = owner?.text ?? '';
    if (gen !== generation) return;
    // from AtlasOS itself, whatever the model says or whether there is one
    if (report) coreLine(report.line, { report: { session: report.session, outcome: report.outcome } });
    const lm = ctx.use('localModel');
    const abort = new AbortController();
    current = abort;
    const r = await route(lm);
    if (r.via === 'none' || !lm) {
      if (current === abort) current = undefined;
      if (report) {
        addTurn({ role: 'user', content: report.prompt });
        addTurn({ role: 'assistant', content: report.plain });
      }
      coreLine(report ? report.plain : r.via === 'none' ? r.text : unavailable(lm));
      return;
    }
    if (gen !== generation || abort.signal.aborted) { if (current === abort) current = undefined; return; }
    announce(r);
    show();
    const via: Via = r.via;
    const onClaude = via === 'claude';
    const chat = onClaude ? lm.claudeChat!.bind(lm) : lm.chat.bind(lm);
    const started = Date.now();
    const out = writer(via);
    let wrote = false;
    try {
      const ts = tools();
      const contextTokens = onClaude ? CLAUDE_CONTEXT_TOKENS : lm.info?.().contextTokens ?? ctx.config.value.providers.local.contextTokens;
      let think = !report && !!ctx.config.value.core.think;
      // on Claude the room for reasoning is added by claudeChat
      const thinkRoom = think && !onClaude ? THINK_ROOM : 0;
      const budget = historyBudget(contextTokens, ts.fixedTokens, thinkRoom);
      // what is being read ahead is needed now: waiting for it is faster than reading it a second time beside it
      if (!onClaude && reading) await Promise.race([reading, new Promise<void>((r) => abort.signal.addEventListener('abort', () => r(), { once: true }))]);
      await compact(lm, budget, false, onClaude);
      if (!report) await refreshLists();
      const sees = onClaude || localSees(lm);
      const files = owner?.attachments?.length
        ? ctx.use('attachments')?.render(owner.attachments, { maxChars: FILE_CHARS[via], images: sees, model: via === 'claude' ? 'Claude' : 'the local model' }) : undefined;
      if (owner && files && JSON.stringify(files.attachments) !== JSON.stringify(owner.attachments)) post({ ...owner, attachments: files.attachments });
      const said = [text || '(no text, only the attached files)', files?.text].filter(Boolean).join('\n\n');
      const pictures = files?.images.length ? { images: files.images } : {};
      const userSeq = addTurn({ role: 'user', content: report ? report.prompt : files ? said : text, ...pictures });
      const view = owner && views.get(owner.id);
      const live = report ? '' : [buildDigest(), news()].filter(Boolean).join('\n\n');
      const lang = report ? ownerLanguage() : guessLanguage(text);
      // said again right at the question: far above, in the system prompt, a local model overlooks it
      const hint = ts.names.tool('web.search') && wantsWeb(text) ? '\n(If this is about the world outside this computer, call web_search before you answer. Do not answer from memory.)' : '';
      const replyIn = lang ? ` — reply in ${languageName(lang)}` : '';
      const done = new Map<string, string>();
      let retried = false;

      const messages = () => conversation(onClaude ? ts.systemClaude : ts.system, sees, { seq: userSeq, msg: { role: 'user', content: report ? `${report.prompt}${lang ? ` Reply in ${languageName(lang)}.` : ''}` : `[Live state]\n${live}\n\n[Owner${replyIn}]\n${files ? said : text}${view ? `\n(${view})` : ''}${hint}`, ...pictures } });

      for (let step = 0; ; step++) {
        if (abort.signal.aborted) break;
        // a report is told, not acted on: the agent's words must not set anything going. The tools stay in the request
        // only because the model has them read already; one call too many is answered with a no.
        const last = step >= (report ? 1 : MAX_STEPS);
        let res: ChatResult;
        try {
          const msgs = messages();
          if (last) msgs.push({ role: 'user', content: say('(Keine weiteren Werkzeuge. Sag kurz, was du getan hast und was offen ist.)', '(No more tools. Say briefly what you did and what is still open.)') });
          res = await chat({
            messages: msgs, tools: last ? undefined : ts.tools, maxTokens: (onClaude ? MAX_OUTPUT_CLAUDE : MAX_OUTPUT) + (think ? thinkRoom : 0), temperature: 0.3, think,
            signal: abort.signal, onDelta: (d) => out.delta(d), purpose: 'core',
            ...(think ? { onThinking: (d: string) => out.thinking(d) } : {}),
          });
        } catch (e) {
          const err = e as Error & { code?: string };
          if (err.code === 'context' && !retried) {
            retried = true;
            out.finish('');
            await compact(lm, budget, true, onClaude);
            step--;
            continue;
          }
          throw e;
        }

        ctx.log.info(`step ${step + 1} (${via}): ${res.usage.promptTokens} prompt tokens (${res.usage.cachedTokens ?? '?'} cached), ${res.usage.completionTokens} written, ${res.seconds ?? '?'} s${res.toolCalls.length ? `, calls ${res.toolCalls.map((c) => c.name).join(' ')}` : ''}`);
        if (think && res.finishReason === 'length' && !res.content.trim()) {
          // the reasoning used up the output: keep it, and answer without
          think = false;
          out.finish('');
          step--;
          continue;
        }
        const calls = last ? [] : res.toolCalls;
        const content = res.content + (res.finishReason === 'length' && !calls.length ? ' …' : '');
        out.finish(content);
        if (content.trim()) wrote = true;
        const assistant: ChatMessage = { role: 'assistant', content: res.content };
        if (calls.length) {
          assistant.tool_calls = calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.arguments) } }));
        }
        const results: ChatMessage[] = [];
        try {
          for (const call of calls) {
            if (abort.signal.aborted) {
              results.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ error: 'Stopped by the owner before it ran.' }) });
              continue;
            }
            if (report) {
              results.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ error: 'No tools while you report on an agent. Write the report to the owner now.' }) });
              continue;
            }
            // what is the owner's alone comes through one tool, or by its own name; from here on it is the action itself
            const wish = ts.names.action(call.name) ? undefined : ownerWish(call.name, call.arguments, ctx.actions.onceList());
            if (wish) call.arguments = wish.params;
            const action = wish?.action ?? ts.names.action(call.name);
            const key = `${action ?? call.name}:${JSON.stringify(call.arguments)}`;
            let content: string;
            if (call.error) {
              content = JSON.stringify({ error: call.error });
            } else if (!action) {
              content = JSON.stringify({ error: unknownTool(call.name) });
              post({ id: newId('cm'), role: 'action', text: label(call.name, call.arguments), ts: Date.now(), done: true, via, action: { name: call.name, params: call.arguments, ok: false } });
            } else if (done.has(key)) {
              content = JSON.stringify({ note: 'You already made this exact call in this turn; its result is below. Do not repeat it.', result: done.get(key)! });
            } else {
              const msg: CoreMessage = { id: newId('cm'), role: 'action', text: label(action, call.arguments), ts: Date.now(), done: false, via, action: { name: action, params: call.arguments } };
              // Atlas waits for the answer in a chat: the owner can open it while it is written
              const early = action === 'chat.send' ? openedBy(action, call.arguments) : undefined;
              store.core(early ? { ...msg, action: { ...msg.action!, opened: early } } : msg);
              const halt = () => { void ctx.actions.call('chat.stop', { chat: call.arguments.chat ?? '' }, { kind: 'core' }).catch(() => {}); };
              if (action === 'chat.send') abort.signal.addEventListener('abort', halt, { once: true });
              doing = action;
              show();
              const r = await sending(action, call.arguments, () => execute(action, call.arguments, calls.some((c) => /^web[_.]/.test(c.name))));
              doing = undefined;
              show();
              abort.signal.removeEventListener('abort', halt);
              const opened = r.ok ? openedBy(action, call.arguments, r.result) : undefined;
              post({ ...msg, done: true, action: { ...msg.action!, ok: r.ok, ...(opened ? { opened } : {}) }, text: r.ok ? msg.text : `${msg.text} — ${r.error}` });
              if (r.ok) follow(action, call.arguments, r.result);
              content = r.ok ? trimResult(r.result as Json, RESULT_CHARS) : JSON.stringify({ error: r.error });
              done.set(key, content);
            }
            results.push({ role: 'tool', tool_call_id: call.id, content });
          }
        } finally {
          if (res.content || calls.length) {
            addTurn(assistant);
            for (const r of results) addTurn(r);
          }
        }
        if (!calls.length) break;
      }
      if (report && !wrote && !abort.signal.aborted) coreLine(report.plain, { via });
      ctx.log.info(`${report ? `reported on ${report.session}` : 'answered'} in ${((Date.now() - started) / 1000).toFixed(1)} s (${via})`);
    } catch (e) {
      const err = e as Error & { code?: string };
      if (err.code === 'aborted' || abort.signal.aborted) {
        out.finish();
        coreLine(say('Angehalten.', 'Stopped.'), { via });
      } else if (report) {
        out.finish();
        ctx.log.warn('report not summed up:', err.message);
        coreLine(report.plain, { via });
      } else if (onClaude && err.code === 'offline' && !lm.available()) {
        out.finish();
        coreLine(unavailable(lm, { offline: true }), { via });
      } else if (onClaude && err.code === 'limit') {
        out.finish();
        ctx.log.warn('answer failed:', err.message);
        coreLine(say(
          `Claude kann gerade nicht einspringen: das Abo-Limit ist erreicht (${err.message}). Die Oberfläche funktioniert weiter von Hand.`,
          `Claude cannot stand in right now: the subscription limit is reached (${err.message}). The interface still works by hand.`,
        ), { via });
      } else {
        out.finish();
        ctx.log.warn('answer failed:', err.message);
        coreLine(say(`Das hat nicht geklappt: ${err.message}`, `That did not work: ${err.message}`), { via });
      }
    } finally {
      if (current === abort) current = undefined;
    }
  }

  // busy from the owner's message until the last answer in the queue is done, so the browser need not guess
  let queued = 0;
  let running = false;
  const busy = () => running || queued > 0;
  const tell = () => { store.setCoreState({ busy: busy(), queued }); show(); };

  // ── Atlas on the map ──

  /** the action Atlas is carrying out */
  let doing: string | undefined;
  function show() {
    const cfg = ctx.config.value.core, at = busy();
    // while it answers: what it really runs on; otherwise what it will run on next
    const via = (at ? getVia() : undefined) ?? (cfg.provider === 'claude' ? 'claude' : 'local');
    const model = via === 'claude' ? cfg.fallbackModel || 'haiku' : ctx.use('localModel')?.info?.().model;
    store.upsert({
      id: 'core:atlas', kind: 'core', name: 'Atlas', parent: `machine:${slug(ctx.config.value.machine.id)}`, source: 'core',
      state: at ? 'running' : 'idle', summary: at ? doing ?? 'answering' : 'idle', attrs: { provider: via, ...(model ? { model } : {}) },
    });
  }
  show();
  ctx.config.onChange((_c, changed) => { if (changed.some((s) => ['core', 'providers', 'machine'].includes(s))) show(); });
  store.on('model.', show);

  function enqueue(job: Job) {
    const gen = generation;
    queued++;
    tell();
    chain = chain.then(async () => {
      queued--;
      running = true;
      tell();
      try {
        // stopping an answer does not take back that an agent is done
        await run(job, 'report' in job ? generation : gen);
      } finally {
        if ('owner' in job) views.delete(job.owner.id);
        running = false;
        tell();
        if (!busy()) { release(); readAhead(timing.aheadMs); }
      }
    }).catch((e) => ctx.log.error('core run failed', e));
  }

  function stop() {
    generation++;
    current?.abort();
  }

  // ── agents Atlas sent: when one ends its turn, Atlas reports to the owner ──

  /** runs Atlas gave a task in this conversation; true until the end of the first turn was reported */
  const sent = new Map<string, boolean>();
  /** runs whose last turn Atlas reports, so their question or failure is not announced a second time */
  const reported = new Set<string>();
  /** ends of turns while Atlas's call is still on its way back: the agent may be faster */
  let calling = 0;
  const early = new Map<string, AtlasEvent>();

  function tellOf(ev: AtlasEvent) {
    const id = String(ev.data?.session ?? '');
    const s = store.sessions.get(id);
    if (!s) return;
    const items = store.items(id);
    const turn = Number(ev.data?.turn) || items.reduce((m, i) => Math.max(m, i.turn), 0);
    const own = items.filter((i) => i.turn === turn);
    const first = sent.get(id) === true;
    // the owner went on with the agent themselves: they are there to read it
    if (!first && !own.some((i) => i.type === 'user' && i.from === 'core')) { reported.delete(id); return; }
    sent.set(id, false);
    reported.add(id);
    const copy = !!ctx.use('policy')?.mandateOf(id)?.quiet;
    enqueue({ report: agentReport(s, own, { outcome: String(ev.data?.outcome) as Outcome, ms: Number(ev.data?.ms) || 0, note: typeof ev.data?.note === 'string' ? ev.data.note : undefined }, { de: german(), project: s.project ? store.things.get(s.project)?.name : undefined, copy }) });
  }
  store.on('agent.turn', (ev) => {
    const id = String(ev.data?.session ?? '');
    if (sent.has(id)) tellOf(ev);
    else if (calling) early.set(id, ev);
  });
  /** A call of Atlas that gives an agent a task: its end is reported. */
  async function sending<T extends { ok: boolean; result?: Json }>(action: string, args: Record<string, Json>, call: () => Promise<T>): Promise<T> {
    if (action !== 'agent.dispatch' && action !== 'agent.send') return call();
    calling++;
    try {
      const r = await call();
      const id = r.ok ? openedBy(action, args, r.result)?.session : undefined;
      if (id) {
        if (!sent.has(id)) sent.set(id, action === 'agent.dispatch');
        const ev = early.get(id);
        if (ev) tellOf(ev);
      }
      return r;
    } finally {
      if (!--calling) early.clear();
    }
  }
  store.onSessionGone((id: string) => { sent.delete(id); reported.delete(id); });

  // ── proactive: one quiet notice when something new needs the owner, never in the middle of an answer ──

  /** ids announced or waiting to be; dropped once settled */
  const announced = new Set<string>();
  let pending: string[] = [];
  let ptimer: NodeJS.Timeout | undefined;
  /** post what is pending, unless Atlas is answering: then it waits for the end of the turn */
  function release() {
    if (ptimer || busy() || !pending.length) return;
    const items = pending.map((x) => store.attention.get(x)).filter((a): a is AttentionItem => !!a && needsYou(a) && !isQuiet(a)).sort(compareAttention);
    pending = [];
    if (items.length) coreLine(noticeText(items, german()), { notice: true });
  }
  store.on('attention.added', (ev) => {
    const id = ev.data?.id;
    const kind = String(ev.data?.kind ?? '');
    if (typeof id !== 'string' || announced.has(id) || !ATTENTION_LABEL[kind] || (kind === 'notice' && ev.data?.level !== 1)) return;
    const item = store.attention.get(id);
    if (item?.session && reported.has(item.session) && item.key === `agent-turn:${item.session}`) return;
    announced.add(id);
    if (announced.size > 500) announced.delete(announced.values().next().value!);
    pending.push(id);
    clearTimeout(ptimer);
    ptimer = setTimeout(() => { ptimer = undefined; release(); }, timing.noticeMs);
  });
  store.on('attention.resolved', (ev) => {
    const id = ev.data?.id;
    if (typeof id === 'string') announced.delete(id);
  });
  ctx.onStop(() => { clearTimeout(ptimer); stop(); });

  // ── reading ahead: the local model has the tools, the system prompt and the conversation in its cache before the
  // owner writes, so that only the new message is left to read ──

  let reading: Promise<void> | undefined;
  let aheadTimer: NodeJS.Timeout | undefined;
  let lastAhead = 0;
  let aheadTools = '';
  function readAhead(wait = 0) {
    clearTimeout(aheadTimer);
    aheadTimer = setTimeout(() => { void warmPrefix(); }, wait);
    aheadTimer.unref();
  }
  function warmPrefix(): Promise<void> {
    const lm = ctx.use('localModel');
    if (reading) return reading;
    if (!lm?.available() || busy() || ctx.config.value.core.provider === 'claude') return Promise.resolve();
    reading = (async () => {
      const t = Date.now();
      try {
        const ts = tools();
        const thinkRoom = ctx.config.value.core.think ? THINK_ROOM : 0;
        const budget = historyBudget(lm.info?.().contextTokens ?? ctx.config.value.providers.local.contextTokens, ts.fixedTokens, thinkRoom);
        // shortened now rather than while the owner waits for the next answer
        await compact(lm, budget, false, false, budget * 0.8);
        const res = await lm.chat({ messages: [...conversation(ts.system, localSees(lm)), { role: 'user', content: 'ping' }], tools: ts.tools, maxTokens: 1, think: false, temperature: 0, purpose: 'warm-up' });
        lastAhead = Date.now();
        aheadTools = ts.key;
        const fresh = res.usage.promptTokens - (res.usage.cachedTokens ?? 0);
        if (fresh > 200) ctx.log.info(`read ahead: ${fresh} of ${res.usage.promptTokens} tokens in ${((Date.now() - t) / 1000).toFixed(1)} s`);
      } catch (e) {
        ctx.log.warn('reading ahead failed:', (e as Error).message);
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  }
  store.on('model.up', () => { lastAhead = 0; readAhead(3000); });
  // again when the tools changed, and now and then, so that other work on the model does not push Atlas out
  const aheadEvery = setInterval(() => { if (!busy() && lastAhead && (Date.now() - lastAhead > AHEAD_AGAIN_MS || tools().key !== aheadTools)) readAhead(); }, 60_000);
  aheadEvery.unref();
  ctx.onStop(() => { clearInterval(aheadEvery); clearTimeout(aheadTimer); });

  /** Messages from before a time go, and with them the files only they needed. */
  function forget(before: number): number {
    const gone = Number(db.run('DELETE FROM core_messages WHERE ts < ?', before).changes);
    if (gone) {
      const left = db.all<{ json: string }>("SELECT json FROM core_messages WHERE json_extract(json, '$.attachments') IS NOT NULL");
      ctx.use('attachments')?.keepOnly?.('core', left.flatMap((r) => (JSON.parse(r.json) as CoreMessage).attachments?.map((a) => a.id) ?? []));
    }
    return gone;
  }
  ctx.use('storage')?.part({
    id: 'core', name: 'Conversation with Atlas', about: 'Your messages and the answers. Removed as late as the steps of your own runs.',
    usage: () => {
      const r = db.get<{ n: number; b: number | null }>('SELECT (SELECT count(*) FROM core_messages) n, (SELECT sum(length(json)) FROM core_messages) + coalesce((SELECT sum(length(json)) FROM core_turns), 0) b');
      return { bytes: r?.b ?? 0, count: r?.n ?? 0 };
    },
    clean: ({ own }) => (own ? forget(own) : 0),
  });

  return {
    async say(text: string, files: Attachment[] = [], view?: string) {
      const pictures = files.filter((f) => f.kind === 'image');
      const lm = ctx.use('localModel');
      if (pictures.length && lm) {
        // refused before anything is posted, instead of dropping the picture
        const r = await route(lm);
        const no = r.via === 'claude' ? claudeRefuses(pictures) : r.via === 'local' && !localSees(lm)
          ? say('Das lokale Modell, auf dem Atlas läuft, kann keine Bilder sehen. Nimm das Bild heraus oder stelle Atlas auf Claude um.', 'The local model Atlas runs on takes no pictures. Remove the picture or switch Atlas to Claude.') : undefined;
        if (no) throw new ActionError(no);
      }
      if (files.length) ctx.use('attachments')?.use(files, 'core');
      const owner: CoreMessage = { id: newId('cm'), role: 'owner', text, ...(files.length ? { attachments: files } : {}), ts: Date.now(), done: true };
      if (view) views.set(owner.id, view);
      post(owner);
      enqueue({ owner });
      return owner.id;
    },
    stop,
    reset() {
      stop();
      db.tx(() => {
        db.run('DELETE FROM core_turns');
        db.run('DELETE FROM core_state');
        db.run('DELETE FROM core_messages');
      });
      ctx.use('attachments')?.release('core');
      toolset = undefined;
    },
    history: (limit = 200): CoreMessage[] =>
      db.all<{ json: string }>('SELECT json FROM core_messages ORDER BY ts DESC, rowid DESC LIMIT ?', limit).map((r) => JSON.parse(r.json)).reverse(),
    warmPrefix,
    busy,
    tools,
  };
}

let core: ReturnType<typeof createCore> | undefined;

export default defineModule({
  id: 'core',
  name: 'Atlas',
  description: 'The resident agent: a standing conversation on the local model (Claude stands in while it cannot answer) that acts through the server actions.',
  order: 200,
  setup(ctx) {
    core = createCore(ctx);
    ctx.provide('core', createGuests(ctx));
    const c = core;

    ctx.action({
      name: 'core.say',
      description: 'Say something to Atlas. The answer streams as Atlas messages.',
      audience: 'owner',
      params: { type: 'object', properties: { text: { type: 'string', description: 'what the owner says' }, attachments: { type: 'array', items: { type: 'string' }, description: 'ids of uploaded files (owner only)' }, view: { type: 'object', description: 'what is open in the artifact tile: { kind, path | title, url | id, unsaved?, readOnly?, selected?, proposal? }' } } },
      handler: async (p, caller) => {
        const files = ctx.use('attachments')?.take(p.attachments, caller) ?? [];
        const text = String(p.text ?? '').trim();
        if (!text && !files.length) throw new ActionError('"core.say" needs "text".');
        return { id: await c.say(text, files, viewLine(p.view)) };
      },
    });
    ctx.action({
      name: 'core.history',
      description: 'The conversation with Atlas so far (most recent 200 messages).',
      params: { type: 'object', properties: { limit: { type: 'number', description: 'how many messages, default 200' } } },
      handler: (p) => c.history(Math.min(Number(p.limit) || 200, 1000)) as unknown as Json,
    });
    const setCore = (fields: Record<string, Json>) => {
      const file = ctx.config.file.core;
      ctx.config.set('core', { ...(file && typeof file === 'object' ? file as Record<string, Json> : {}), ...fields });
    };
    ctx.action({
      name: 'core.think',
      description: 'Let Atlas reason before it answers and show the reasoning, or not. Saved in the settings.',
      audience: 'owner',
      params: { type: 'object', properties: { on: { type: 'boolean', description: 'true: reason first' } }, required: ['on'] },
      handler: (p) => {
        setCore({ think: p.on === true || p.on === 'true' });
        return { think: ctx.config.value.core.think };
      },
    });
    ctx.action({
      name: 'core.model',
      description: 'Choose what Atlas runs on, from the next message: the local model or Claude, and which Claude model. Saved in the settings.',
      audience: 'owner',
      params: {
        type: 'object',
        properties: { provider: { type: 'string', description: 'local or claude', enum: ['local', 'claude'] }, model: { type: 'string', description: 'Claude model: alias or id' } },
        required: ['provider'],
      },
      handler: async (p, caller) => {
        const want = typeof p.model === 'string' ? p.model.trim() : '';
        const model = want && p.provider === 'claude' && caller.via === 'core' ? (await fitModel(ctx.use, 'claude', want)).model ?? '' : want;
        if (model && p.provider === 'local') throw new ActionError('Atlas uses the model the local model server has loaded; choose another one there or under Settings → Models.');
        setCore({ provider: p.provider!, ...(model ? { fallbackModel: model } : {}) });
        const c = ctx.config.value.core;
        return { provider: c.provider, model: c.provider === 'claude' ? c.fallbackModel : ctx.use('localModel')?.info?.().model ?? null };
      },
    });
    ctx.action({
      name: 'core.stop',
      description: 'Stop the answer Atlas is writing now (and drop messages still waiting).',
      audience: 'owner',
      handler: () => { c.stop(); return { stopped: true }; },
    });
    ctx.action({
      name: 'core.reset',
      description: 'Start a new conversation with Atlas: forget the history and its summary.',
      audience: 'owner',
      handler: () => { c.reset(); return { reset: true }; },
    });
  },
  ready() {
    // the model may have come up before Atlas existed: put Atlas's stable prefix into the prompt cache
    setTimeout(() => void core?.warmPrefix(), 5000);
  },
});
