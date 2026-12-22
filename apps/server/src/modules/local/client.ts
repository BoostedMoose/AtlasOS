// HTTP side of the local model: one streamed chat request, and probes that find out what a server is
// (llama.cpp, Ollama, LM Studio or any OpenAI-compatible one), what it has loaded and how much context it gives.
import type { ChatMessage, ChatResult, ChatTool } from '../../kernel/services.ts';
import { openAiMessage } from '../attachments/image.ts';
import { ChatAssembler, sseData } from './stream.ts';

export class LocalModelError extends Error {
  /** down: no answer; context: the prompt is larger than the context; http: other refusal; aborted: stopped by the caller */
  code: 'down' | 'context' | 'http' | 'aborted' | 'timeout';
  constructor(code: LocalModelError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export const normalizeBaseUrl = (url: string) => url.trim().replace(/\/+$/, '').replace(/\/v1$/, '');

export interface ChatRequest {
  baseUrl: string;
  model: string;
  messages: ChatMessage[];
  tools?: ChatTool[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  onThinking?: (text: string) => void;
  think?: boolean;
  json?: boolean;
  server?: ServerKind;
  /** abort when the server sends nothing for this long; the first token may take long after a cold start */
  firstTokenTimeoutMs?: number;
  idleTimeoutMs?: number;
}

export async function chatRequest(req: ChatRequest): Promise<ChatResult & { promptPerSec?: number }> {
  const base = normalizeBaseUrl(req.baseUrl);
  const body: Record<string, unknown> = {
    model: req.model || 'local',
    messages: req.messages.map(openAiMessage),
    stream: true,
    stream_options: { include_usage: true },
    cache_prompt: true,
  };
  if (req.tools?.length) body.tools = req.tools;
  if (req.maxTokens) body.max_tokens = req.maxTokens;
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.think !== undefined) {
    body.chat_template_kwargs = { enable_thinking: req.think };
    if (!req.think && req.server === 'ollama') body.reasoning_effort = 'none';
  }
  if (req.json) body.response_format = { type: 'json_object' };

  const watchdog = new AbortController();
  const signal = req.signal ? AbortSignal.any([req.signal, watchdog.signal]) : watchdog.signal;
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const arm = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => { timedOut = true; watchdog.abort(); }, ms);
  };
  arm(req.firstTokenTimeoutMs ?? 240_000);

  const started = Date.now();
  const asm = new ChatAssembler(req.onDelta, req.onThinking);
  try {
    let res: Response;
    try {
      res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body), signal,
      });
    } catch (e) {
      if (req.signal?.aborted) throw new LocalModelError('aborted', 'Stopped.');
      if (timedOut) throw new LocalModelError('timeout', `The local model at ${base} did not start answering in time.`);
      throw new LocalModelError('down', `The local model at ${base} does not answer (${(e as Error & { cause?: Error }).cause?.message ?? (e as Error).message}).`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let message = text.slice(0, 400);
      try {
        const j = JSON.parse(text);
        message = j.error?.message ?? j.error ?? j.message ?? message;
      } catch { /* plain text */ }
      if (/context|n_ctx|too long|exceed/i.test(String(message))) throw new LocalModelError('context', `The conversation is larger than the model's context (${message}).`);
      throw new LocalModelError('http', `The local model refused the request (HTTP ${res.status}: ${message}).`);
    }
    if (!res.body) throw new LocalModelError('http', 'The local model sent an empty answer.');
    const ctype = res.headers.get('content-type') ?? '';
    if (!ctype.includes('event-stream')) {
      asm.push(await res.json());
    } else {
      for await (const data of sseData(res.body as unknown as AsyncIterable<Uint8Array>)) {
        arm(req.idleTimeoutMs ?? 90_000);
        let chunk: unknown;
        try { chunk = JSON.parse(data); } catch { continue; }
        asm.push(chunk);
      }
    }
  } catch (e) {
    if (e instanceof LocalModelError) throw e;
    if (req.signal?.aborted) throw new LocalModelError('aborted', 'Stopped.');
    if (timedOut) throw new LocalModelError('timeout', 'The local model stopped sending in the middle of an answer.');
    throw new LocalModelError('http', `The local model's answer broke off (${(e as Error).message}).`);
  } finally {
    clearTimeout(timer);
  }

  const out = asm.result();
  const seconds = (Date.now() - started) / 1000;
  let tokensPerSec = out.timings?.predictedPerSec;
  if (!tokensPerSec && asm.firstTokenAt && out.usage.completionTokens > 1) {
    const s = (Date.now() - asm.firstTokenAt) / 1000;
    if (s > 0.2) tokensPerSec = out.usage.completionTokens / s;
  }
  return {
    content: out.content,
    toolCalls: out.toolCalls,
    usage: out.usage,
    tokensPerSec: tokensPerSec ? Math.round(tokensPerSec * 10) / 10 : undefined,
    reasoning: out.reasoning || undefined,
    finishReason: out.finishReason ?? undefined,
    seconds: Math.round(seconds * 10) / 10,
    promptPerSec: out.timings?.promptPerSec,
  };
}

// ── probes ──

export type ServerKind = 'llama.cpp' | 'ollama' | 'lmstudio' | 'openai';

