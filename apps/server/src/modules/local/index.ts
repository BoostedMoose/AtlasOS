// Local model: AtlasOS's own llama.cpp with the model file from the settings, or another OpenAI-compatible model
// server on this machine (Ollama, LM Studio).
// Provides the `localModel` service (streamed chat with tools, utility jobs), keeps the model warm,
// shows it on the map as a `model` thing and in the limits panel with VRAM and tokens per second.
import { execFile } from 'node:child_process';
import type { Json, LimitGauge } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { tokenPurpose } from '../../kernel/services.ts';
import type { ChatResult, LocalModel, LocalModelInfo } from '../../kernel/services.ts';
import { chatRequest, health, LocalModelError, normalizeBaseUrl, probe, shortModelName } from './client.ts';
import type { ProbeResult, ServerKind } from './client.ts';
import { createClaudeChat } from './claude.ts';
import { extractJson } from './claudemap.ts';
import { Jobs } from './jobs.ts';
import { gpuUsers } from './gpuusers.ts';
import { createOwn } from './own.ts';
import type { Own } from './own.ts';
import { asleepText, createSleep } from './sleep.ts';

/** utility jobs that opted into the Claude fallback may run on Claude at most this often per hour */
export const UTILITY_CLAUDE_PER_HOUR = 20;
const POLL_MS = 10_000;
const PROBE_MS = 5 * 60_000;
/** a request after this much quiet time is sent to keep the weights hot */
const WARM_IDLE_MS = 20 * 60_000;
const THING_ID = 'model:local';
const APP = 'local-model';

/** common local endpoints, in the order they are tried */
const CANDIDATES = [
  'http://127.0.0.1:9931', 'http://127.0.0.1:8080', 'http://127.0.0.1:11434', 'http://127.0.0.1:1234', 'http://127.0.0.1:8000', 'http://127.0.0.1:5000',
];

interface State {
  baseUrl: string;
  up: boolean;
  loading: boolean;
  reason?: string;
  server?: ServerKind;
  models: string[];
  loaded: string[];
  vision: string[];
  contextTokens?: number;
  vramGb?: number;
  tokensPerSec?: number;
  lastUse: number;
  lastProbe: number;
  busy: Map<string, number>;
  warming: boolean;
}

