// Pure mapping between the Codex app-server protocol (v2, as spoken by the pinned CLI) and AtlasOS items,
// tool requests and limit gauges. No I/O here, so it can be tested without a Codex process.
import { isAbsolute, resolve } from 'node:path';
import type { Item, ItemType, Json, LimitGauge } from '@atlas/protocol';
import type { ToolRequest } from '../../kernel/services.ts';
import { countLines, patchLines } from '../agents/act.ts';
import { imagesIn } from '../attachments/seen.ts';
import type { SeenImage } from '../attachments/seen.ts';

export const OUTPUT_MAX = 4000;

export const clip = (s: string | null | undefined, max = OUTPUT_MAX) => {
  if (!s) return '';
  return s.length > max ? s.slice(0, max) + `\n… (${s.length - max} more characters)` : s;
};

const abs = (p: string, cwd: string) => (isAbsolute(p) ? p : resolve(cwd, p));

/** A thread item as the app-server sends it (`ThreadItem`), loosely typed: unknown types must not break us. */
export interface CodexItem {
  type: string;
  id: string;
  [key: string]: any;
}

/** The part of an AtlasOS item that a Codex item maps to; `null` when it is not shown (user messages are emitted by the runtime). */
export type Mapped = { type: ItemType; text?: string; tool?: Item['tool'] } | null;

function toolStatus(status: string | undefined, exitCode?: number | null): NonNullable<Item['tool']>['status'] {
  if (status === 'declined') return 'denied';
  if (status === 'failed') return 'error';
  if (status === 'inProgress' || status === undefined || status === null) return 'running';
  if (exitCode !== undefined && exitCode !== null && exitCode !== 0) return 'error';
  return 'ok';
}

/** Files a command reads, as far as Codex parsed it. */
function commandFiles(item: CodexItem, cwd: string): string[] | undefined {
  const files = (item.commandActions ?? [])
    .filter((a: any) => a?.type === 'read' && typeof a.path === 'string')
    .map((a: any) => abs(a.path, item.cwd || cwd));
  return files.length ? files : undefined;
}

export function changeFiles(changes: unknown, cwd: string): string[] {
  if (Array.isArray(changes)) return changes.filter((c) => typeof c?.path === 'string').map((c) => abs(c.path, cwd));
  if (changes && typeof changes === 'object') return Object.keys(changes).map((p) => abs(p, cwd));
  return [];
}

/** Lines a change adds and takes away: Codex sends a diff for a changed file, and the whole text of a new or deleted one. */
export function changeLines(c: any): { add: number; del: number } {
  const kind = String(c?.kind?.type ?? c?.type ?? 'update'), text = String(c?.diff ?? c?.unified_diff ?? c?.content ?? '');
  return kind === 'add' ? { add: countLines(text), del: 0 } : kind === 'delete' ? { add: 0, del: countLines(text) } : patchLines(text);
}

const textOf = (parts: unknown): string =>
  Array.isArray(parts) ? parts.map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n\n') : '';

