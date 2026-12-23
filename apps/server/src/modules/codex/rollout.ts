// Codex rollout files (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl): a parser that reads them incrementally
// and an observer that surfaces sessions started elsewhere (VS Code, terminal) as view-only sessions.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { Item, ItemType, Json } from '@atlas/protocol';
import { patchLines } from '../agents/act.ts';
import { changeFiles, changeLines, clip } from './map.ts';

export interface RolloutMeta {
  id: string;
  cwd: string;
  startedAt: number;
  originator?: string;
  source?: string;
  /** sub-agents (guardian reviews, spawned helpers) belong to another session and are not shown */
  subagent: boolean;
  /** a helper the session itself started (not a guardian review): whose it is, and what it is called */
  spawned?: { by: string; name: string };
  model?: string;
}

export type RolloutChange =
  | { kind: 'meta'; meta: RolloutMeta }
  | { kind: 'item'; item: Omit<Item, 'session'> }
  | { kind: 'turn'; open: boolean; ts: number }
  | { kind: 'usage'; inputTokens: number; outputTokens: number }
  | { kind: 'model'; model: string };

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

const partsText = (parts: unknown): string =>
  Array.isArray(parts)
    ? parts.map((p) => (typeof p === 'string' ? p : isObj(p) && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n\n')
    : typeof parts === 'string' ? parts : '';

function statusOf(s: unknown, exitCode?: unknown): NonNullable<Item['tool']>['status'] {
  const v = String(s ?? '').toLowerCase();
  if (v === 'declined' || v === 'denied') return 'denied';
  if (v === 'failed' || v === 'error') return 'error';
  if (v === 'inprogress' || v === 'in_progress' || v === 'running') return 'running';
  if (typeof exitCode === 'number' && exitCode !== 0) return 'error';
  return 'ok';
}

function parseArgs(raw: unknown): Json {
  if (typeof raw !== 'string') return (raw ?? null) as Json;
  try { return JSON.parse(raw) as Json; } catch { return { text: clip(raw, 2000) }; }
}

/** Files and lines of a patch in the form Codex writes, as far as the call carries it. */
function patchOf(text: string, cwd: string): { files: string[]; add: number; del: number } | undefined {
  if (!text.includes('*** Begin Patch')) return undefined;
  const files = changeFiles([...text.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/gm)].map((m) => ({ path: m[1] })), cwd);
  return { files, ...patchLines(text) };
}

const changesOf = (changes: unknown) => (Array.isArray(changes) ? changes : isObj(changes) ? Object.values(changes) : []).map(changeLines);

function spawnedBy(p: Record<string, any>): RolloutMeta['spawned'] {
  const sub = isObj(p.source) ? p.source.subagent ?? p.source.subAgent : undefined;
  const spawn = isObj(sub) && isObj(sub.thread_spawn) ? sub.thread_spawn : undefined;
  const by = spawn?.parent_thread_id;
  if (typeof by !== 'string' || !by) return undefined;
  const path = String(spawn.agent_path ?? p.agent_path ?? '').split('/').pop();
  return { by, name: (path || String(spawn.agent_nickname ?? p.agent_nickname ?? spawn.agent_role ?? 'Subagent')).replace(/_/g, ' ').slice(0, 60) };
}

/** Reads one rollout file; feed it text as it grows. Malformed lines are skipped. */
export class RolloutParser {
  meta?: RolloutMeta;
  /** a turn has started and not ended */
  open = false;
  lineNo = 0;
  bad = 0;
  private turn = 0;
  private ordinal?: number;
  private rest = '';
  private skipPartial: boolean;
  private modern = false;
  private calls = new Map<string, Omit<Item, 'session'>>();

  /** `skipPartial`: the text starts in the middle of a line (reading began past the start of the file) */
  constructor(opts: { skipPartial?: boolean } = {}) {
    this.skipPartial = !!opts.skipPartial;
  }

  /** Continue in the middle of the file (after reading only its head for the session meta). */
  jump() {
    this.rest = '';
    this.skipPartial = true;
  }

  feed(text: string): RolloutChange[] {
    this.rest += text;
    const out: RolloutChange[] = [];
    let i: number;
    while ((i = this.rest.indexOf('\n')) >= 0) {
      const line = this.rest.slice(0, i);
      this.rest = this.rest.slice(i + 1);
      if (this.skipPartial) { this.skipPartial = false; continue; }
      this.lineNo += 1;
      if (!line.trim()) continue;
      let obj: unknown;
      try { obj = JSON.parse(line); } catch { this.bad += 1; continue; }
      if (!isObj(obj)) { this.bad += 1; continue; }
      try { this.line(obj, out); } catch { this.bad += 1; }
    }
    return out;
  }

  /** Item ids stay the same however much of the file was read: Codex's own ids, call ids, or the line's ordinal. */
  private id(suffix: string | number) {
    return `cx-${this.meta?.id ?? 'unknown'}-${suffix}`;
  }

  private item(out: RolloutChange[], ts: number, type: ItemType, fields: { text?: string; tool?: Item['tool'] }, id?: string) {
    const item: Omit<Item, 'session'> = { id: id ?? this.id(`o${this.ordinal ?? `l${this.lineNo}`}`), turn: Math.max(this.turn, 1), ts, type, ...fields };
    out.push({ kind: 'item', item: { ...item } });
    return item;
  }

  private tool(out: RolloutChange[], ts: number, callId: string | undefined, name: string, input: Json, extra: Partial<NonNullable<Item['tool']>> = {}) {
    const known = callId ? this.calls.get(callId) : undefined;
    if (known?.tool) {
      known.tool = { ...known.tool, ...extra, input: known.tool.input ?? input };
      out.push({ kind: 'item', item: { ...known } });
      return;
    }
    const item = this.item(out, ts, 'tool', { tool: { name, input, status: 'running', ...extra } }, callId ? this.id(callId) : undefined);
    if (callId) this.calls.set(callId, item);
  }

  private finishTool(out: RolloutChange[], callId: string | undefined, output: string, status: NonNullable<Item['tool']>['status']) {
    const known = callId ? this.calls.get(callId) : undefined;
    if (!known?.tool) return;
    known.tool = { ...known.tool, output: clip(output) || undefined, status };
    out.push({ kind: 'item', item: { ...known } });
  }

  private line(o: Record<string, any>, out: RolloutChange[]) {
    this.ordinal = typeof o.ordinal === 'number' ? o.ordinal : undefined;
    const ts = Date.parse(o.timestamp) || Date.now();
    const p = isObj(o.payload) ? o.payload : {};
    const cwd = this.meta?.cwd ?? '';

    if (o.type === 'session_meta') {
      if (this.meta) return; // forks repeat the parent's meta; the first one names this file's thread
      const src = p.source;
      this.meta = {
        id: String(p.id ?? p.session_id ?? ''),
        cwd: String(p.cwd ?? ''),
        startedAt: Date.parse(p.timestamp) || ts,
        originator: typeof p.originator === 'string' ? p.originator : undefined,
        source: typeof src === 'string' ? src : isObj(src) ? Object.keys(src)[0] : undefined,
        spawned: spawnedBy(p),
        subagent: (isObj(src) && ('subagent' in src || 'subAgent' in src)) || !!p.parent_thread_id || p.thread_source === 'guardian_review',
      };
      if (this.meta.id) out.push({ kind: 'meta', meta: this.meta });
      return;
    }

    if (o.type === 'turn_context') {
      if (typeof p.model === 'string' && this.meta && this.meta.model !== p.model) {
        this.meta.model = p.model;
        out.push({ kind: 'model', model: p.model });
      }
      return;
    }

    if (o.type === 'event_msg') {
      switch (p.type) {
        case 'task_started':
          this.open = true;
          out.push({ kind: 'turn', open: true, ts });
          return;
        case 'task_complete':
        case 'turn_aborted':
          this.open = false;
          out.push({ kind: 'turn', open: false, ts });
          return;
        case 'token_count': {
          const u = p.info?.total_token_usage;
          if (u) out.push({ kind: 'usage', inputTokens: Number(u.input_tokens) || 0, outputTokens: Number(u.output_tokens) || 0 });
          return;
        }
        case 'item_completed':
          this.modern = true;
          this.completed(p.item, ts, out);
          return;
        // older CLI versions wrote these instead of item_completed
        case 'user_message':
          if (this.modern) return;
          this.turn += 1;
          this.item(out, ts, 'user', { text: String(p.message ?? '') });
          return;
        case 'agent_message':
          if (!this.modern && p.message) this.item(out, ts, 'assistant', { text: String(p.message) });
          return;
        case 'agent_reasoning':
          if (!this.modern && p.text) this.item(out, ts, 'thinking', { text: String(p.text) });
          return;
        case 'exec_command_end': {
          const command = Array.isArray(p.command) ? p.command.join(' ') : String(p.command ?? '');
          this.tool(out, ts, p.call_id, 'shell', { command, cwd: p.cwd ?? cwd }, {
            status: statusOf(undefined, p.exit_code), output: clip(String(p.aggregated_output ?? p.stdout ?? p.formatted_output ?? '')) || undefined,
          });
          return;
        }
        case 'patch_apply_end': {
          const files = changeFiles(p.changes, cwd);
          this.tool(out, ts, p.call_id, 'apply_patch', { files, changes: changesOf(p.changes) }, {
            status: p.success === false ? 'error' : 'ok', files: files.length ? files : undefined,
            output: clip(String(p.stderr || p.stdout || '')) || undefined,
          });
          return;
        }
        default:
          return;
      }
    }

    if (o.type === 'response_item') {
      switch (p.type) {
        case 'function_call':
        case 'custom_tool_call':
        case 'local_shell_call': {
          const name = String(p.name ?? (p.type === 'local_shell_call' ? 'shell' : 'tool'));
          const patch = name === 'apply_patch' ? patchOf(String(p.input ?? ''), cwd) : undefined;
          const input: Json = p.type === 'custom_tool_call'
            ? { code: clip(String(p.input ?? ''), 2000), ...(patch ? { changes: [{ add: patch.add, del: patch.del }] } : {}) }
            : p.type === 'local_shell_call' ? { command: (p.action?.command ?? []).join?.(' ') ?? '' } : parseArgs(p.arguments);
          this.tool(out, ts, p.call_id ?? p.id, name, input, patch?.files.length ? { files: patch.files } : {});
          return;
        }
        case 'function_call_output':
        case 'custom_tool_call_output': {
          const raw = p.output;
          const text = typeof raw === 'string' ? raw : isObj(raw) ? String(raw.content ?? JSON.stringify(raw)) : partsText(raw);
          const failed = /^(Script failed|Script error|Error:)/i.test(text.trim()) || (isObj(raw) && raw.success === false);
          this.finishTool(out, p.call_id, text, failed ? 'error' : 'ok');
          return;
        }
        default:
          return;
      }
    }
  }

  private completed(it: unknown, ts: number, out: RolloutChange[]) {
    if (!isObj(it)) return;
    const cwd = this.meta?.cwd ?? '';
    const key = typeof it.id === 'string' ? it.id : undefined;
    const id = key ? this.id(key) : undefined;
    switch (it.type) {
      case 'UserMessage': {
        this.turn += 1;
        const text = partsText(it.content);
        if (text) this.item(out, ts, 'user', { text }, id);
        return;
      }
      case 'AgentMessage': {
        const text = partsText(it.content);
        if (text) this.item(out, ts, 'assistant', { text }, id);
        return;
      }
      case 'Reasoning': {
        const text = partsText(it.summary_text) || partsText(it.raw_content);
        if (text) this.item(out, ts, 'thinking', { text }, id);
        return;
      }
      case 'FileChange': {
        const files = changeFiles(it.changes, cwd);
        this.item(out, ts, 'tool', {
          tool: { name: 'apply_patch', input: { files, changes: changesOf(it.changes) }, status: statusOf(it.status), files: files.length ? files : undefined, output: clip(String(it.stderr ?? '')) || undefined },
        }, id);
        return;
      }
      case 'CommandExecution': {
        const command = Array.isArray(it.command) ? it.command.join(' ') : String(it.command ?? '');
        this.item(out, ts, 'tool', {
          tool: {
            name: 'shell', input: { command, cwd: String(it.cwd ?? cwd) }, status: statusOf(it.status, it.exit_code ?? it.exitCode),
            output: clip(String(it.aggregated_output ?? it.aggregatedOutput ?? '')) || undefined,
          },
        }, id);
        return;
      }
      case 'WebSearch':
        this.item(out, ts, 'tool', { tool: { name: 'web_search', input: { query: String(it.query ?? '') }, status: 'ok' } }, id);
        return;
      case 'McpToolCall':
        this.item(out, ts, 'tool', { tool: { name: `${it.server ?? 'mcp'}.${it.tool ?? 'tool'}`, input: (it.arguments ?? null) as Json, status: it.error ? 'error' : 'ok' } }, id);
        return;
      case 'ContextCompaction':
        this.item(out, ts, 'system', { text: 'Context compacted.' }, id);
        return;
      default:
        return;
    }
  }
}

// ── reading files ──

/** Day folders (YYYY/MM/DD) to look in for files changed within `days` days, both local and UTC dates. */
export function dayFolders(root: string, now: number, days: number): string[] {
  const out = new Set<string>();
  for (let d = 0; d <= days; d++) {
    const t = new Date(now - d * 86_400_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    out.add(join(root, String(t.getFullYear()), pad(t.getMonth() + 1), pad(t.getDate())));
    out.add(join(root, String(t.getUTCFullYear()), pad(t.getUTCMonth() + 1), pad(t.getUTCDate())));
  }
  return [...out];
}

/** Recent rollout files, newest first. */
export function recentRollouts(root: string, now: number, maxAgeMs: number, limit: number): { path: string; mtime: number; size: number }[] {
  const files: { path: string; mtime: number; size: number }[] = [];
  for (const dir of dayFolders(root, now, Math.ceil(maxAgeMs / 86_400_000))) {
    if (!existsSync(dir)) continue;
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) {
      if (!n.startsWith('rollout-') || !n.endsWith('.jsonl')) continue;
      try {
        const st = statSync(join(dir, n));
        if (now - st.mtimeMs <= maxAgeMs) files.push({ path: join(dir, n), mtime: st.mtimeMs, size: st.size });
      } catch { /* vanished */ }
    }
  }
  return files.sort((a, b) => b.mtime - a.mtime).slice(0, limit);
}

/** Read bytes [from, to) of a file. */
export function readRange(path: string, from: number, to: number): Buffer {
  const len = Math.max(0, to - from);
  const buf = Buffer.alloc(len);
  if (!len) return buf;
  const fd = openSync(path, 'r');
  try {
    let got = 0;
    while (got < len) {
      const n = readSync(fd, buf, got, len - got, from + got);
      if (n <= 0) break;
      got += n;
    }
    return got < len ? buf.subarray(0, got) : buf;
  } finally {
    closeSync(fd);
  }
}

/** Thread names Codex keeps in session_index.jsonl (id → name); the last entry per id wins. */
export function readThreadNames(file: string): Map<string, string> {
  const names = new Map<string, string>();
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return names; }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o?.id && typeof o.thread_name === 'string' && o.thread_name) names.set(String(o.id), o.thread_name);
    } catch { /* skip */ }
  }
  return names;
}

