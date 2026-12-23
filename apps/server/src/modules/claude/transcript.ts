// Claude Code transcripts (~/.claude/projects/<folder>/<session-uuid>.jsonl): one JSON object per line.
// This file reads them incrementally and turns lines into session facts (cwd, title, model) and steps
// (prompts, replies, thinking, tool calls and their results). Unknown or malformed lines are skipped.
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { imagesIn } from '../attachments/seen.ts';
import type { SeenImage } from '../attachments/seen.ts';

export interface Meta {
  sessionId?: string;
  cwd?: string;
  model?: string;
  entrypoint?: string;
  customTitle?: string;
  aiTitle?: string;
  summary?: string;
  firstPrompt?: string;
  lastPrompt?: string;
  startedAt?: number;
  lastTs?: number;
}

export type Step =
  | { kind: 'user'; id: string; ts: number; text: string }
  | { kind: 'assistant' | 'thinking'; id: string; ts: number; text: string }
  | { kind: 'tool'; id: string; ts: number; name: string; input: Record<string, unknown> }
  | { kind: 'result'; toolUseId: string; ts: number; isError: boolean; output: string; images?: SeenImage[] }
  | { kind: 'system'; id: string; ts: number; text: string }
  /** something that ran in the background is over: a subagent (`task` is its agent id) or a command */
  | { kind: 'ended'; task: string; toolUseId?: string; ts: number; ok: boolean; /** cut off before its end */ cut?: true };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const OUTPUT_MAX = 4000;

const time = (v: unknown) => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : undefined;
};

/** Prompt text as the owner typed it; harness wrappers are not prompts. */
function promptText(text: string): string | undefined {
  const t = text.trim();
  if (!t) return undefined;
  const cmd = /<command-name>([^<]*)<\/command-name>/.exec(t);
  if (cmd) {
    const args = /<command-args>([^<]*)<\/command-args>/.exec(t)?.[1]?.trim();
    return `${cmd[1].trim()}${args ? ' ' + args : ''}`;
  }
  if (/^<(local-command|system-reminder|command-message|bash-|user-memory|task-notification)/.test(t)) return undefined;
  if (t.startsWith('Caveat:') || t.startsWith('[Request interrupted')) return undefined;
  return t;
}

function endedTasks(text: string, ts: number): Step[] {
  const head = /<task-notification>\s*<task-id>([\w-]+)<\/task-id>\s*(?:<tool-use-id>([\w-]+)<\/tool-use-id>\s*)?(?:<output-file>[^<]*<\/output-file>\s*)?<status>(\w+)<\/status>/g;
  return [...text.matchAll(head)].map((m) => ({ kind: 'ended', task: m[1], ...(m[2] ? { toolUseId: m[2] } : {}), ts, ok: m[3] !== 'failed', ...(m[3] === 'stopped' || m[3] === 'killed' ? { cut: true as const } : {}) }));
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((b) => (isObj(b) && b.type === 'text' ? String(b.text ?? '') : isObj(b) && b.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n');
  }
  return '';
}

const clip = (s: string, n = OUTPUT_MAX) => (s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s);

/** Parse one line: updates meta in place and returns the steps it holds (none for bookkeeping lines).
 *  Lines of a subagent are left out unless `sidechain` is set (for a subagent's own file; see SubagentFiles). */
export function parseLine(line: string, meta: Meta, sidechain = false): Step[] {
  if (!line || line.charCodeAt(0) !== 123 /* { */) return [];
  let o: unknown;
  try { o = JSON.parse(line); } catch { return []; }
  if (!isObj(o)) return [];
  const type = o.type;
  const ts = time(o.timestamp);
  // written once when it arrives and once more when Claude reads it
  const note = type === 'queue-operation' && o.operation === 'enqueue' ? o.content : type === 'user' && isObj(o.message) ? o.message.content : undefined;
  if (typeof note === 'string' && note.startsWith('<task-notification>')) return endedTasks(note, ts ?? Date.now());
  if (typeof o.sessionId === 'string' && !meta.sessionId) meta.sessionId = o.sessionId;
  switch (type) {
    case 'custom-title': if (typeof o.customTitle === 'string') meta.customTitle = o.customTitle; return [];
    case 'ai-title': if (typeof o.aiTitle === 'string') meta.aiTitle = o.aiTitle; return [];
    case 'summary': if (typeof o.summary === 'string') meta.summary = o.summary; return [];
    case 'last-prompt': if (typeof o.lastPrompt === 'string') meta.lastPrompt = o.lastPrompt; return [];
    case 'user': case 'assistant': case 'system': break;
    default: return [];
  }
  if (o.isSidechain === true && !sidechain) return [];
  if (typeof o.cwd === 'string') meta.cwd = o.cwd;
  if (typeof o.entrypoint === 'string') meta.entrypoint = o.entrypoint;
  if (ts !== undefined) {
    meta.startedAt ??= ts;
    meta.lastTs = Math.max(meta.lastTs ?? 0, ts);
  }
  const at = ts ?? Date.now();
  const uuid = typeof o.uuid === 'string' ? o.uuid : undefined;
  if (!uuid) return [];
  const msg = isObj(o.message) ? o.message : undefined;

  if (type === 'system') {
    if (o.subtype === 'compact_boundary') return [{ kind: 'system', id: uuid, ts: at, text: 'Context compacted' }];
    return [];
  }
  if (!msg) return [];

  if (type === 'user') {
    if (o.isMeta === true) return [];
    const content = msg.content;
    const steps: Step[] = [];
    if (typeof content === 'string') {
      const text = promptText(content);
      if (text) steps.push({ kind: 'user', id: uuid, ts: at, text });
    } else if (Array.isArray(content)) {
      const texts: string[] = [];
      for (const b of content) {
        if (!isObj(b)) continue;
        if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
          const images = imagesIn(b.content);
          steps.push({ kind: 'result', toolUseId: b.tool_use_id, ts: at, isError: b.is_error === true, output: clip(resultText(b.content)), ...(images.length ? { images } : {}) });
        } else if (b.type === 'text' && typeof b.text === 'string') {
          const t = promptText(b.text);
          if (t) texts.push(t);
        }
      }
      if (texts.length) steps.unshift({ kind: 'user', id: uuid, ts: at, text: texts.join('\n\n') });
    }
    for (const s of steps) if (s.kind === 'user') { meta.firstPrompt ??= s.text; meta.lastPrompt = s.text; }
    return steps;
  }

  // assistant
  if (typeof msg.model === 'string' && msg.model !== '<synthetic>') meta.model = msg.model;
  const steps: Step[] = [];
  const blocks = Array.isArray(msg.content) ? msg.content : [];
  blocks.forEach((b, i) => {
    if (!isObj(b)) return;
    const id = `${uuid}-${i}`;
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) steps.push({ kind: 'assistant', id, ts: at, text: b.text });
    else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) steps.push({ kind: 'thinking', id, ts: at, text: b.thinking });
    else if (b.type === 'tool_use' && typeof b.id === 'string') {
      steps.push({ kind: 'tool', id: b.id, ts: at, name: String(b.name ?? 'tool'), input: isObj(b.input) ? b.input : {} });
    }
  });
  return steps;
}