/** Map a started or completed thread item. `output` is what streamed so far for a running command. */
export function mapItem(item: CodexItem, cwd: string, output?: string): Mapped {
  switch (item.type) {
    case 'userMessage':
    case 'hookPrompt':
      return null;
    case 'agentMessage':
      return { type: 'assistant', text: item.text ?? '' };
    case 'reasoning': {
      const text = textOf(item.summary) || textOf(item.content);
      return { type: 'thinking', text };
    }
    case 'plan':
      return { type: 'thinking', text: item.text ? `Plan:\n${item.text}` : '' };
    case 'commandExecution': {
      const out = item.aggregatedOutput ?? output;
      return {
        type: 'tool',
        tool: {
          name: 'shell',
          input: { command: item.command ?? '', cwd: item.cwd ?? cwd },
          status: toolStatus(item.status, item.exitCode),
          output: out ? clip(out) + (item.exitCode !== null && item.exitCode !== undefined && item.exitCode !== 0 ? `\n(exit code ${item.exitCode})` : '') : undefined,
          files: commandFiles(item, cwd),
        },
      };
    }
    case 'fileChange': {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const files = changeFiles(changes, cwd);
      const diff = changes.map((c: any) => (c?.diff ? `--- ${c.path}\n${c.diff}` : '')).filter(Boolean).join('\n');
      return {
        type: 'tool',
        tool: {
          name: 'apply_patch',
          input: { changes: changes.map((c: any) => ({ path: abs(String(c?.path ?? ''), cwd), kind: String(c?.kind?.type ?? 'update'), ...changeLines(c) })) },
          status: toolStatus(item.status),
          output: diff ? clip(diff) : undefined,
          files,
        },
      };
    }
    case 'mcpToolCall':
      return {
        type: 'tool',
        tool: {
          name: `${item.server}.${item.tool}`,
          input: (item.arguments ?? null) as Json,
          status: item.error ? 'error' : toolStatus(item.status),
          output: item.error ? clip(String(item.error.message ?? JSON.stringify(item.error))) : item.result ? clip(textOf(item.result.content) || JSON.stringify(item.result)) : undefined,
        },
      };
    case 'dynamicToolCall':
      return {
        type: 'tool',
        tool: { name: item.tool, input: (item.arguments ?? null) as Json, status: item.success === false ? 'error' : toolStatus(item.status), output: clip(textOf(item.contentItems)) || undefined },
      };
    case 'webSearch':
      return { type: 'tool', tool: { name: 'web_search', input: { query: item.query ?? '' }, status: item.status ? toolStatus(item.status) : 'ok' } };
    case 'imageView':
      return { type: 'tool', tool: { name: 'view_image', input: { path: item.path ?? '' }, status: 'ok', files: item.path ? [abs(item.path, cwd)] : undefined } };
    case 'collabAgentToolCall':
      return { type: 'tool', tool: { name: `agent.${item.tool}`, input: { prompt: item.prompt ?? null }, status: toolStatus(item.status) } };
    case 'subAgentActivity':
      return { type: 'tool', tool: { name: `agent.${item.kind ?? 'activity'}`, input: { agent: item.agentPath ?? null, model: item.model ?? null }, status: 'ok' } };
    case 'contextCompaction':
      return { type: 'system', text: 'Context compacted.' };
    case 'enteredReviewMode':
      return { type: 'system', text: `Review started: ${item.review ?? ''}` };
    case 'exitedReviewMode':
      return { type: 'system', text: `Review finished.` };
    default:
      return null;
  }
}

/** Pictures a completed tool item returned: MCP content and dynamic tool output. `view_image` names only its file (see imageViewPath). */
export function codexImages(item: CodexItem): SeenImage[] {
  if (item.type === 'mcpToolCall') return imagesIn(item.result?.content);
  if (item.type === 'dynamicToolCall') return imagesIn(item.contentItems);
  return [];
}

/** The file a `view_image` call showed the model, absolute. */
export const imageViewPath = (item: CodexItem, cwd: string): string | undefined =>
  item.type === 'imageView' && typeof item.path === 'string' && item.path ? abs(item.path, cwd) : undefined;

// ── approvals ──

export type ApprovalMethod =
  | 'item/commandExecution/requestApproval'
  | 'item/fileChange/requestApproval'
  | 'item/permissions/requestApproval'
  | 'execCommandApproval'
  | 'applyPatchApproval';

export const APPROVAL_METHODS = new Set<string>([
  'item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'execCommandApproval', 'applyPatchApproval',
]);

/** What the policy and the owner see for an approval request. `known` is the thread item the request is about, if it was announced. */
export function approvalToTool(method: string, params: any, cwd: string, known?: CodexItem): ToolRequest {
  const here = params?.cwd || cwd;
  switch (method) {
    case 'item/commandExecution/requestApproval': {
      const command = String(params.command ?? known?.command ?? '');
      return {
        name: 'shell', kind: 'shell', command,
        input: { command, cwd: here, reason: params.reason ?? null, ...(params.kind && params.kind !== 'command' ? { kind: params.kind } : {}) },
        files: known ? commandFiles(known, here) : undefined,
      };
    }
    case 'execCommandApproval': {
      const command = Array.isArray(params.command) ? params.command.join(' ') : String(params.command ?? '');
      return { name: 'shell', kind: 'shell', command, input: { command, cwd: here, reason: params.reason ?? null } };
    }
    case 'item/fileChange/requestApproval': {
      let files = known ? changeFiles(known.changes, cwd) : [];
      if (!files.length && params.grantRoot) files = [abs(params.grantRoot, cwd)];
      return {
        name: 'apply_patch', kind: 'edit', files,
        input: {
          files,
          reason: params.reason ?? null,
          ...(params.grantRoot ? { grantRoot: params.grantRoot } : {}),
          ...(known?.changes ? { changes: (known.changes as any[]).map((c) => ({ path: abs(String(c.path), cwd), kind: String(c?.kind?.type ?? 'update') })) } : {}),
        },
      };
    }
    case 'applyPatchApproval': {
      const files = changeFiles(params.fileChanges, cwd);
      return { name: 'apply_patch', kind: 'edit', files, input: { files, reason: params.reason ?? null } };
    }
    case 'item/permissions/requestApproval': {
      const p = params.permissions ?? {};
      const fs = p.fileSystem ?? {};
      const write = [...(fs.write ?? []), ...((fs.entries ?? []) as any[]).filter((e) => e?.access === 'write').map((e) => String(e.path?.path ?? e.path ?? ''))].filter(Boolean);
      const read = [...(fs.read ?? []), ...((fs.entries ?? []) as any[]).filter((e) => e?.access !== 'write').map((e) => String(e.path?.path ?? e.path ?? ''))].filter(Boolean);
      const network = p.network?.enabled === true;
      const files = [...write, ...read].map((f: string) => abs(f, here));
      const kind: ToolRequest['kind'] = network ? 'network' : write.length ? 'edit' : read.length ? 'read' : 'other';
      return { name: 'request_permissions', kind, files: files.length ? files : undefined, input: { reason: params.reason ?? null, permissions: p as Json } };
    }
    default:
      return { name: method, kind: 'other', input: (params ?? null) as Json };
  }
}

