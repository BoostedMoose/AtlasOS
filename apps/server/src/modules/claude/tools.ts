// Claude Code tool calls in provider-neutral terms: what kind of action a call is and which files it touches.
import { isAbsolute, resolve } from 'node:path';
import type { Json } from '@atlas/protocol';
import type { ToolRequest } from '../../kernel/services.ts';

const READ = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);
const EDIT = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit']);
const SHELL = new Set(['Bash', 'PowerShell']);
const NETWORK = new Set(['WebFetch', 'WebSearch']);

export function toolKind(name: string): ToolRequest['kind'] {
  if (READ.has(name)) return 'read';
  if (EDIT.has(name)) return 'edit';
  if (SHELL.has(name)) return 'shell';
  if (NETWORK.has(name)) return 'network';
  return 'other';
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);

/** Absolute paths a call names in its input. Glob and Grep without a path search the working directory. */
export function toolFiles(name: string, input: Record<string, unknown>, cwd: string): string[] {
  const out: string[] = [];
  const add = (p: string | undefined) => {
    if (!p) return;
    const abs = isAbsolute(p) ? resolve(p) : resolve(cwd, p);
    if (!out.includes(abs)) out.push(abs);
  };
  add(str(input.file_path));
  add(str(input.notebook_path));
  if (name === 'Glob' || name === 'Grep' || name === 'LS') add(str(input.path) ?? cwd);
  // a pattern can name a folder of its own: C:/other/**/*.ts searches there, whatever `path` says
  const pattern = name === 'Glob' ? str(input.pattern) : undefined;
  if (pattern && (isAbsolute(pattern) || pattern.startsWith('~') || pattern.split(/[\\/]/).includes('..'))) add(pattern.split(/[\\/]/).filter((seg, i, all) => !all.slice(0, i + 1).some((x) => /[*?[{]/.test(x))).join('/') || '/');
  else add(str(input.path));
  if (Array.isArray(input.edits) && name === 'MultiEdit') for (const e of input.edits) add(str((e as Record<string, unknown>)?.file_path));
  return out;
}

export function toolRequest(name: string, input: Record<string, unknown>, cwd: string): ToolRequest {
  const kind = toolKind(name);
  const req: ToolRequest = { name, input: input as Json, kind };
  const files = toolFiles(name, input, cwd);
  if (files.length) req.files = files;
  if (kind === 'shell') req.command = str(input.command) ?? '';
  return req;
}
