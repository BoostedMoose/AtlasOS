// Core: the resident agent. A standing conversation with the owner on the local model (or on Claude while
// the local model cannot answer, when the settings allow it); its tools are the server's actions (audience
// core), every call is shown as a CoreMessage and the map follows.
import type { CoreMessage, Json } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { newId, slug } from '../../kernel/store.ts';
import type { ChatMessage, ChatResult, ChatTool, LocalModel } from '../../kernel/services.ts';
import { digest, guessLanguage, languageName, systemPrompt } from './prompt.ts';
import { estimateTokens, toolFor, ToolNames, trimResult } from './tools.ts';

/** model calls per owner message */
const MAX_STEPS = 8;
const RESULT_CHARS = 5000;
const MAX_OUTPUT = 1200;
const STREAM_EVERY_MS = 120;
/** history above this is summarised, even when the context would hold more: long prompts slow every turn */
const HISTORY_CAP_TOKENS = 8000;
/** room kept free for the digest, the owner's message, this run's tool results and the answer */
const RESERVE_TOKENS = 8000;

/** context assumed for Claude when budgeting history (the history cap is far below it anyway) */
const CLAUDE_CONTEXT_TOKENS = 200_000;

type Via = 'local' | 'claude';
interface Turn { seq: number; msg: ChatMessage }
interface Toolset { key: string; tools: ChatTool[]; names: ToolNames; knowledge: boolean; system: string; systemClaude: string; fixedTokens: number }
/** why the local model cannot answer now */
type LocalDown = { kind: 'missing' } | { kind: 'gpu'; app: string } | { kind: 'off' } | { kind: 'down'; where: string; detail: string };
type Route = { via: 'local' } | { via: 'claude'; configured: boolean; down?: LocalDown } | { via: 'none'; text: string };

