// Local model: the OpenAI-compatible model server on this machine (llama.cpp, Ollama, LM Studio).
// Provides the `localModel` service (streamed chat with tools, utility jobs), keeps the model warm,
// shows it on the map as a `model` thing and in the limits panel with VRAM and tokens per second.
import { execFile } from 'node:child_process';
import type { Json, LimitGauge } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import type { ChatResult, LocalModel, LocalModelInfo } from '../../kernel/services.ts';
import { chatRequest, health, LocalModelError, normalizeBaseUrl, probe, shortModelName } from './client.ts';
import type { ProbeResult, ServerKind } from './client.ts';
import { createClaudeChat } from './claude.ts';
import { extractJson } from './claudemap.ts';

/** utility jobs that opted into the Claude fallback may run on Claude at most this often per hour */
export const UTILITY_CLAUDE_PER_HOUR = 20;
const POLL_MS = 10_000;
const PROBE_MS = 5 * 60_000;
/** a request after this much quiet time is sent to keep the weights hot */
const WARM_IDLE_MS = 20 * 60_000;
const THING_ID = 'model:local';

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
    baseUrl: normalizeBaseUrl(cfg().baseUrl), up: false, loading: false, reason: 'Not checked yet.', models: [], loaded: [],
    lastUse: 0, lastProbe: 0, busy: new Map(), warming: false,
  };

  const modelName = () => cfg().model || st.loaded[0] || st.models[0] || '';
  const contextTokens = () => st.contextTokens || cfg().contextTokens || 8192;

  /** the app holding the GPU, when it is something other than the local model server */
  function foreignGpuHolder(): { id: string; name: string } | undefined {
    const holder = ctx.use('supervisor')?.gpuHolder();
    if (!holder || holder === THING_ID) return undefined;
    const thing = store.things.get(holder);
    const url = typeof thing?.attrs.url === 'string' ? thing.attrs.url : '';
    let sameServer = false;
    try { sameServer = !!url && new URL(url).port === new URL(st.baseUrl).port && new URL(url).port !== ''; } catch { /* not a URL */ }
    if (sameServer || /llama|ollama|lm.?studio|local.?model|vllm/i.test(`${holder} ${thing?.name ?? ''}`)) return undefined;
    return { id: holder, name: thing?.name ?? holder.replace(/^app:/, '') };
  }

  function whyNot(): string | undefined {
    if (!cfg().enabled) return 'The local model is switched off in the settings (providers.local.enabled).';
    if (!st.up) return st.reason ?? 'The local model server does not answer.';
    const holder = foreignGpuHolder();
    if (holder) return `${holder.name} holds the GPU, so the local model cannot run now.`;
    return undefined;
  }

  const available = () => !whyNot();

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
        name, loaded: st.up && !!name, vramGb: st.up ? st.vramGb ?? null : null, contextTokens: contextTokens(), tokensPerSec: st.tokensPerSec ?? null,
        baseUrl: st.baseUrl, server: st.server ?? null,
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
        Object.assign(st, { baseUrl: base, up: false, server: undefined, models: [], loaded: [], contextTokens: undefined, vramGb: undefined, tokensPerSec: undefined });
        full = true;
      }
      if (!cfg().enabled) { st.up = false; st.reason = 'switched off'; show(); return; }
      const wasUp = st.up;
      if (full || !st.up || Date.now() - st.lastProbe > PROBE_MS) {
        const p: ProbeResult = await probe(base);
        st.lastProbe = Date.now();
        Object.assign(st, { up: p.up, loading: !!p.loading, reason: p.reason, server: p.server ?? st.server, models: p.models, loaded: p.loaded });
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
  async function chat(req: Parameters<LocalModel['chat']>[0]): Promise<ChatResult> {
    if (!cfg().enabled) throw new LocalModelError('down', 'The local model is switched off in the settings.');
    const purpose = req.purpose ?? 'other';
    st.busy.set(purpose, (st.busy.get(purpose) ?? 0) + 1);
    st.lastUse = Date.now();
    if (purpose !== 'warm-up') show();
    try {
      const res = await chatRequest({
        baseUrl: st.baseUrl, model: modelName(), messages: req.messages, tools: req.tools, maxTokens: req.maxTokens,
        temperature: req.temperature, signal: req.signal, onDelta: req.onDelta, think: req.think, json: req.json, server: st.server,
      });
      if (res.tokensPerSec && res.usage.completionTokens >= 8) {
        st.tokensPerSec = st.tokensPerSec ? Math.round((st.tokensPerSec * 0.6 + res.tokensPerSec * 0.4) * 10) / 10 : res.tokensPerSec;
      }
      if (!st.up) void check();
      return res;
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
  const claude = createClaudeChat({ config: ctx.config, log: ctx.log, cwd: () => ctx.dataDir() });
  const claudeRuns: number[] = [];

  async function utilityOnClaude(prompt: string, opts: { system?: string; maxTokens?: number; json?: boolean }): Promise<string | null> {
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
      const res = await claude.chat({ messages: [...(system ? [{ role: 'system' as const, content: system }] : []), { role: 'user' as const, content: prompt }], maxTokens: opts.maxTokens ?? 600, purpose: 'utility' });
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
      baseUrl: st.baseUrl, model: modelName(), contextTokens: contextTokens(), up: st.up, reason: whyNot(),
      tokensPerSec: st.tokensPerSec, vramGb: st.vramGb,
    }),
    async utility(prompt, opts = {}) {
      if (available()) {
        try {
          const messages = [
            ...(opts.system ? [{ role: 'system' as const, content: opts.system }] : []),
            { role: 'user' as const, content: prompt },
          ];
          const res = await chat({ messages, maxTokens: opts.maxTokens ?? 600, temperature: 0.2, think: false, json: opts.json, purpose: 'utility' });
          if (res.content) return res.content;
        } catch (e) {
          ctx.log.warn(`utility job failed: ${(e as Error).message}`);
        }
      }
      return opts.fallback ? utilityOnClaude(prompt, opts) : null;
    },
    claudeChat: (req) => claude.chat(req),
    claudeReady: () => claude.ready(),
  };

  const timer = setInterval(() => void check(), POLL_MS);
  ctx.onStop(() => { clearInterval(timer); claude.stop(); });
  ctx.config.onChange((_c, changed) => { if (changed.includes('providers') || changed.includes('machine')) void check(true); });

  return { service, st, check, whyNot, modelName, contextTokens, show };
}

export default defineModule({
  id: 'local',
  name: 'Local model',
  description: 'The model server on this machine (llama.cpp, Ollama, LM Studio): Core, utility jobs and local agents run on it.',
  order: 5,
  setup(ctx) {
    const m = create(ctx);
    ctx.provide('localModel', m.service);
    m.show();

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

    void m.check(true);
  },
});