export function titleOf(meta: Meta, fallback: string): string {
  const raw = meta.customTitle ?? meta.aiTitle ?? meta.summary ?? meta.firstPrompt ?? meta.lastPrompt ?? fallback;
  const line = raw.split('\n').map((l) => l.trim()).find(Boolean) ?? fallback;
  return line.length > 70 ? line.slice(0, 69) + '…' : line;
}

/**
 * Reads a growing file line by line from a byte offset. Only complete lines are returned; a partial last line
 * waits for the next read. A start in the middle of the file skips the partial first line.
 */
export class JsonlTail {
  offset: number;
  private skipPartial: boolean;
  readonly path: string;

  constructor(path: string, offset = 0) {
    this.path = path;
    this.offset = Math.max(0, offset);
    this.skipPartial = this.offset > 0;
  }

  /** Start `bytes` before the end (or at 0). */
  static fromEnd(path: string, bytes: number): JsonlTail {
    let size = 0;
    try { size = statSync(path).size; } catch { /* missing file reads as empty */ }
    return new JsonlTail(path, Math.max(0, size - bytes));
  }

  /** Read what has been appended, at most `max` bytes at a time. Returns complete lines. */
  read(max = 16 * 1024 * 1024): string[] {
    let fd: number;
    try { fd = openSync(this.path, 'r'); } catch { return []; }
    try {
      const size = sizeOf(this.path);
      if (size < this.offset) { this.offset = 0; this.skipPartial = false; } // replaced or truncated
      if (size === this.offset) return [];
      if (this.skipPartial) {
        // the byte before the start decides whether we begin on a line boundary
        const one = Buffer.alloc(1);
        readSync(fd, one, 0, 1, this.offset - 1);
        if (one[0] === 10) this.skipPartial = false;
      }
      const len = Math.min(size - this.offset, max);
      const buf = Buffer.alloc(len);
      const got = readSync(fd, buf, 0, len, this.offset);
      const end = buf.lastIndexOf(10, got - 1);
      if (end < 0) {
        // a single line longer than max: skip it whole
        if (got === max) { this.offset += got; this.skipPartial = true; }
        return [];
      }
      let start = 0;
      if (this.skipPartial) {
        start = buf.indexOf(10) + 1;
        this.skipPartial = false;
      }
      this.offset += end + 1;
      if (start > end) return [];
      return buf.toString('utf8', start, end).split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l)).filter(Boolean);
    } finally {
      closeSync(fd);
    }
  }
}

function sizeOf(path: string): number {
  try { return statSync(path).size; } catch { return 0; }
}

/** Read the first `bytes` of a file as complete lines (for the start of a session: cwd, first prompt). */
export function headLines(path: string, bytes: number): string[] {
  let fd: number;
  try { fd = openSync(path, 'r'); } catch { return []; }
  try {
    const buf = Buffer.alloc(bytes);
    const got = readSync(fd, buf, 0, bytes, 0);
    const end = got < bytes ? got : buf.lastIndexOf(10, got - 1);
    if (end <= 0) return [];
    return buf.toString('utf8', 0, end).split('\n').filter(Boolean);
  } finally {
    closeSync(fd);
  }
}