function create(ctx: ModuleContext) {
  const { store } = ctx;
  const cfg = () => ctx.config.value.providers.local;
  const st: State = {
    baseUrl: normalizeBaseUrl(cfg().baseUrl), up: false, loading: false, reason: 'Not checked yet.', models: [], loaded: [], vision: [],
    lastUse: 0, lastProbe: 0, busy: new Map(), warming: false,
  };

  const modelName = () => cfg().model || st.loaded[0] || st.models[0] || '';
  const contextTokens = () => st.contextTokens || cfg().contextTokens || 8192;

  /** the app holding the GPU, when it is something other than the local model server */
  function foreignGpuHolder(except?: string): { id: string; name: string } | undefined {
    const holder = ctx.use('supervisor')?.gpuHolder(except);
    if (!holder || holder === THING_ID) return undefined;
    const thing = store.things.get(holder);
    const url = typeof thing?.attrs.url === 'string' ? thing.attrs.url : '';
    let sameServer = false;
    try { sameServer = !!url && new URL(url).port === new URL(st.baseUrl).port && new URL(url).port !== ''; } catch { /* not a URL */ }
    if (sameServer || /llama|ollama|lm.?studio|local.?model|vllm/i.test(`${holder} ${thing?.name ?? ''}`)) return undefined;
    return { id: holder, name: thing?.name ?? holder.replace(/^app:/, '') };
  }

  function whyNot(): string | undefined {
    if (!cfg().enabled) return 'The local model is switched off (Settings → Models).';
    const asleep = nap.state();
    if (asleep) return asleepText(asleep);
    if (!st.up) return own.why() ?? st.reason ?? 'The local model server does not answer.';
    const holder = foreignGpuHolder();
    if (holder) return `${holder.name} holds the GPU, so the local model cannot run now.`;
    return undefined;
  }

  const available = () => !whyNot();

  const own: Own = createOwn(ctx, {
    answers: async () => { await check(true); return st.up || st.loading; },
    gpuTaken: () => foreignGpuHolder()?.name,
    asleep: () => !!nap.state(),
  });

  // ── asleep ──
  const appState = () => ctx.use('supervisor')?.look(APP)?.state ?? 'stopped';
  /** an agent on this model is at work, also between two of its requests */
  const agentAtWork = () => [...store.sessions.values()].some((s) => s.provider === 'local' && (s.state === 'running' || s.state === 'starting'));
  const requests = () => [...st.busy.entries()].some(([p, n]) => n > 0 && p !== 'warm-up');
  const nap = createSleep({
    db: ctx.db, log: ctx.log,
    running: () => own.status().managed && (appState() === 'running' || appState() === 'starting'),
    busy: () => requests() || agentAtWork() || store.coreState.busy,
    start: () => own.start(),
    stop: async () => { await ctx.use('supervisor')?.stop(APP); await check(true); },
    auto: () => cfg().enabled && cfg().autoSleep,
    app: () => foreignGpuHolder(APP),
    load: () => {
      const s = store.stats.get(ctx.config.value.machine.id);
      // the model's own work must not count: only a measurement from after it
      return s?.gpu && s.ts - st.lastUse > 4000 ? s.gpu.utilPct : undefined;
    },
    users: gpuUsers,
    alive: (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } },
    changed: () => { store.emit(nap?.state() ? 'model.sleep' : 'model.wake', { thing: THING_ID, text: nap?.state() ? asleepText(nap.state()!) : undefined }); show(); },
  });

  // ── VRAM ──
  let lastVram = 0;
  function refreshVram() {
    if (st.server === 'ollama' || Date.now() - lastVram < 60_000) return;
    lastVram = Date.now();
    const gpu = store.stats.get(ctx.config.value.machine.id)?.gpu ?? [...store.stats.values()].find((s) => s.gpu)?.gpu;
    if (gpu && (!gpu.holder || !foreignGpuHolder())) { st.vramGb = Math.round(gpu.vramUsedGb * 10) / 10; return; }
    execFile('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 5000 }, (err, out) => {
      if (err) return;
      const mib = Number(String(out).split('\n')[0]);
      if (mib > 0) { st.vramGb = Math.round((mib / 1024) * 10) / 10; show(); }
    });
  }

  // ── map and limits ──
  let lastLimits = '';
  function show() {
    const why = whyNot();
    const asleep = nap.state();
    const name = modelName();
    const working = [...st.busy.entries()].filter(([, n]) => n > 0).map(([p]) => p);
    const state = !cfg().enabled || !st.up ? 'offline' : why ? 'warn' : working.length ? 'running' : 'ok';
    const summary = why
      ? why
      : working.length
        ? `working for ${working.join(', ')}${st.tokensPerSec ? ` · ${st.tokensPerSec} tok/s` : ''}`
        : `${st.server ?? 'model server'} · ${contextTokens()} tokens context${st.tokensPerSec ? ` · ${st.tokensPerSec} tok/s` : ''}`;
    store.upsert({
      id: THING_ID, kind: 'model', name: name ? shortModelName(name) : 'Local model', parent: `machine:${ctx.config.value.machine.id}`,
      source: ctx.id, state, summary,
      attrs: {
        name, loaded: st.up && !!name && !asleep, vramGb: st.up ? st.vramGb ?? null : null, contextTokens: contextTokens(), tokensPerSec: st.tokensPerSec ?? null,
        baseUrl: st.baseUrl, server: st.server ?? null,
        // for the button: asleep, or could be put to sleep
        asleep: asleep ? { why: asleep.why, by: asleep.by ?? null, until: asleep.until ?? null } : null,
        sleepable: !!asleep || (own.status().managed && (appState() === 'running' || appState() === 'starting')),
      },
    });
    const gauge: LimitGauge = {
      provider: 'local', window: 'local', usedPct: null, seenAt: Date.now(),
      vramGb: st.up ? st.vramGb : undefined, tokensPerSec: st.up ? st.tokensPerSec : undefined, note: why ?? (name ? shortModelName(name) : 'local model'),
    };
    const key = JSON.stringify({ ...gauge, seenAt: 0 });
    if (key !== lastLimits) { lastLimits = key; store.setLimits('local', [gauge]); }
  }

  // ── health, probing, warming ──
  let checking: Promise<void> | undefined;
  async function check(full = false) {
    if (checking) return checking;
    checking = (async () => {
      const base = normalizeBaseUrl(cfg().baseUrl);
      if (base !== st.baseUrl) {
        Object.assign(st, { baseUrl: base, up: false, server: undefined, models: [], loaded: [], vision: [], contextTokens: undefined, vramGb: undefined, tokensPerSec: undefined });
        full = true;
      }
      if (!cfg().enabled) { st.up = false; st.reason = 'switched off'; show(); return; }
      const wasUp = st.up;
      if (full || !st.up || Date.now() - st.lastProbe > PROBE_MS) {
        const p: ProbeResult = await probe(base);
        st.lastProbe = Date.now();
        Object.assign(st, { up: p.up, loading: !!p.loading, reason: p.reason, server: p.server ?? st.server, models: p.models, loaded: p.loaded, vision: p.vision ?? [] });
        if (p.contextTokens) st.contextTokens = p.contextTokens;
        if (p.vramGb !== undefined) st.vramGb = p.vramGb;
      } else {
        const h = await health(base, st.server);
        Object.assign(st, { up: h.up, loading: !!h.loading, reason: h.reason });
      }
      if (st.up) refreshVram();
      if (st.up && !wasUp) {
        ctx.log.info(`local model up at ${base}: ${modelName() || '(no name)'} (${st.server}, ${contextTokens()} tokens context)`);
        store.emit('model.up', { thing: THING_ID, text: shortModelName(modelName()) });
        void warm('start');
      } else if (!st.up && wasUp) {
        store.emit('model.down', { thing: THING_ID, text: st.reason });
      } else if (st.up && Date.now() - st.lastUse > WARM_IDLE_MS && available()) {
        void warm('idle');
      }
      show();
    })().finally(() => { checking = undefined; });
    return checking;
  }

  async function warm(why: string) {
    if (st.warming || !available()) return;
    st.warming = true;
    const t = Date.now();
    try {
      await chat({ messages: [{ role: 'user', content: 'Reply with OK.' }], maxTokens: 2, temperature: 0, think: false, purpose: 'warm-up' });
      ctx.log.info(`warmed (${why}) in ${((Date.now() - t) / 1000).toFixed(1)} s`);
    } catch (e) {
      ctx.log.warn(`warm-up failed: ${(e as Error).message}`);
    } finally {
      st.warming = false;
    }
  }

  // ── chat ──
  const used = (provider: string, model: string, purpose: string, u: ChatResult['usage']) =>
    ctx.use('usage')?.add({ provider, model, purpose: tokenPurpose(purpose), read: u.promptTokens, cached: u.cachedTokens ?? 0, written: u.completionTokens });

  async function chat(req: Parameters<LocalModel['chat']>[0]): Promise<ChatResult> {
    if (!cfg().enabled) throw new LocalModelError('down', 'The local model is switched off (Settings → Models).');
    const purpose = req.purpose ?? 'other';
    st.busy.set(purpose, (st.busy.get(purpose) ?? 0) + 1);
    st.lastUse = Date.now();
    if (purpose !== 'warm-up') show();
    try {
      const res = await chatRequest({
        baseUrl: st.baseUrl, model: req.model || modelName(), messages: req.messages, tools: req.tools, maxTokens: req.maxTokens,
        temperature: req.temperature, signal: req.signal, onDelta: req.onDelta, onThinking: req.onThinking, think: req.think, json: req.json, server: st.server,
      });
      if (res.tokensPerSec && res.usage.completionTokens >= 8) {
        st.tokensPerSec = st.tokensPerSec ? Math.round((st.tokensPerSec * 0.6 + res.tokensPerSec * 0.4) * 10) / 10 : res.tokensPerSec;
      }
      if (!st.up) void check();
      used('local', shortModelName(req.model || modelName()), purpose, res.usage);
      return { ...res, model: req.model || modelName() || undefined };
    } catch (e) {
      if (e instanceof LocalModelError && (e.code === 'down' || e.code === 'timeout')) void check(true);
      throw e;
    } finally {
      st.busy.set(purpose, (st.busy.get(purpose) ?? 1) - 1);
      st.lastUse = Date.now();
      show();
    }
  }

  // ── Claude standing in ──
  const claude = createClaudeChat({ config: ctx.config, log: ctx.log, cwd: () => ctx.dataDir(), used: (model, purpose, u) => used('claude', model, purpose, u) });
  const claudeRuns: number[] = [];
  const jobs = new Jobs(ctx.db, store);
  const asText = (messages: { content: string }[]) => messages.map((m) => m.content).join('\n\n');

  async function utilityOnClaude(prompt: string, opts: { purpose: string; system?: string; maxTokens?: number; json?: boolean }): Promise<string | null> {
    if (ctx.config.value.core.fallback !== 'claude') return null;
    const hourAgo = Date.now() - 3_600_000;
    while (claudeRuns.length && claudeRuns[0]! < hourAgo) claudeRuns.shift();
    if (claudeRuns.length >= UTILITY_CLAUDE_PER_HOUR) {
      ctx.log.info(`utility job skipped: ${UTILITY_CLAUDE_PER_HOUR} jobs ran on Claude in the last hour`);
      return null;
    }
    const r = await claude.ready();
    if (!r.ok) return null;
    claudeRuns.push(Date.now());
    const system = [opts.system ?? '', opts.json ? 'Answer with one JSON object and nothing else.' : ''].filter(Boolean).join('\n\n');
    try {
      const messages = [...(system ? [{ role: 'system' as const, content: system }] : []), { role: 'user' as const, content: prompt }];
      const res = await jobs.record({ purpose: opts.purpose, provider: 'claude', model: claude.model(), prompt: asText(messages) }, () => claude.chat({ messages, maxTokens: opts.maxTokens ?? 600, purpose: 'utility' }));
      ctx.log.info(`utility job ran on Claude (${claudeRuns.length} this hour)`);
      if (!res.content) return null;
      return opts.json ? extractJson(res.content) : res.content;
    } catch (e) {
      ctx.log.warn(`utility job on Claude failed: ${(e as Error).message}`);
      return null;
    }
  }

  const service: LocalModel = {
    available,
    chat,
    info: (): LocalModelInfo => ({
      baseUrl: st.baseUrl, model: modelName(), models: st.models, imageModels: st.vision, contextTokens: contextTokens(), up: st.up, reason: whyNot(),
      tokensPerSec: st.tokensPerSec, vramGb: st.vramGb, ...(nap.state() ? { asleep: { why: nap.state()!.why, by: nap.state()!.by, until: nap.state()!.until } } : {}),
    }),
    makeRoom: (app) => nap.sleep({ why: 'gpu', by: app.name, app: app.id }),
    // an agent in the middle of its work is the owner's to interrupt
    yields: () => cfg().autoSleep && !agentAtWork(),
    busy: () => [...st.busy.entries()].filter(([, n]) => n > 0).map(([p]) => p),
    async utility(prompt, opts) {
      if (available()) {
        try {
          const messages = [
            ...(opts.system ? [{ role: 'system' as const, content: opts.system }] : []),
            { role: 'user' as const, content: prompt },
          ];
          const res = await jobs.record(
            { purpose: opts.purpose, provider: 'local', model: shortModelName(modelName()), prompt: asText(messages) },
            async () => {
              const r = await chat({ messages, maxTokens: opts.maxTokens ?? 600, temperature: 0.2, think: false, json: opts.json, purpose: 'utility' });
              return { ...r, model: r.model && shortModelName(r.model) };
            },
          );
          if (res.content) return res.content;
        } catch (e) {
          ctx.log.warn(`utility job failed: ${(e as Error).message}`);
        }
      }
      return opts.fallback ? utilityOnClaude(prompt, opts) : null;
    },
    claudeChat: (req) => claude.chat(req),
    claudeReady: () => claude.ready(),
    claudeModels: () => claude.models(),
  };

  const timer = setInterval(() => { void check(); void nap.tick(); }, POLL_MS);
  ctx.onStop(() => { clearInterval(timer); claude.stop(); });
  ctx.config.onChange((_c, changed) => { if (changed.includes('providers') || changed.includes('machine')) void check(true); });

  return { service, jobs, st, check, whyNot, modelName, contextTokens, show, own, nap };
}

