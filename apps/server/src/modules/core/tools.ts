// Atlas's tools are the server's actions. Action names have dots, tool names may not: this maps them
// both ways, builds compact tool schemas, and trims tool results to a budget.
import type { ActionInfo, Json } from '@atlas/protocol';
import type { ChatTool } from '../../kernel/services.ts';

const clean = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);

/** Two-way map between dotted action names and tool names the model API accepts. */
export class ToolNames {
  private toTool = new Map<string, string>();
  private toAction = new Map<string, string>();

  /** `taken`: names that belong to someone else's tools; an action with such a name gets another one */
  constructor(actions: string[], taken: Iterable<string> = []) {
    const others = new Set([...taken].map((t) => t.toLowerCase()));
    for (const action of [...new Set(actions)].sort()) {
      let tool = clean(action);
      for (let n = 1; others.has(tool.toLowerCase()); n++) tool = `atlas${n > 1 ? n : ''}_${clean(action)}`.slice(0, 64);
      if (this.toAction.has(tool)) tool = clean(action.replace(/\./g, '__'));
      for (let n = 2; this.toAction.has(tool) || others.has(tool.toLowerCase()); n++) tool = `${clean(action).slice(0, 60)}_${n}`;
      this.toTool.set(action, tool);
      this.toAction.set(tool, action);
    }
  }

  tool(action: string): string | undefined {
    return this.toTool.get(action);
  }

  /** The action a tool name stands for. Tolerates the dotted name, a `functions.` prefix and case slips. */
  action(tool: string): string | undefined {
    const t = tool.trim().replace(/^functions[._]/, '');
    if (this.toAction.has(t)) return this.toAction.get(t);
    if (this.toTool.has(t)) return t;
    const lower = t.toLowerCase();
    for (const [name, action] of this.toAction) if (name.toLowerCase() === lower) return action;
    for (const action of this.toTool.keys()) if (action.toLowerCase() === lower) return action;
    return undefined;
  }

  get size() {
    return this.toTool.size;
  }
}

/** First sentences up to max characters. */
export function tighten(text: string, max: number): string {
  const s = text.replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  return end > max * 0.4 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '…';
}

/** the formats in this description are what the tool works by */
const LONG: Record<string, number> = { 'artifact.draw': 1200 };

/** A tool schema for one action, descriptions kept short so many actions fit the context. */
export function toolFor(info: Pick<ActionInfo, 'name' | 'description' | 'params'>, name: string): ChatTool {
  const properties: Record<string, Json> = {};
  for (const [key, spec] of Object.entries(info.params?.properties ?? {})) {
    if (spec.description?.includes('(owner only)')) continue; // refused for Atlas anyway
    const p: Record<string, Json> = { type: spec.type };
    if (spec.description) p.description = tighten(spec.description, 110);
    if (spec.enum) p.enum = spec.enum;
    if (spec.type === 'array') p.items = spec.items ?? { type: 'string' };
    properties[key] = p;
  }
  const parameters: Record<string, Json> = { type: 'object', properties };
  if (info.params?.required?.length) parameters.required = info.params.required;
  return { type: 'function', function: { name, description: tighten(info.description, LONG[info.name] ?? 220), parameters } };
}

export const REQUEST_TOOL = 'owner_request';

/** One tool for everything that is the owner's alone, so that dozens of rare actions do not fill the context. */
export function requestTool(once: Pick<ActionInfo, 'name' | 'description' | 'params'>[]): ChatTool {
  const line = (a: (typeof once)[number]) => {
    const need = new Set(a.params?.required ?? []);
    return `${a.name}(${Object.keys(a.params?.properties ?? {}).map((k) => (need.has(k) ? k : `${k}?`)).join(', ')}): ${tighten(a.description, 70)}`;
  };
  const sorted = [...once].sort((a, b) => a.name.localeCompare(b.name));
  return {
    type: 'function',
    function: {
      name: REQUEST_TOOL,
      description: `Do something that needs the owner's yes: the owner sees it with "Allow once" and "Decline", the call waits and returns the result. Actions:\n${sorted.map(line).join('\n')}`,
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: sorted.map((a) => a.name), description: 'which action' }, params: { type: 'object', description: 'its parameters by name, e.g. {"path": "C:\\\\dir\\\\old"}' } },
        required: ['action'],
      },
    },
  };
}

/** The owner-only action a call means: through the request tool, or called by its own name. */
export function ownerWish(tool: string, args: Record<string, Json>, once: Pick<ActionInfo, 'name'>[]): { action: string; params: Record<string, Json> } | undefined {
  const key = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/^functions[._]/, '').replace(/[^a-z0-9]/g, '');
  const through = key(tool) === key(REQUEST_TOOL);
  const found = once.find((a) => key(a.name) === key(through ? args.action : tool));
  if (!found) return undefined;
  if (!through) return { action: found.name, params: args };
  let params = args.params;
  if (typeof params === 'string') try { params = JSON.parse(params) as Json; } catch { /* said below: what is needed is missing */ }
  if (params && typeof params === 'object' && !Array.isArray(params)) return { action: found.name, params };
  // a small model sometimes puts the parameters beside the action
  const { action: _a, params: _p, ...rest } = args;
  return { action: found.name, params: rest };
}

function shrink(v: Json, strMax: number, arrMax: number): Json {
  if (typeof v === 'string') return v.length > strMax ? v.slice(0, strMax) + `… (${v.length - strMax} more characters)` : v;
  if (Array.isArray(v)) {
    const head = v.slice(0, arrMax).map((x) => shrink(x, strMax, arrMax));
    if (v.length > arrMax) head.push(`… and ${v.length - arrMax} more`);
    return head;
  }
  if (v && typeof v === 'object') {
    const out: Record<string, Json> = {};
    for (const [k, x] of Object.entries(v)) if (x !== null && x !== undefined) out[k] = shrink(x, strMax, arrMax);
    return out;
  }
  return v;
}

/** JSON text of a tool result within maxChars: long strings and lists are cut, with a note saying so. */
export function trimResult(value: Json | undefined, maxChars = 5000): string {
  if (value === undefined || value === null) return '{"ok":true}';
  if (typeof value === 'string' && value.length <= maxChars) return value;
  const first = JSON.stringify(shrink(value, Infinity, Infinity));
  if (first.length <= maxChars) return first;
  for (const [s, a] of [[2000, 60], [1000, 40], [500, 25], [250, 15], [120, 8], [60, 5]] as const) {
    const text = JSON.stringify(shrink(value, s, a));
    if (text.length <= maxChars) return text;
  }
  return JSON.stringify(shrink(value, 60, 5)).slice(0, maxChars) + '… (cut)';
}

/** Rough token count of text for budgeting (no tokenizer at hand): about 3.3 characters per token. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 3.3);
