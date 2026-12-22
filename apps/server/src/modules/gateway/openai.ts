// The part of the OpenAI chat API that self-hosted tools use: what comes in is checked, what goes out is shaped here.
// What AtlasOS cannot honour and would change the answer is refused by name; harmless settings are ignored.
import type { Json } from '@atlas/protocol';
import type { ChatMessage, ChatResult, ChatTool } from '../../kernel/services.ts';

export class ApiError extends Error {
  status: number;
  type: string;
  code: string | null;
  param: string | null;
  retryAfter?: number;
  constructor(status: number, message: string, opts: { type?: string; code?: string; param?: string; retryAfter?: number } = {}) {
    super(message);
    this.status = status;
    this.type = opts.type ?? (status === 401 ? 'authentication_error' : status === 403 ? 'permission_error' : status === 429 ? 'rate_limit_error' : status >= 500 ? 'server_error' : 'invalid_request_error');
    this.code = opts.code ?? null;
    this.param = opts.param ?? null;
    this.retryAfter = opts.retryAfter;
  }
  body() {
    return { error: { message: this.message, type: this.type, param: this.param, code: this.code } };
  }
}

export interface ChatCall {
  model: string;
  /** everything in order, the service's system prompt included */
  messages: ChatMessage[];
  tools: ChatTool[];
  /** false: at most one tool call per answer */
  parallelCalls: boolean;
  stream: boolean;
  includeUsage: boolean;
  json: boolean;
  maxTokens?: number;
  temperature?: number;
}

/** what a service may bring along; the context of the model sets a lower limit for Atlas */
export const MAX_TOOLS = 64;
export const MAX_TOOLS_CHARS = 60_000;
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (message: string, param: string) => new ApiError(400, message, { param });

function textOf(content: unknown, at: string): string {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) throw bad(`${at}.content must be text or a list of text parts.`, at);
  return content.map((part) => {
    if (typeof part === 'string') return part;
    if (obj(part) && (part.type === 'text' || part.type === 'input_text') && typeof part.text === 'string') return part.text;
    throw bad(`${at}.content holds a part of type "${obj(part) ? String(part.type).slice(0, 40) : typeof part}". Only text is supported here.`, at);
  }).join('\n');
}

/** Arguments as a model server takes them back: JSON text of an object. */
function argumentsOf(v: unknown): string {
  if (obj(v)) return JSON.stringify(v);
  const text = typeof v === 'string' ? v.trim() : '';
  if (!text) return '{}';
  try { if (obj(JSON.parse(text))) return text; } catch { /* a model wrote it, so it may be broken */ }
  return JSON.stringify({ unreadable: text });
}

/** Calls and results have to belong together: a result follows the message with its call. */
function checkCalls(messages: ChatMessage[]) {
  let open: string[] = [];
  for (const [i, m] of messages.entries()) {
    const at = `messages[${i}]`;
    if (m.role === 'tool') {
      if (!open.includes(m.tool_call_id!)) throw bad(`${at} is a result, but the message before it holds no call with the id "${m.tool_call_id!.slice(0, 60)}" that waits for one.`, at);
      open = open.filter((id) => id !== m.tool_call_id);
      continue;
    }
    open = (m.tool_calls ?? []).map((c) => c.id);
    if (open.some((id) => !id) || new Set(open).size !== open.length) throw bad(`${at}.tool_calls needs an id for every call, each one different.`, at);
  }
}

function toolsOf(body: Record<string, unknown>): ChatTool[] {
  if (body.tools !== undefined && body.tools !== null && !Array.isArray(body.tools)) throw bad('"tools" must be a list.', 'tools');
  const list = (body.tools ?? []) as unknown[];
  if (list.length > MAX_TOOLS) throw bad(`Too many tools: ${list.length}, at most ${MAX_TOOLS} are possible.`, 'tools');
  const tools = list.map((t, i): ChatTool => {
    const f = obj(t) && t.type === 'function' && obj(t.function) ? t.function : undefined;
    if (!f || typeof f.name !== 'string') throw bad(`tools[${i}] is not a function.`, 'tools');
    if (!TOOL_NAME.test(f.name)) throw bad(`tools[${i}] has a name that is not possible: letters, digits, _ and -, at most 64.`, 'tools');
    if (f.parameters !== undefined && f.parameters !== null && !obj(f.parameters)) throw bad(`tools[${i}].function.parameters must be a JSON schema.`, 'tools');
    return { type: 'function', function: { name: f.name, description: String(f.description ?? ''), parameters: (f.parameters ?? { type: 'object', properties: {} }) as Json } };
  });
  if (new Set(tools.map((t) => t.function.name)).size !== tools.length) throw bad('Two tools have the same name.', 'tools');
  if (JSON.stringify(tools).length > MAX_TOOLS_CHARS) throw bad(`The descriptions of the tools are too long: at most ${MAX_TOOLS_CHARS} characters together.`, 'tools');
  return tools;
}