export interface TrackedFile {
  path: string;
  offset: number;
  parser: RolloutParser;
  decoder: StringDecoder;
  /** not shown: a sub-agent, or a session AtlasOS started itself */
  skip: boolean;
}

/** How much of a long file is read when it is first seen: its head (for the meta) and this much of its tail. */
export const TAIL_BYTES = 1024 * 1024;
const HEAD_BYTES = 256 * 1024;

/** Read what was added to a tracked file since the last call. */
export function readGrowth(t: TrackedFile, size: number): RolloutChange[] {
  if (size < t.offset) {
    // rewritten or truncated: start over
    t.offset = 0;
    t.parser = new RolloutParser();
    t.decoder = new StringDecoder('utf8');
  }
  if (size === t.offset) return [];
  const out: RolloutChange[] = [];
  if (t.offset === 0 && size > TAIL_BYTES + HEAD_BYTES) {
    const head = readRange(t.path, 0, HEAD_BYTES).toString('utf8');
    const firstLine = head.indexOf('\n');
    if (firstLine > 0) out.push(...t.parser.feed(head.slice(0, firstLine + 1)));
    t.parser.jump();
    t.offset = size - TAIL_BYTES;
  }
  const chunk = readRange(t.path, t.offset, size);
  t.offset += chunk.length;
  out.push(...t.parser.feed(t.decoder.write(chunk)));
  return out;
}