export interface ProbeResult {
  baseUrl: string;
  up: boolean;
  /** answers, but is still loading the model */
  loading?: boolean;
  server?: ServerKind;
  /** models the server offers */
  models: string[];
  /** models it has in memory now, when it says so */
  loaded: string[];
  /** models that take pictures, as far as the server says */
  vision?: string[];
  contextTokens?: number;
  vramGb?: number;
  reason?: string;
}

async function getJson(url: string, ms: number): Promise<{ status: number; json?: any }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
  let json: any;
  try { json = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, json };
}

const gb = (bytes: unknown) => (typeof bytes === 'number' && bytes > 0 ? Math.round((bytes / 1024 ** 3) * 10) / 10 : undefined);

/** Quick liveness check. */
export async function health(baseUrl: string, kind?: ServerKind, ms = 3000): Promise<{ up: boolean; loading?: boolean; reason?: string }> {
  const base = normalizeBaseUrl(baseUrl);
  try {
    if (kind === 'llama.cpp' || !kind) {
      const r = await getJson(`${base}/health`, ms);
      if (r.status === 200) return { up: true };
      if (r.status === 503) return { up: false, loading: true, reason: 'The model server is still loading the model.' };
      if (kind === 'llama.cpp') return { up: false, reason: `The model server answers with HTTP ${r.status}.` };
    }
    const r = await getJson(`${base}/v1/models`, ms);
    if (r.status === 200) return { up: true };
    return { up: false, reason: `The model server answers with HTTP ${r.status}.` };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    if (err.name === 'TimeoutError') return { up: false, reason: `No answer from ${base} within ${ms / 1000} s.` };
    return { up: false, reason: `Nothing answers at ${base}${err.cause?.code ? ` (${err.cause.code})` : ''}.` };
  }
}

/** Full probe: what kind of server, which models, context size, VRAM where the server reports it. */
export async function probe(baseUrl: string, ms = 2500): Promise<ProbeResult> {
  const base = normalizeBaseUrl(baseUrl);
  const out: ProbeResult = { baseUrl: base, up: false, models: [], loaded: [] };
  const h = await health(base, undefined, ms);
  if (!h.up) return { ...out, loading: h.loading, reason: h.reason };
  out.up = true;
  const models = await getJson(`${base}/v1/models`, ms).catch(() => ({ status: 0, json: undefined }));
  const list: any[] = models.json?.data ?? models.json?.models ?? [];
  out.models = [...new Set(list.map((m) => String(m.id ?? m.name ?? m.model ?? '')).filter(Boolean))];

  const props = await getJson(`${base}/props`, ms).catch(() => undefined);
  if (props?.status === 200 && props.json && (props.json.default_generation_settings || props.json.total_slots)) {
    out.server = 'llama.cpp';
    out.contextTokens = Number(props.json.default_generation_settings?.n_ctx ?? props.json.n_ctx) || undefined;
    const alias = props.json.model_alias ?? props.json.model_path;
    out.loaded = alias ? [String(alias)] : out.models.slice(0, 1);
    out.vision = props.json.modalities?.vision ? [...new Set([...out.loaded, ...out.models])] : [];
    if (!out.contextTokens) {
      const meta = list[0]?.meta;
      if (meta?.n_ctx) out.contextTokens = Number(meta.n_ctx);
    }
    return out;
  }
  const version = await getJson(`${base}/api/version`, ms).catch(() => undefined);
  if (version?.status === 200 && version.json?.version) {
    out.server = 'ollama';
    const ps = await getJson(`${base}/api/ps`, ms).catch(() => undefined);
    const running: any[] = ps?.json?.models ?? [];
    out.loaded = running.map((m) => String(m.name ?? m.model));
    out.vramGb = gb(running.reduce((s, m) => s + (Number(m.size_vram) || 0), 0));
    const ctx = Number(running[0]?.context_length);
    if (ctx) out.contextTokens = ctx;
    out.vision = [];
    await Promise.all(out.models.slice(0, 40).map(async (model) => {
      const r = await fetch(`${base}/api/show`, { method: 'POST', body: JSON.stringify({ model }), signal: AbortSignal.timeout(ms) }).then((x) => x.json() as Promise<{ capabilities?: string[] }>).catch(() => undefined);
      if (r?.capabilities?.includes('vision')) out.vision!.push(model);
    }));
    return out;
  }
  const lms = await getJson(`${base}/api/v0/models`, ms).catch(() => undefined);
  if (lms?.status === 200 && Array.isArray(lms.json?.data)) {
    out.server = 'lmstudio';
    const loaded = lms.json.data.filter((m: any) => m.state === 'loaded');
    out.loaded = loaded.map((m: any) => String(m.id));
    out.vision = lms.json.data.filter((m: any) => m.type === 'vlm').map((m: any) => String(m.id));
    const ctx = Number(loaded[0]?.loaded_context_length ?? loaded[0]?.max_context_length);
    if (ctx) out.contextTokens = ctx;
    return out;
  }
  out.server = 'openai';
  return out;
}

/** A short display name: last path segment, without the GGUF noise. */
export function shortModelName(name: string): string {
  const last = name.split(/[\\/]/).pop() ?? name;
  return last.replace(/-GGUF/i, '').replace(/\.gguf$/i, '').replace(/-0000\d-of-0000\d/, '') || name;
}
