// Gateway: other services in the owner's network use Atlas and the models here, over the OpenAI chat API (/v1) and as
// MCP tools (/mcp). Off until the owner switches it on. A service gets in with a key of its own and from a private
// address only; what it may do is decided by the key and enforced in the action registry (kernel/servicerights.ts).
// These routes know no cookie and no sign-in, and a signed-in browser gains nothing on them.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Json, ServiceLevel } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { SERVICE_ACTIONS, serviceRule } from '../../kernel/servicerights.ts';
import type { ChatResult } from '../../kernel/services.ts';
import { interfaceAddresses } from '../access/guard.ts';
import { waitText } from '../access/lockout.ts';
import { comingIn, DEPTH_HEADER, MAX_DEPTH } from '../connections/depth.ts';
import { OWNER_WORK } from '../core/guests.ts';
import { KeyStore } from './keys.ts';
import type { KeyRecord, KeySettings } from './keys.ts';
import { BusyError, Lane, RateLimit, WrongKeys } from './limits.ts';
import { answerMcp } from './mcp.ts';
import { addressRank, isPrivateAddress, outsider, plainIp } from './net.ts';
import { ApiError, chunks, completion, modelId, modelName, parseChat } from './openai.ts';
import type { ChatCall } from './openai.ts';
import { Talks } from './talks.ts';
import type { TalkLog } from './talks.ts';

const MAX_BODY = 2 * 1024 * 1024;
/** answers of one key being written at the same time */
const AT_ONCE = 3;
const LOCAL_ANSWER = 4096;
/** a stream that has nothing to say yet starts anyway after this long, so the service does not give up */
const PATIENCE_MS = 5000;
const LEVELS: ServiceLevel[] = ['talk', 'read', 'act'];
const DEFAULT_PER_MINUTE = 20;

interface Guest { key: KeyRecord; caller: Caller }

const header = (req: FastifyRequest, name: string) => { const v = req.headers[name]; return Array.isArray(v) ? v[0] : v; };

async function readBody(req: FastifyRequest): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of (req.body ?? req.raw) as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_BODY) throw new ApiError(413, 'The request is too large (2 MB at most).');
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new ApiError(400, 'The request is not valid JSON.'); }
}

/** What a service is told about a failure; the owner finds the exact words in the conversation. */
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  if (e instanceof BusyError) return new ApiError(503, `${e.message} Try again later.`, { code: 'busy', retryAfter: 30 });
  if (e instanceof ActionError) return new ApiError(400, e.message);
  const code = (e as { code?: string }).code;
  if (code === 'context') return new ApiError(400, 'The conversation is larger than the context of this model.', { code: 'context_length_exceeded', param: 'messages' });
  if (code === 'tools') return new ApiError(400, (e as Error).message, { param: 'tools' });
  if (code === 'limit') return new ApiError(503, 'The subscription limit of this model is reached for now.', { code: 'limit', retryAfter: 600 });
  return new ApiError(503, 'The model did not answer.', { code: 'unavailable', retryAfter: 30 });
}

