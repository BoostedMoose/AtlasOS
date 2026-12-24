// What Claude Code says about a session beside its work, in AtlasOS's terms: commands, skills, MCP servers, questions, and
// a context that was compacted.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { AgentQuestion, RunCommand, RunExtras, RunServer } from '@atlas/protocol';

const cut = (s: unknown, n: number) => { const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''; return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

interface Command { name: string; description?: string; argumentHint?: string; builtin?: boolean }
interface Server { name: string; status: RunServer['status']; error?: string; scope?: string; source?: string; tools?: { name: string }[] }

/** A server's address, arguments and environment are left out: they can hold keys. */
export function extrasFrom(commands: Command[], skills: ReadonlySet<string>, servers: Server[], at = Date.now()): RunExtras {
  return {
    at,
    commands: commands.map((c): RunCommand => ({
      name: c.name.replace(/^\//, ''), kind: skills.has(c.name) ? 'skill' : 'command',
      ...(cut(c.description, 300) ? { description: cut(c.description, 300) } : {}), ...(cut(c.argumentHint, 80) ? { hint: cut(c.argumentHint, 80) } : {}), ...(c.builtin ? { builtin: true } : {}),
    })),
    servers: servers.map((s): RunServer => ({
      name: s.name, status: s.status, ...(s.source ?? s.scope ? { scope: s.source ?? s.scope } : {}), ...(cut(s.error, 200) ? { error: cut(s.error, 200) } : {}),
      ...(s.tools?.length ? { tools: s.tools.map((t) => t.name) } : {}),
    })),
  };
}

/** Names of the MCP servers a project brings along: .mcp.json in the folder and in those above it, as Claude Code reads them. */
export function projectServers(cwd: string): string[] {
  const names = new Set<string>();
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    try {
      const servers = (JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8')) as { mcpServers?: Record<string, unknown> }).mcpServers;
      for (const name of Object.keys(servers ?? {})) names.add(name);
    } catch { /* none here, or one Claude Code cannot read either */ }
    if (dirname(dir) === dir) return [...names];
  }
}

/** The questions of an AskUserQuestion call; undefined when there is nothing to ask. */
export function questionsOf(input: Record<string, unknown>): AgentQuestion[] | undefined {
  const list = (Array.isArray(input.questions) ? input.questions : []).filter((q): q is Record<string, unknown> => !!q && typeof q === 'object' && typeof (q as { question?: unknown }).question === 'string');
  const out = list.map((q): AgentQuestion => ({
    question: String(q.question), ...(typeof q.header === 'string' && q.header ? { header: q.header } : {}), ...(q.multiSelect === true ? { multiSelect: true } : {}),
    options: (Array.isArray(q.options) ? q.options : []).filter((o) => typeof o?.label === 'string').map((o) => ({ label: String(o.label), ...(typeof o.description === 'string' && o.description ? { description: o.description } : {}) })),
  }));
  return out.length ? out : undefined;
}

const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
export function compactText(m: { trigger?: string; pre_tokens?: number; post_tokens?: number } | undefined): string {
  const size = m?.pre_tokens ? `: ${k(m.pre_tokens)}${m.post_tokens ? ` → ${k(m.post_tokens)}` : ''} tokens` : '';
  return `Context compacted${size}${m?.trigger === 'auto' ? ' (by itself, it was almost full)' : ''}`;
}