const ATTENTION_LABEL: Record<string, [string, string]> = {
  permission: ['Freigabe nötig', 'Approval needed'],
  question: ['Frage', 'Question'],
  review: ['Zur Durchsicht', 'Ready for review'],
  decision: ['Entscheidung', 'Decision'],
  reminder: ['Erinnerung', 'Reminder'],
  proposal: ['Vorschlag', 'Proposal'],
};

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

  /** A Core text message that is written piece by piece. */
  function writer(via: Via) {
    let msg: CoreMessage | undefined;
    let last = 0;
    let timer: NodeJS.Timeout | undefined;
    const flush = () => { clearTimeout(timer); timer = undefined; last = Date.now(); if (msg) store.core({ ...msg }); };
    return {
      delta(t: string) {
        msg ??= { id: newId('cm'), role: 'core', text: '', ts: Date.now(), done: false, via };
        msg.text += t;
        if (!msg.text.trim()) return;
        if (Date.now() - last >= STREAM_EVERY_MS) flush();
        else timer ??= setTimeout(flush, STREAM_EVERY_MS);
      },
      finish(text?: string) {
        clearTimeout(timer);
        if (text !== undefined) {
          if (!msg && text.trim()) msg = { id: newId('cm'), role: 'core', text: '', ts: Date.now(), done: false, via };
          if (msg) msg.text = text;
        }
        if (!msg) return;
        msg.text = msg.text.trim();
        msg.done = true;
        if (msg.text) post(msg);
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

  const turnTokens = (t: Turn) => estimateTokens(t.msg.content + JSON.stringify(t.msg.tool_calls ?? '')) + 6;

  function render(turns: Turn[]): string {
    return turns.map(({ msg }) => {
      if (msg.role === 'user') return `Owner: ${msg.content}`;
      if (msg.role === 'tool') return `  result: ${msg.content.slice(0, 300)}`;
      const calls = (msg.tool_calls ?? []).map((c) => `  Core called ${c.function.name} ${c.function.arguments.slice(0, 200)}`);
      return [msg.content ? `Core: ${msg.content}` : '', ...calls].filter(Boolean).join('\n');
    }).join('\n');
  }

  /** Keep the history within budget: older turns are summarised (by a utility job) and removed. */
  async function compact(lm: LocalModel, budget: number, force = false, onClaude = false) {
    const turns = loadTurns();
    const total = turns.reduce((s, t) => s + turnTokens(t), 0);
    if (!force && total <= budget) return;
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
        system: 'You summarise the earlier part of a conversation between the owner and Core, the assistant of the AtlasOS control center. At most 10 short bullet points. Keep what may matter later: what the owner asked for and prefers, what was done (actions, session ids, projects, times), open questions. No preamble.',
        maxTokens: 500,
        // while Core itself runs on Claude, its summary may too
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
    const key = JSON.stringify([infos.map((a) => `${a.name}${a.audience === 'owner' ? ':' + ctx.actions.grant(a.name) : ''}`), own, ctx.config.value.core.language]);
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
    const system = systemPrompt({ language: ctx.config.value.core.language || 'de', knowledge, timeZone, handed });
    const systemClaude = systemPrompt({ language: ctx.config.value.core.language || 'de', knowledge, timeZone, engine: 'claude', handed });
    const fixedTokens = estimateTokens(system + JSON.stringify(list));
    toolset = { key, tools: list, names, knowledge, system, systemClaude, fixedTokens };
    ctx.log.info(`${list.length} tools, about ${estimateTokens(JSON.stringify(list))} tokens for the tool list, ${estimateTokens(system)} for the system prompt`);
    return toolset;
  }

  function unknownTool(tool: string): string {
    const owner = ctx.actions.list().find((a) => a.audience === 'owner' && (a.name === tool || a.name.replace(/\./g, '_') === tool));
    if (owner) return `"${owner.name}" is the owner's decision; Core cannot do it. Tell the owner, and point to the attention panel or the settings (Settings can hand single owner actions to Core).`;
    return `There is no tool named "${tool}". Use one of the tools you were given.`;
  }

  async function execute(action: string, args: Record<string, Json>): Promise<{ ok: boolean; result?: Json; error?: string }> {
    try {
      if (ctx.actions.has(action)) return { ok: true, result: await ctx.actions.call(action, args, { kind: 'core' }) };
      const k = ctx.use('knowledge');
      if (k && action === 'knowledge.search') return { ok: true, result: await k.search(String(args.query ?? ''), Number(args.limit) || 5) };
      if (k && action === 'knowledge.read') return { ok: true, result: await k.read(String(args.ref ?? ''), Number(args.maxChars) || 4000) };
      return { ok: false, error: unknownTool(action) };
    } catch (e) {
      return { ok: false, error: (e as Error).message || String(e) };
    }
  }

  /** Let the map follow what Core did. (Opening an app's page is done by app.open itself.) */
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
    const holder = ctx.use('supervisor')?.gpuHolder();
    if (info?.up && holder && /holds the GPU/.test(info.reason ?? '')) return { kind: 'gpu', app: store.things.get(holder)?.name ?? holder.replace(/^app:/, '') };
    if (!ctx.config.value.providers.local.enabled) return { kind: 'off' };
    const where = info?.baseUrl ?? ctx.config.value.providers.local.baseUrl;
    return { kind: 'down', where, detail: info?.reason && !/^(Nothing answers|No answer)/.test(info.reason) ? ` (${info.reason})` : '' };
  }

  /** Plain words for the owner when Core cannot answer at all; `claude` says why Claude cannot stand in. */
  function unavailable(lm: LocalModel | undefined, claude?: { reason?: string; offline?: boolean }): string {
    const d = localDown(lm);
    const local = d.kind === 'missing'
      ? say('Core ist nicht verfügbar: das Modul für das lokale Modell ist nicht geladen.', 'Core is unavailable: the local model module is not loaded.')
      : d.kind === 'gpu'
        ? say(`Core ist gerade nicht verfügbar, weil ${d.app} die GPU belegt; sobald ${d.app} beendet ist, bin ich wieder da.`, `Core is unavailable while ${d.app} holds the GPU; once ${d.app} is stopped I am back.`)
        : d.kind === 'off'
          ? say('Core ist nicht verfügbar: das lokale Modell ist in den Einstellungen ausgeschaltet (Providers → Local).', 'Core is unavailable: the local model is switched off in the settings (Providers → Local).')
          : say(
            `Core ist nicht verfügbar: das lokale Modell unter ${d.where} antwortet nicht${d.detail}. Sobald es wieder läuft, bin ich da; „Test“ unter Einstellungen → Local prüft es.`,
            `Core is unavailable: the local model at ${d.where} does not answer${d.detail}. As soon as it runs again I am back; "Test" in Settings → Local checks it.`,
          );
    const why = !claude
      ? ''
      : claude.offline
        ? say(' Claude kann nicht einspringen: es gibt keine Netzverbindung.', ' Claude cannot stand in: there is no network connection.')
        : !ctx.config.value.providers.claude.enabled
          ? say(' Claude kann nicht einspringen: es ist in den Einstellungen ausgeschaltet (Providers → Claude).', ' Claude cannot stand in: it is switched off in the settings (Providers → Claude).')
          : /not found/i.test(claude.reason ?? '')
            ? say(' Claude kann nicht einspringen: Claude Code wurde nicht gefunden (Einstellungen → Providers → Claude).', ' Claude cannot stand in: Claude Code was not found (Settings → Providers → Claude).')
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

  /** One quiet line when Core moves between the local model and Claude. */
  function announce(r: Exclude<Route, { via: 'none' }>) {
    const before = getVia();
    if (before === r.via) return;
    setVia(r.via);
    if (r.via === 'local') {
      if (before) coreLine(say('Core läuft wieder auf dem lokalen Modell.', 'Core is back on the local model.'), { via: 'local', notice: true });
      return;
    }
    const model = ctx.config.value.core.fallbackModel || 'haiku';
    const d = r.down;
    const text = r.configured
      ? say(`Core läuft auf Claude (${model}), wie in den Einstellungen gewählt.`, `Core runs on Claude (${model}), as chosen in the settings.`)
      : d?.kind === 'gpu'
        ? say(`Core läuft jetzt auf Claude (${model}), weil ${d.app} die GPU belegt.`, `Core now runs on Claude (${model}) because ${d.app} holds the GPU.`)
        : d?.kind === 'off'
          ? say(`Core läuft jetzt auf Claude (${model}), weil das lokale Modell ausgeschaltet ist.`, `Core now runs on Claude (${model}) because the local model is switched off.`)
          : say(`Core läuft jetzt auf Claude (${model}), weil das lokale Modell nicht antwortet.`, `Core now runs on Claude (${model}) because the local model does not answer.`);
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

  async function run(text: string, gen: number) {
    if (gen !== generation) return;
    const lm = ctx.use('localModel');
    const abort = new AbortController();
    current = abort;
    const r = await route(lm);
    if (r.via === 'none' || !lm) {
      if (current === abort) current = undefined;
      coreLine(r.via === 'none' ? r.text : unavailable(lm));
      return;
    }
    if (gen !== generation || abort.signal.aborted) { if (current === abort) current = undefined; return; }
    announce(r);
    const via: Via = r.via;
    const onClaude = via === 'claude';
    const chat = onClaude ? lm.claudeChat!.bind(lm) : lm.chat.bind(lm);
    const started = Date.now();
    const out = writer(via);
    try {
      const ts = tools();
      const contextTokens = onClaude ? CLAUDE_CONTEXT_TOKENS : lm.info?.().contextTokens ?? ctx.config.value.providers.local.contextTokens;
      const budget = Math.max(1500, Math.min(HISTORY_CAP_TOKENS, contextTokens - ts.fixedTokens - RESERVE_TOKENS));
      await compact(lm, budget, false, onClaude);
      await refreshLists();
      const userSeq = addTurn({ role: 'user', content: text });
      const live = buildDigest();
      const lang = guessLanguage(text);
      const replyIn = lang ? ` — reply in ${languageName(lang)}` : '';
      const done = new Map<string, string>();
      let retried = false;

      const messages = (): ChatMessage[] => {
        const summary = getSummary();
        const msgs: ChatMessage[] = [{ role: 'system', content: onClaude ? ts.systemClaude : ts.system }];
        if (summary) msgs.push({ role: 'user', content: `(Summary of our earlier conversation)\n${summary}` }, { role: 'assistant', content: say('Verstanden.', 'Understood.') });
        for (const t of loadTurns()) {
          msgs.push(t.seq === userSeq ? { role: 'user', content: `[Live state]\n${live}\n\n[Owner${replyIn}]\n${text}` } : t.msg);
        }
        return msgs;
      };

      for (let step = 0; ; step++) {
        if (abort.signal.aborted) break;
        const last = step >= MAX_STEPS;
        let res: ChatResult;
        try {
          const msgs = messages();
          if (last) msgs.push({ role: 'user', content: say('(Keine weiteren Werkzeuge. Sag kurz, was du getan hast und was offen ist.)', '(No more tools. Say briefly what you did and what is still open.)') });
          res = await chat({
            messages: msgs, tools: last ? undefined : ts.tools, maxTokens: MAX_OUTPUT, temperature: 0.3, think: false,
            signal: abort.signal, onDelta: (d) => out.delta(d), purpose: 'core',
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
        const calls = last ? [] : res.toolCalls;
        const content = res.content + (res.finishReason === 'length' && !calls.length ? ' …' : '');
        out.finish(content);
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
            const action = ts.names.action(call.name);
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
              store.core(msg);
              const r = await execute(action, call.arguments);
              post({ ...msg, done: true, action: { ...msg.action!, ok: r.ok }, text: r.ok ? msg.text : `${msg.text} — ${r.error}` });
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
      ctx.log.info(`answered in ${((Date.now() - started) / 1000).toFixed(1)} s (${via})`);
    } catch (e) {
      const err = e as Error & { code?: string };
      if (err.code === 'aborted' || abort.signal.aborted) {
        out.finish();
        coreLine(say('Angehalten.', 'Stopped.'), { via });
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

  function enqueue(text: string) {
    const gen = generation;
    chain = chain.then(() => run(text, gen)).catch((e) => ctx.log.error('core run failed', e));
  }

  function stop() {
    generation++;
    current?.abort();
  }

  // ── proactive: one quiet line when something new needs the owner ──

  const announced = new Set<string>();
  let pending: string[] = [];
  let ptimer: NodeJS.Timeout | undefined;
  store.on('attention.added', (ev) => {
    const id = ev.data?.id;
    const kind = String(ev.data?.kind ?? '');
    if (typeof id !== 'string' || announced.has(id) || !ATTENTION_LABEL[kind]) return;
    announced.add(id);
    pending.push(id);
    clearTimeout(ptimer);
    ptimer = setTimeout(() => {
      const items = pending.map((x) => store.attention.get(x)).filter((a) => a && a.state === 'open');
      pending = [];
      if (!items.length) return;
      const de = german();
      const lbl = (k: string) => ATTENTION_LABEL[k]?.[de ? 0 : 1] ?? k;
      const text = items.length === 1
        ? `${lbl(items[0]!.kind)}: ${items[0]!.title}`
        : `${de ? `${items.length} neue Punkte für dich` : `${items.length} new items for you`}: ${items.slice(0, 4).map((a) => `${lbl(a!.kind)} – ${a!.title}`).join('; ')}${items.length > 4 ? ' …' : ''}`;
      coreLine(text);
    }, 4000);
  });
  ctx.onStop(() => { clearTimeout(ptimer); stop(); });

  // ── warm the prompt cache with Core's stable prefix ──

  let warming = false;
  async function warmPrefix() {
    const lm = ctx.use('localModel');
    if (warming || !lm?.available() || current) return;
    warming = true;
    try {
      const ts = tools();
      const t = Date.now();
      await lm.chat({ messages: [{ role: 'system', content: ts.system }, { role: 'user', content: 'ping' }], tools: ts.tools, maxTokens: 1, think: false, temperature: 0, purpose: 'core' });
      ctx.log.info(`prompt cache warmed in ${((Date.now() - t) / 1000).toFixed(1)} s`);
    } catch (e) {
      ctx.log.warn('prompt warm-up failed:', (e as Error).message);
    } finally {
      warming = false;
    }
  }
  store.on('model.up', () => { setTimeout(() => void warmPrefix(), 3000); });

  return {
    say(text: string) {
      const owner: CoreMessage = { id: newId('cm'), role: 'owner', text, ts: Date.now(), done: true };
      post(owner);
      enqueue(text);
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
      toolset = undefined;
    },
    history: (limit = 200): CoreMessage[] =>
      db.all<{ json: string }>('SELECT json FROM core_messages ORDER BY ts DESC, rowid DESC LIMIT ?', limit).map((r) => JSON.parse(r.json)).reverse(),
    warmPrefix,
    busy: () => !!current,
    tools,
  };
}

let core: ReturnType<typeof createCore> | undefined;

export default defineModule({
  id: 'core',
  name: 'Core',
  description: 'The resident agent: a standing conversation on the local model (Claude stands in while it cannot answer) that acts through the server actions.',
  order: 200,
  setup(ctx) {
    core = createCore(ctx);
    const c = core;

    ctx.action({
      name: 'core.say',
      description: 'Say something to Core. The answer streams as Core messages.',
      audience: 'owner',
      params: { type: 'object', properties: { text: { type: 'string', description: 'what the owner says' } }, required: ['text'] },
      handler: (p) => ({ id: c.say(String(p.text).trim()) }),
    });
    ctx.action({
      name: 'core.history',
      description: 'The conversation with Core so far (most recent 200 messages).',
      params: { type: 'object', properties: { limit: { type: 'number', description: 'how many messages, default 200' } } },
      handler: (p) => c.history(Math.min(Number(p.limit) || 200, 1000)) as unknown as Json,
    });
    ctx.action({
      name: 'core.stop',
      description: 'Stop the answer Core is writing now (and drop messages still waiting).',
      handler: () => { c.stop(); return { stopped: true }; },
    });
    ctx.action({
      name: 'core.reset',
      description: 'Start a new conversation with Core: forget the history and its summary.',
      audience: 'owner',
      handler: () => { c.reset(); return { reset: true }; },
    });
  },
  ready() {
    // the model may have come up before Core existed: put Core's stable prefix into the prompt cache
    setTimeout(() => void core?.warmPrefix(), 5000);
  },
});