function create(ctx: ModuleContext) {
  const { config, actions } = ctx;
  const keys = new KeyStore(ctx.dataDir());
  const talks = new Talks(ctx.db, (m) => ctx.store.service(m));
  const rate = new RateLimit();
  const wrong = new WrongKeys();
  const lane = new Lane(() => ctx.use('localModel')?.busy?.().some((p) => OWNER_WORK.has(p)) ?? false);
  /** answers being written, so revoking a key or switching off ends them */
  const open = new Map<AbortController, { key: string; talk?: string }>();
  const enabled = () => config.value.gateway?.enabled === true;

  if (keys.problem) ctx.store.notice('The keys of connected services were reset', keys.problem, undefined, { key: 'gateway:keys', level: 2 });

  const halt = (what: { key?: string; talk?: string } = {}) => {
    let n = 0;
    for (const [abort, o] of open) if ((!what.key || o.key === what.key) && (!what.talk || o.talk === what.talk)) { abort.abort(); n++; }
    return n;
  };
  config.onChange((_c, changed) => { if (changed.includes('gateway') && !enabled()) halt(); });
  ctx.onStop(() => { halt(); keys.flush(); });

  actions.projectId = (ref) => ctx.use('projects')?.resolve(ref)?.id;
  actions.services = (id) => {
    const k = enabled() ? keys.get(id) : undefined;
    return k && !keys.expired(k) ? { name: k.name, level: k.level, actions: k.actions, projects: k.projects } : undefined;
  };

  // ── the door ──

  function enter(req: FastifyRequest, reply: FastifyReply): Guest {
    // the access module refreshes a browser's sign-in cookie on any response; not on these
    reply.removeHeader('set-cookie');
    const ip = plainIp(req.ip);
    const from = outsider(ip, req.headers);
    if (from) {
      ctx.log.warn(`refused a service request from outside the private network (${from.replace(/[^\w.:-]/g, '').slice(0, 60)})`);
      throw new ApiError(403, 'AtlasOS answers services only inside the private network or the VPN.');
    }
    if (!enabled()) throw new ApiError(404, 'Access for other services is switched off in AtlasOS (Settings → Connections).');
    const locked = wrong.lockedFor(ip);
    if (locked) throw new ApiError(429, `Too many wrong keys from this address. Try again in ${waitText(locked)}.`, { code: 'locked', retryAfter: Math.ceil(locked / 1000) });
    const given = /^Bearer +(\S+) *$/i.exec(header(req, 'authorization') ?? '')?.[1];
    if (!given) throw new ApiError(401, 'A key is needed: "Authorization: Bearer <key>". The owner makes one in AtlasOS under Settings → Connections.', { code: 'invalid_api_key' });
    const key = keys.find(given);
    if (!key) {
      const lock = wrong.fail(ip, given);
      ctx.log.warn(`wrong service key from ${ip}${lock ? `; locked for ${waitText(lock)}` : ''}`);
      throw new ApiError(401, 'This key is not valid.', { code: 'invalid_api_key' });
    }
    if (keys.expired(key)) throw new ApiError(401, 'This key has expired.', { code: 'invalid_api_key' });
    const wait = rate.take(key.id, key.perMinute);
    if (wait) throw new ApiError(429, `This key may send ${key.perMinute} requests per minute. Try again in ${waitText(wait)}.`, { code: 'rate_limit_exceeded', retryAfter: Math.ceil(wait / 1000) });
    const depth = comingIn(req.headers[DEPTH_HEADER]);
    if (depth >= MAX_DEPTH) throw new ApiError(508, 'Refused: AtlasOS and the connected services are calling each other in a circle.', { code: 'loop' });
    keys.touch(key, ip);
    return { key, caller: { kind: 'service', service: key.id, depth } };
  }

  function refuse(reply: FastifyReply, e: unknown) {
    if (!(e instanceof ApiError)) ctx.log.error('service request failed', e);
    const err = toApiError(e);
    if (err.retryAfter) reply.header('Retry-After', String(err.retryAfter));
    if (err.status === 401) reply.header('WWW-Authenticate', 'Bearer');
    // the body may not have been read
    return reply.header('Connection', 'close').header('Cache-Control', 'no-store').code(err.status).send(err.body());
  }

  const route = (method: 'GET' | 'POST' | 'DELETE', path: string, handler: (req: FastifyRequest, reply: FastifyReply, guest: Guest) => unknown) =>
    // raw: the key is checked before a byte of the body is read
    ctx.http.route(method, path, async (req, reply) => {
      try { return await handler(req, reply, enter(req, reply)); } catch (e) {
        if (reply.raw.headersSent) { reply.raw.end(); return reply; }
        return refuse(reply, e);
      }
    }, { public: true, raw: true });

  // ── models ──

  const modelsOf = (k: KeyRecord) => [
    ...(ctx.use('core') ? ['core'] : []),
    ...(k.local && ctx.use('localModel') && config.value.providers.local.enabled ? ['local'] : []),
    ...(k.claude && config.value.providers.claude.enabled ? ['claude'] : []),
    ...(k.codex && config.value.providers.codex.enabled ? ['codex'] : []),
  ];
  const modelInfo = (id: string) => ({ id: modelName(id), object: 'model', created: 0, owned_by: 'atlasos' });

  route('GET', '/v1/models', (_req, _reply, { key }) => ({ object: 'list', data: modelsOf(key).map(modelInfo) }));
  route('GET', '/v1/models/:id', (req, _reply, { key }) => {
    const id = modelId((req.params as { id: string }).id);
    if (!modelsOf(key).includes(id)) throw noModel(id);
    return modelInfo(id);
  });
  const noModel = (id: string) => new ApiError(404, `The model "${id.slice(0, 60)}" does not exist here or this key may not use it.`, { code: 'model_not_found', param: 'model' });

  // ── answers ──

  async function answer(call: ChatCall, { key, caller }: Guest, signal: AbortSignal, log: TalkLog, show: (text: string) => void): Promise<ChatResult> {
    const lm = ctx.use('localModel');
    const local = <T>(job: (signal: AbortSignal, begun: () => void) => Promise<T>) => lane.run(key.id, signal, job);
    if (call.model === 'core') {
      const core = ctx.use('core')!;
      const state = await core.ready({ allowClaude: key.claude });
      if (!state.ok) throw Object.assign(new Error(state.reason ?? 'Atlas cannot answer now.'), { code: 'unavailable' });
      const system = call.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      const respond = (sig: AbortSignal, begun: () => void) => core.respond({
        caller, service: key.name, ...(system ? { instructions: system } : {}),
        messages: call.messages.filter((m) => m.role !== 'system'), ...(call.tools.length ? { tools: call.tools, parallelCalls: call.parallelCalls } : {}),
        maxTokens: call.maxTokens, temperature: call.temperature, allowClaude: key.claude, signal: sig,
        onDelta: (t) => { begun(); show(t); },
        onAction: (step) => { begun(); log.action(step.name, step.params, step.ok, step.error, step.id); },
      });
      return state.via === 'local' ? local(respond) : respond(signal, () => {});
    }
    const shared = { messages: call.messages, temperature: call.temperature, json: call.json || undefined, purpose: 'service' };
    if (call.model === 'local') {
      if (!lm?.available()) throw Object.assign(new Error(lm?.info?.().reason ?? 'The local model is not available.'), { code: 'unavailable' });
      const max = Math.min(LOCAL_ANSWER, Math.floor((lm.info?.().contextTokens ?? 8192) / 4));
      return local((sig, begun) => lm.chat({
        ...shared, tools: call.tools.length ? call.tools : undefined, maxTokens: Math.min(call.maxTokens ?? max, max), think: false, signal: sig,
        onDelta: call.stream ? (t) => { begun(); show(t); } : undefined,
      }));
    }
    const chat = call.model === 'claude' ? lm?.claudeChat?.bind(lm) : ctx.use('codexChat')?.chat.bind(ctx.use('codexChat'));
    if (!chat) throw Object.assign(new Error(`${call.model} is not available.`), { code: 'unavailable' });
    return chat({ ...shared, maxTokens: call.maxTokens, signal, onDelta: show });
  }

  route('POST', '/v1/chat/completions', async (req, reply, guest) => {
    const { key } = guest;
    const call = parseChat(await readBody(req));
    if (!modelsOf(key).includes(call.model)) {
      throw call.model === 'core' ? new ApiError(503, 'Atlas cannot be used by other services on this server yet.', { code: 'unavailable', param: 'model' }) : noModel(call.model);
    }
    if (call.tools.length && call.model !== 'core' && call.model !== 'local') {
      throw new ApiError(400, `The model "${call.model}" takes no tools here. Leave "tools" out, or use the model "atlas".`, { param: 'tools' });
    }
    if (call.model === 'core' && !call.messages.some((m) => m.role === 'user')) throw new ApiError(400, '"messages" holds no message of the role "user".', { param: 'messages' });
    if (call.json && (call.model === 'core' || call.model === 'codex')) throw new ApiError(400, `The model "${modelName(call.model)}" cannot promise JSON. Leave "response_format" out.`, { param: 'response_format' });
    if ([...open.values()].filter((o) => o.key === key.id).length >= AT_ONCE) throw new ApiError(429, `This key may have ${AT_ONCE} requests open at the same time.`, { code: 'rate_limit_exceeded', retryAfter: 10 });

    const abort = new AbortController();
    reply.raw.on('close', () => { if (!reply.raw.writableEnded) abort.abort(); });
    const log = talks.chat(key, call.model, call.messages);
    open.set(abort, { key: key.id, talk: log.id });
    const id = `chatcmpl-${log.id}-${Date.now().toString(36)}`;
    const created = Math.floor(Date.now() / 1000);
    const part = chunks(id, created, modelName(call.model), call.includeUsage);
    const send = (data: unknown) => { reply.raw.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`); };
    let streaming = false;
    const start = () => {
      if (streaming || abort.signal.aborted) return;
      streaming = true;
      reply.hijack();
      const headers = reply.getHeaders();
      delete headers['set-cookie'];
      reply.raw.writeHead(200, { ...headers as Record<string, string>, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      send(part.start());
    };
    let quiet: NodeJS.Timeout | undefined;
    if (call.stream) quiet = setInterval(() => { start(); if (streaming) reply.raw.write(': still working\n\n'); }, PATIENCE_MS);
    let shown = '';
    try {
      const result = await answer(call, guest, abort.signal, log, (text) => {
        log.show(text);
        if (!call.stream || !text) return;
        start();
        shown += text;
        send(part.text(text));
      });
      if (!call.parallelCalls) result.toolCalls = result.toolCalls.slice(0, 1);
      log.answer(result.content, { reasoning: result.reasoning, model: result.model, calls: result.toolCalls });
      if (!call.stream) return completion(id, created, modelName(call.model), result);
      start();
      if (!shown && result.content) send(part.text(result.content));
      for (const c of part.end(result)) send(c);
      send('[DONE]');
      reply.raw.end();
      return reply;
    } catch (e) {
      const gone = abort.signal.aborted;
      const why = gone ? (reply.raw.destroyed ? 'The service closed the connection before the answer was done.' : 'Ended by the owner.') : (e as Error).message;
      log.error(why);
      if (!gone && !(e instanceof ApiError) && !(e instanceof BusyError)) ctx.log.warn(`no answer for "${key.name}":`, why);
      const err = gone ? new ApiError(503, 'The request was ended by AtlasOS.', { code: 'ended' }) : toApiError(e);
      if (!streaming) throw err;
      send(err.body());
      reply.raw.end();
      return reply;
    } finally {
      clearInterval(quiet);
      open.delete(abort);
      log.end();
    }
  });

  // ── MCP ──

  route('POST', '/mcp', async (req, reply, { key, caller }) => {
    const body = await readBody(req);
    reply.hijack();
    reply.raw.setHeader('Cache-Control', 'no-store');
    reply.raw.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      await answerMcp(req, reply, body, { actions, caller, version: ctx.http.version, log: () => talks.mcp(key), fail: (what, e) => ctx.log.error(`${what} for "${key.name}" failed`, e) });
    } catch (e) {
      ctx.log.error('MCP request failed', e);
      if (!reply.raw.headersSent) reply.raw.writeHead(500, { 'Content-Type': 'application/json' });
      if (!reply.raw.writableEnded) reply.raw.end('{"jsonrpc":"2.0","error":{"code":-32603,"message":"Internal error"},"id":null}');
    }
    return reply;
  });
  // no stream of the server's own and no sessions, so the protocol asks for 405
  for (const method of ['GET', 'DELETE'] as const) {
    route(method, '/mcp', (_req, reply) => reply.header('Allow', 'POST').code(405).send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }));
  }
  for (const method of ['GET', 'POST'] as const) {
    route(method, '/v1/*', () => { throw new ApiError(404, 'AtlasOS offers /v1/models and /v1/chat/completions.', { code: 'unknown_url' }); });
  }

  // ── what the owner sets ──

  const view = (k: KeyRecord): Json => ({
    id: k.id, name: k.name, ends: k.ends, level: k.level, actions: k.actions, projects: k.projects, local: k.local, claude: k.claude, codex: k.codex,
    perMinute: k.perMinute, createdAt: k.createdAt, expiresAt: k.expiresAt ?? null, expired: keys.expired(k), lastUsed: k.lastUsed ?? null, lastIp: k.lastIp ?? null,
  });

  /** Settings of a key from the parameters; what is left out stays as it was (or the careful default). */
  function settings(p: Record<string, Json>, old?: KeyRecord): KeySettings {
    const name = p.name === undefined && old ? old.name : String(p.name ?? '').replace(/\s+/g, ' ').trim();
    if (!name || name.length > 60) throw new ActionError('Give the service a name of at most 60 characters.');
    if (keys.list().some((k) => k !== old && k.name.toLowerCase() === name.toLowerCase())) throw new ActionError(`There is already a key named "${name}". Use one key per service, each with its own name.`);
    const level = (p.level ?? old?.level ?? 'talk') as ServiceLevel;
    if (!LEVELS.includes(level)) throw new ActionError('The level must be talk, read or act.');
    const strings = (v: Json | undefined, was: string[] | undefined, what: string): string[] => {
      if (v === undefined || v === null) return was ?? [];
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new ActionError(`"${what}" must be a list of names.`);
      return [...new Set(v as string[])];
    };
    const single = strings(p.actions, old?.actions, 'actions');
    for (const a of single) if (!serviceRule(a)) throw new ActionError(`"${a}" cannot be opened to a service.`);
    const projects = strings(p.projects, old?.projects, 'projects').map((ref) => {
      if (old?.projects.includes(ref)) return ref;
      const id = actions.projectId(ref);
      if (!id) throw new ActionError(`Project "${ref}" was not found.`);
      return id;
    });
    const perMinute = p.perMinute === undefined ? old?.perMinute ?? DEFAULT_PER_MINUTE : Number(p.perMinute);
    if (!Number.isInteger(perMinute) || perMinute < 1 || perMinute > 600) throw new ActionError('Requests per minute must be a whole number from 1 to 600.');
    let expiresAt = old?.expiresAt;
    if (p.days !== undefined && p.days !== null) {
      const days = Number(p.days);
      if (!Number.isFinite(days) || days < 0 || days > 3650) throw new ActionError('The number of days must be from 0 (no end) to 3650.');
      expiresAt = days ? Date.now() + days * 86_400_000 : undefined;
    }
    const flag = (v: Json | undefined, was = false) => (v === undefined ? was : v === true);
    return { name, level, actions: single, projects: [...new Set(projects)], local: flag(p.local, old?.local), claude: flag(p.claude, old?.claude), codex: flag(p.codex, old?.codex), perMinute, ...(expiresAt ? { expiresAt } : {}) };
  }

  const need = (id: Json | undefined) => {
    const k = keys.get(String(id));
    if (!k) throw new ActionError('This key does not exist (any more).');
    return k;
  };
  const own = { audience: 'owner', handover: false } as const;
  const text = (description: string) => ({ type: 'string' as const, description });
  const keyParams = {
    name: text('the service, e.g. Home Assistant'),
    level: { type: 'string' as const, enum: LEVELS as string[], description: 'talk: no actions (default). read: look things up. act: also change things' },
    actions: { type: 'array' as const, items: { type: 'string' }, description: 'single actions beyond the level' },
    projects: { type: 'array' as const, items: { type: 'string' }, description: 'the only projects it may touch; empty: all' },
    local: { type: 'boolean' as const, description: 'may use the plain local model as "local", without Atlas, its rules and its abilities' },
    claude: { type: 'boolean' as const, description: 'may use Claude, which counts against the subscription' },
    codex: { type: 'boolean' as const, description: 'may use Codex, which counts against the subscription' },
    perMinute: { type: 'number' as const, description: 'requests per minute, default 20' },
    days: { type: 'number' as const, description: 'expires after so many days; 0: never' },
  };

  ctx.action({
    name: 'gateway.status', ...own,
    description: 'Whether other services may use AtlasOS, under which addresses, which models they find and which actions a key can be given.',
    handler: async () => {
      const s = config.value.server;
      const core = ctx.use('core');
      const hosts = interfaceAddresses().filter((a) => a.includes('.') && !a.startsWith('127.') && !a.startsWith('169.254.') && isPrivateAddress(a)).sort((a, b) => addressRank(a) - addressRank(b));
      return {
        enabled: enabled(), port: s.port, https: s.https, httpsPort: s.httpsPort, local: s.host === '127.0.0.1' || s.host === 'localhost',
        machine: config.value.machine.name, hosts, core: core ? await core.ready({ allowClaude: false }).then((r) => ({ ok: r.ok, reason: r.reason ?? null })) : null,
        actions: actions.list().filter((a) => a.audience === 'core' && serviceRule(a.name)).map((a) => {
          const { needs, single, scope } = SERVICE_ACTIONS[a.name];
          return { name: a.name, description: a.description, needs, single: single ?? null, projects: scope === 'project', free: scope === 'free' };
        }),
      };
    },
  });
  ctx.action({
    name: 'gateway.enable', ...own, description: 'Let other services use AtlasOS with their keys, or stop it for all of them at once.',
    params: { type: 'object', properties: { on: { type: 'boolean', description: 'true: on' } }, required: ['on'] },
    handler: (p) => {
      const file = config.file.gateway;
      config.set('gateway', { ...(file && typeof file === 'object' ? file as Record<string, Json> : {}), enabled: p.on === true });
      return { enabled: enabled() };
    },
  });
  ctx.action({ name: 'gateway.keys', ...own, description: 'The keys of the services, without the keys themselves.', handler: () => keys.list().map(view) });
  ctx.action({
    name: 'gateway.create', ...own, description: 'Make a key for one service. The key is in the answer and is never shown again.',
    params: { type: 'object', properties: keyParams, required: ['name'] },
    handler: (p) => {
      const { key, record } = keys.create(settings(p));
      ctx.log.info(`key made for "${record.name}" (${record.id}, ${record.level})`);
      return { key, service: view(record) };
    },
  });
  ctx.action({
    name: 'gateway.update', ...own, description: 'Change what a key allows; it applies from the next request and to actions of a running one.',
    params: { type: 'object', properties: { id: text('id of the key'), ...keyParams }, required: ['id'] },
    handler: (p) => {
      const old = need(p.id);
      return view(keys.update(old.id, settings(p, old))!);
    },
  });
  ctx.action({
    name: 'gateway.revoke', ...own, description: 'Revoke a key: the service is out at once, and what it is waiting for ends.',
    params: { type: 'object', properties: { id: text('id of the key') }, required: ['id'] },
    handler: (p) => {
      const k = need(p.id);
      keys.revoke(k.id);
      halt({ key: k.id });
      ctx.log.info(`key of "${k.name}" (${k.id}) revoked`);
      return { ok: true };
    },
  });
  ctx.action({
    name: 'gateway.test', ...own, description: 'Check whether a service can get in and what it would find. With the key itself (just made), a real request is sent.',
    params: { type: 'object', properties: { id: text('id of the key'), key: text('the key, right after it was made') }, required: ['id'] },
    handler: async (p) => {
      const k = need(p.id);
      const no = (message: string) => ({ ok: false, message });
      if (!enabled()) return no('Access for other services is switched off, so this key does not work now.');
      if (keys.expired(k)) return no('This key has expired. Change its end date or make a new one.');
      if (p.key) {
        const s = config.value.server;
        const host = ['0.0.0.0', '::', ''].includes(s.host) ? '127.0.0.1' : s.host;
        const res = await fetch(`http://${host.includes(':') ? `[${host}]` : host}:${s.port}/v1/models`, { headers: { authorization: `Bearer ${String(p.key)}` }, signal: AbortSignal.timeout(5000) })
          .then(async (r) => ({ status: r.status, body: await r.json() as { error?: { message?: string } } })).catch((e: Error) => ({ status: 0, body: { error: { message: e.message } } }));
        if (res.status !== 200) return no(`The test request was refused: ${res.body.error?.message ?? `HTTP ${res.status}`}`);
      }
      const found = modelsOf(k);
      const notes: string[] = [];
      const core = ctx.use('core');
      if (!core) notes.push('Atlas itself is not open to services on this server yet.');
      else { const r = await core.ready({ allowClaude: k.claude }); if (!r.ok) notes.push(`Atlas cannot answer right now: ${r.reason ?? 'no reason given'}`); }
      const count = actions.listFor({ kind: 'service', service: k.id }).length;
      return {
        ok: true,
        message: [`${p.key ? 'The key works.' : 'The key is ready.'} Models: ${found.join(', ') || 'none'}. Actions: ${count || 'none'}.`, ...notes, k.lastUsed ? '' : 'The service has not used it yet.'].filter(Boolean).join(' '),
      };
    },
  });
  ctx.action({
    name: 'gateway.talks', ...own, description: 'What services asked and got, newest first.',
    params: { type: 'object', properties: { service: text('id of a key; default all'), limit: { type: 'number', description: 'default 50' } } },
    handler: (p) => talks.list(p.service ? String(p.service) : undefined, Math.min(Math.max(Number(p.limit) || 50, 1), 300)) as unknown as Json,
  });
  ctx.action({
    name: 'gateway.talk', ...own, description: 'One conversation of a service: what it sent, the answers with their reasoning, and the actions that ran.',
    params: { type: 'object', properties: { id: text('conversation id') }, required: ['id'] },
    handler: (p) => talks.entries(String(p.id)) as unknown as Json,
  });
  ctx.action({
    name: 'gateway.stop', ...own, description: 'Stop the answer a service is getting now. The service is told that the request was ended.',
    params: { type: 'object', properties: { id: text('conversation id') }, required: ['id'] },
    handler: (p) => ({ stopped: halt({ talk: String(p.id) }) > 0 }),
  });
  ctx.action({
    name: 'gateway.forget', ...own, description: 'Delete one conversation of a service.',
    params: { type: 'object', properties: { id: text('conversation id') }, required: ['id'] },
    handler: (p) => {
      const id = String(p.id);
      const ok = talks.remove(id);
      halt({ talk: id });
      return { ok };
    },
  });
}

export default defineModule({
  id: 'gateway',
  name: 'Access for services',
  description: 'Other services in your network use Atlas and the models with keys of their own (OpenAI-compatible API and MCP).',
  order: 210,
  setup: create,
});