const instances = new WeakMap<ModuleContext, Own>();

export default defineModule({
  id: 'local',
  name: 'Local model',
  description: 'The model on this machine: Atlas, utility jobs and local agents run on it. AtlasOS runs it with its own llama.cpp, or uses another model server.',
  order: 5,
  setup(ctx) {
    const m = create(ctx);
    instances.set(ctx, m.own);
    ctx.provide('localModel', m.service);
    m.show();

    ctx.action({
      name: 'job.list',
      description: 'The background calls AtlasOS made to a model on its own (summaries, memory, suggestions), newest first.',
      audience: 'owner',
      handler: () => m.jobs.list() as unknown as Json,
    });

    ctx.action({
      name: 'model.status',
      description: 'State of the local model: loaded model, context size, VRAM, tokens per second, or why it is not available.',
      handler: async () => {
        await m.check();
        const why = m.whyNot();
        return {
          ok: !why, model: m.modelName() || null, contextTokens: m.contextTokens(), vramGb: m.st.vramGb ?? null,
          tokensPerSec: m.st.tokensPerSec ?? null, baseUrl: m.st.baseUrl, server: m.st.server ?? null,
          busy: [...m.st.busy.entries()].filter(([, n]) => n > 0).map(([p]) => p),
          ...(why ? { reason: why } : {}),
        };
      },
    });

    ctx.action({
      name: 'model.sleep',
      description: 'Put the local model to sleep so the GPU and memory are free, for some minutes or until it is woken. Atlas then answers on the Claude fallback, if one is set. Only on the owner\'s wish.',
      params: { type: 'object', properties: { minutes: { type: 'number', description: 'wake up by itself after this long; omitted: sleeps until woken' } } },
      handler: (p) => {
        const minutes = p.minutes === undefined || p.minutes === null ? undefined : Number(p.minutes);
        if (minutes !== undefined && !(minutes >= 1 && minutes <= 7 * 24 * 60)) throw new ActionError('"minutes" must be between 1 and 10080.');
        if (!m.own.status().managed) throw new ActionError('Only a model AtlasOS runs itself can sleep. Stop the other model server where it was started.');
        if (!m.nap.state() && m.own.status().state === 'stopped') throw new ActionError('The local model is stopped already.');
        // not waited for: Atlas may be the one who asks, and it finishes its answer first
        m.nap.sleep({ why: 'owner', ...(minutes ? { until: Date.now() + minutes * 60_000 } : {}) })
          .catch((e) => ctx.store.notice('The local model could not be put to sleep', (e as Error).message, THING_ID, { level: 2, key: 'local-model:sleep' }));
        return { asleep: true, message: m.whyNot() ?? '' };
      },
    });

    ctx.action({
      name: 'model.wake',
      description: 'Wake the local model: load it again after it was put to sleep. Takes a minute or more. If an app holds the GPU, the owner is asked first.',
      handler: () => {
        if (!m.nap.state()) return { asleep: false, message: 'The local model is not asleep.' };
        m.nap.wake().catch((e) => ctx.log.warn(`local model not woken: ${(e as Error).message}`));
        return { asleep: false, message: 'The local model is loading.' };
      },
    });

    ctx.action({
      name: 'model.test',
      description: 'Test the local model with one short generation and report how fast it answered.',
      handler: async (): Promise<Json> => {
        await m.check(true);
        const why = m.whyNot();
        if (why) return { ok: false, seconds: null, tokensPerSec: null, reason: why, message: why };
        const t = Date.now();
        try {
          const res = await m.service.chat({
            messages: [{ role: 'user', content: 'Count from 1 to 20, separated by spaces. Only the numbers.' }],
            maxTokens: 80, temperature: 0, think: false, purpose: 'test',
          });
          const seconds = Math.round((Date.now() - t) / 100) / 10;
          const tps = res.tokensPerSec ?? null;
          return {
            ok: true, seconds, tokensPerSec: tps, model: m.modelName(), answer: res.content.slice(0, 120),
            message: `${shortModelName(m.modelName()) || 'The local model'} answered in ${seconds} s${tps ? ` at ${tps} tokens per second` : ''}.`,
          };
        } catch (e) {
          const msg = (e as Error).message;
          return { ok: false, seconds: Math.round((Date.now() - t) / 100) / 10, tokensPerSec: null, reason: msg, message: msg };
        }
      },
    });

    ctx.action({
      name: 'model.detect',
      description: 'Look for local model servers (llama.cpp, Ollama, LM Studio) on the usual ports and list base URL and models.',
      audience: 'owner',
      handler: async () => {
        const urls = [...new Set([m.st.baseUrl, ...CANDIDATES].map(normalizeBaseUrl))];
        const found = await Promise.all(urls.map((u) => probe(u, 2000)));
        return found.filter((p) => p.up || p.loading).map((p) => ({
          baseUrl: p.baseUrl, server: p.server ?? null, model: p.loaded[0] ?? p.models[0] ?? '', models: p.models, loaded: p.loaded,
          contextTokens: p.contextTokens ?? null, current: p.baseUrl === m.st.baseUrl,
          ...(p.loading ? { note: 'still loading the model' } : {}),
        })) as unknown as Json;
      },
    });

    ctx.action({
      name: 'model.files',
      description: 'Model files (.gguf) found on this machine, for the local model AtlasOS runs itself.',
      audience: 'owner',
      handler: async () => (await m.own.files()) as unknown as Json,
    });

    ctx.action({
      name: 'model.runtime',
      description: 'How AtlasOS runs the local model itself: its llama.cpp version, the model file, whether it runs, and what is missing.',
      audience: 'owner',
      handler: () => m.own.status() as unknown as Json,
    });

    ctx.action({
      name: 'model.install',
      description: 'Download the current llama.cpp, the program that runs the local model, into AtlasOS\'s own tools folder, or update it. Only the owner may do this.',
      audience: 'owner',
      handler: async () => {
        try { return (await m.own.install()) as unknown as Json; } catch (e) { throw new ActionError((e as Error).message); }
      },
    });

    void m.check(true);
  },
  ready(ctx) {
    // the server does not wait for a download or for the model to load
    void instances.get(ctx)?.begin();
  },
});