/** The answer Codex expects for an approval request. */
export function approvalAnswer(method: string, allow: boolean, params: any, reason?: string): unknown {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { decision: allow ? 'accept' : 'decline' };
    case 'execCommandApproval':
    case 'applyPatchApproval':
      return { decision: allow ? 'approved' : { denied: { rejection: reason ?? 'The owner denied this.' } } };
    case 'item/permissions/requestApproval': {
      if (!allow) return { permissions: {}, scope: 'turn' };
      const p = params?.permissions ?? {};
      const granted: Record<string, unknown> = {};
      if (p.network) granted.network = p.network;
      if (p.fileSystem) granted.fileSystem = p.fileSystem;
      return { permissions: granted, scope: 'turn' };
    }
    default:
      return {};
  }
}

// ── limits ──

/** "5h", "week", "month" or "<n>d" for a window length in minutes. */
export function windowLabel(mins: number | null | undefined): string {
  if (!mins || mins <= 0) return 'window';
  if (mins === 10080) return 'week';
  if (mins >= 40320 && mins <= 44640) return 'month';
  if (mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}m`;
}

interface Window { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null }
interface Snapshot { limitId?: string | null; limitName?: string | null; primary?: Window | null; secondary?: Window | null }

/** Gauges from `account/rateLimits/read`: one per window of each limit (the main `codex` limit unprefixed). */
export function gaugesFromRateLimits(resp: { rateLimits?: Snapshot | null; rateLimitsByLimitId?: Record<string, Snapshot | undefined> | null }, now = Date.now()): LimitGauge[] {
  const snaps: Snapshot[] = resp.rateLimitsByLimitId && Object.keys(resp.rateLimitsByLimitId).length
    ? Object.values(resp.rateLimitsByLimitId).filter((s): s is Snapshot => !!s)
    : resp.rateLimits ? [resp.rateLimits] : [];
  const out: LimitGauge[] = [];
  for (const s of snaps) {
    const prefix = s.limitId && s.limitId !== 'codex' ? `${s.limitName || s.limitId} ` : '';
    for (const w of [s.primary, s.secondary]) {
      if (!w) continue;
      out.push({
        provider: 'codex',
        window: prefix + windowLabel(w.windowDurationMins),
        usedPct: typeof w.usedPercent === 'number' ? w.usedPercent : null,
        ...(w.resetsAt ? { resetsAt: w.resetsAt * 1000 } : {}),
        seenAt: now,
      });
    }
  }
  return out;
}

/** Merge a sparse `account/rateLimits/updated` snapshot into the last full read. */
export function mergeRateLimits<T extends { rateLimits?: Snapshot | null; rateLimitsByLimitId?: Record<string, Snapshot | undefined> | null }>(last: T | undefined, update: Snapshot): T {
  const base = (last ?? { rateLimits: null, rateLimitsByLimitId: {} }) as T;
  const key = update.limitId ?? 'codex';
  const merge = (old: Snapshot | null | undefined): Snapshot => ({
    ...(old ?? {}),
    ...Object.fromEntries(Object.entries(update).filter(([, v]) => v !== null && v !== undefined)),
  });
  const byId = { ...(base.rateLimitsByLimitId ?? {}) };
  byId[key] = merge(byId[key]);
  return { ...base, rateLimits: key === 'codex' || !base.rateLimits ? merge(base.rateLimits) : base.rateLimits, rateLimitsByLimitId: byId };
}

/** One sentence for a turn that did not complete. */
export function turnErrorText(turn: { status?: string; error?: { message?: string; additionalDetails?: string | null } | null }): string | undefined {
  if (turn.status === 'failed') return turn.error?.message ? `${turn.error.message}${turn.error.additionalDetails ? ` (${turn.error.additionalDetails})` : ''}` : 'The turn failed.';
  return undefined;
}