export function parseChat(body: unknown): ChatCall {
  if (!obj(body)) throw new ApiError(400, 'The request must be a JSON object.');
  if (!Array.isArray(body.messages) || !body.messages.length) throw bad('"messages" must be a list with at least one message.', 'messages');
  if (body.messages.length > 2000) throw bad('Too many messages.', 'messages');
  const messages = body.messages.map((m, i): ChatMessage => {
    const at = `messages[${i}]`;
    if (!obj(m)) throw bad(`${at} must be an object.`, at);
    const content = textOf(m.content, at);
    if (m.role === 'system' || m.role === 'developer') return { role: 'system', content };
    if (m.role === 'user') return { role: 'user', content };
    if (m.role === 'tool') return { role: 'tool', content, tool_call_id: String(m.tool_call_id ?? '') };
    if (m.role !== 'assistant') throw bad(`${at}.role "${String(m.role).slice(0, 40)}" is not known.`, at);
    const calls = Array.isArray(m.tool_calls) ? m.tool_calls.filter(obj).map((c) => {
      const f = obj(c.function) ? c.function : {};
      return { id: String(c.id ?? ''), type: 'function' as const, function: { name: String(f.name ?? ''), arguments: argumentsOf(f.arguments) } };
    }) : [];
    return { role: 'assistant', content, ...(calls.length ? { tool_calls: calls } : {}) };
  });
  if (!messages.some((m) => m.role !== 'system')) throw bad('"messages" holds no message to answer.', 'messages');
  checkCalls(messages);

  const tools = toolsOf(body);
  const choice = body.tool_choice ?? 'auto';
  if (choice !== 'auto' && choice !== 'none') throw bad('"tool_choice" can be "auto" or "none" here. That a call is made cannot be promised.', 'tool_choice');
  if (Array.isArray(body.functions) && body.functions.length) throw bad('"functions" is the old form and not supported. Send "tools".', 'functions');
  if (body.n !== undefined && body.n !== null && body.n !== 1) throw bad('Only one answer per request is possible (n = 1).', 'n');
  if (Array.isArray(body.stop) ? body.stop.length : body.stop) throw bad('Stop sequences are not supported.', 'stop');
  const format = obj(body.response_format) ? body.response_format.type : undefined;
  if (format === 'json_schema') throw bad('Answers by a JSON schema are not supported.', 'response_format');
  const max = body.max_completion_tokens ?? body.max_tokens;
  if (max !== undefined && max !== null && !(typeof max === 'number' && max >= 1)) throw bad('"max_tokens" must be a number from 1 up.', 'max_tokens');
  if (body.temperature !== undefined && body.temperature !== null && !(typeof body.temperature === 'number' && body.temperature >= 0 && body.temperature <= 2)) {
    throw bad('"temperature" must be a number from 0 to 2.', 'temperature');
  }
  return {
    model: typeof body.model === 'string' && body.model ? modelId(body.model) : 'core',
    messages, tools: choice === 'none' ? [] : tools, parallelCalls: body.parallel_tool_calls !== false, stream: body.stream === true,
    includeUsage: obj(body.stream_options) && body.stream_options.include_usage === true, json: format === 'json_object',
    ...(typeof max === 'number' ? { maxTokens: Math.floor(max) } : {}), ...(typeof body.temperature === 'number' ? { temperature: body.temperature } : {}),
  };
}

/** Atlas is "atlas" for other programs and `core` in here; the earlier name keeps working for programs set up with it. */
export const modelId = (name: string): string => (name === 'atlas' ? 'core' : name);
export const modelName = (id: string): string => (id === 'core' ? 'atlas' : id);

const finish = (r: ChatResult) => (r.toolCalls.length ? 'tool_calls' : r.finishReason === 'length' ? 'length' : 'stop');
const usageOf = (r: ChatResult) => ({
  prompt_tokens: r.usage.promptTokens, completion_tokens: r.usage.completionTokens, total_tokens: r.usage.promptTokens + r.usage.completionTokens,
});
const callsOf = (r: ChatResult) => r.toolCalls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.raw || JSON.stringify(c.arguments) } }));

export function completion(id: string, created: number, model: string, r: ChatResult) {
  const calls = callsOf(r);
  return {
    id, object: 'chat.completion', created, model,
    choices: [{
      index: 0, finish_reason: finish(r), logprobs: null,
      message: { role: 'assistant', content: calls.length && !r.content ? null : r.content, refusal: null, ...(calls.length ? { tool_calls: calls } : {}) },
    }],
    usage: usageOf(r),
  };
}

/** The pieces of a streamed answer, each a JSON object for one "data:" line. */
export function chunks(id: string, created: number, model: string, includeUsage: boolean) {
  const chunk = (delta: unknown, finish_reason: string | null = null) => ({
    id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, logprobs: null, finish_reason }], ...(includeUsage ? { usage: null } : {}),
  });
  return {
    start: () => chunk({ role: 'assistant', content: '' }),
    text: (content: string) => chunk({ content }),
    end: (r: ChatResult) => [
      ...callsOf(r).map((c, index) => chunk({ tool_calls: [{ index, ...c }] })),
      chunk({}, finish(r)),
      ...(includeUsage ? [{ id, object: 'chat.completion.chunk', created, model, choices: [], usage: usageOf(r) }] : []),
    ],
  };
}
