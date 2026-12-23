// The local agent's tools. Every tool that touches the machine asks run.permit() first, with its kind
// and the absolute paths, and reports a denial to the model as such. Results are cut to budgets
// that a 32k context can afford.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Json } from '@atlas/protocol';
import type { ChatTool, ToolRequest } from '../../kernel/services.ts';
import { applyEdit, normalise, numbered, restore } from './edit.ts';
import { clipLine, trimHead, trimMiddle } from './trim.ts';
import { runCommand } from './shell.ts';
import type { ShellInfo } from './shell.ts';

export interface ToolEnv {
  cwd: string;
  permit(req: ToolRequest): Promise<{ allow: boolean; reason?: string }>;
  signal: AbortSignal;
  shell: ShellInfo;
  env: NodeJS.ProcessEnv;
  /** path of the ripgrep binary, if found */
  rg?: string;
}

export interface ToolOutcome {
  ok: boolean;
  /** what the model gets back */
  output: string;
  denied?: boolean;
  /** absolute paths the call touched */
  files?: string[];
  /** the call changed a file */
  mutated?: boolean;
  /** finish: the summary */
  finish?: string;
  /** update_plan: the plan */
  plan?: string;
  /** short description of the call, for logs and context notes */
  brief: string;
}

export const BUDGET = {
  readLines: 250,
  readMaxLines: 600,
  readChars: 12_000,
  lineChars: 400,
  commandChars: 7_000,
  searchMatches: 60,
  searchChars: 6_000,
  findResults: 150,
  listEntries: 250,
};

type Args = Record<string, Json>;
interface Param { type: 'string' | 'integer' | 'boolean'; description: string }
interface ToolSpec {
  name: string;
  description: string;
  params: Record<string, Param>;
  required: string[];
  run(args: Args, env: ToolEnv): Promise<ToolOutcome>;
}

// ── paths ──

/** Resolve a path the model gave against the project folder. "/src/a.ts" on Windows means the project's src. */
export function resolvePath(cwd: string, p: string): string {
  const raw = p.trim().replace(/^["']|["']$/g, '');
  if (!raw || raw === '.' || raw === './') return cwd;
  if (process.platform === 'win32' && /^[\\/](?![\\/])/.test(raw)) return resolve(cwd, raw.slice(1));
  if (isAbsolute(raw)) {
    if (process.platform !== 'win32' && !existsSync(raw) && existsSync(join(cwd, raw))) return resolve(cwd, '.' + raw);
    return resolve(raw);
  }
  return resolve(cwd, raw);
}

/** Path as shown to the model: relative to the project with forward slashes, absolute outside it. */
export function show(cwd: string, abs: string): string {
  const rel = relative(cwd, abs);
  if (!rel) return '.';
  if (rel.startsWith('..') || isAbsolute(rel)) return abs.split(sep).join('/');
  return rel.split(sep).join('/');
}

function denied(reason: string | undefined, brief: string, files?: string[]): ToolOutcome {
  return {
    ok: false, denied: true, brief, files,
    output: `Permission denied: ${(reason || 'not allowed').replace(/\.+$/, '')}. Do not retry the same call and do not try the same thing another way. Go on with what does not depend on it, or call finish and explain what you would need.`,
  };
}

async function ask(env: ToolEnv, req: ToolRequest, brief: string): Promise<ToolOutcome | undefined> {
  const verdict = await Promise.race([
    env.permit(req),
    new Promise<{ allow: boolean; reason?: string }>((res) => {
      if (env.signal.aborted) res({ allow: false, reason: 'interrupted' });
      env.signal.addEventListener('abort', () => res({ allow: false, reason: 'interrupted' }), { once: true });
    }),
  ]);
  if (verdict.allow) return undefined;
  return denied(verdict.reason, brief, req.files);
}

function isBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

// ── ripgrep ──

function rg(env: ToolEnv, args: string[], cwd: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((res) => {
    if (!env.rg) return res({ code: null, out: '', err: 'ripgrep is not available' });
    const child = spawn(env.rg, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (b) => { if (out.length < 2_000_000) out += b; });
    child.stderr.on('data', (b) => { if (err.length < 20_000) err += b; });
    const onAbort = () => child.kill();
    env.signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => res({ code: null, out, err: e.message }));
    child.on('close', (code) => { env.signal.removeEventListener('abort', onAbort); res({ code, out, err }); });
  });
}

// ── tools ──

const readFile: ToolSpec = {
  name: 'read_file',
  description: `Read a text file. Lines come numbered as "12| text"; the prefix is not part of the file. Reads ${BUDGET.readLines} lines unless you give a range: find the place with search first and read only the lines you need.`,
  params: {
    path: { type: 'string', description: 'file path, relative to the project' },
    start_line: { type: 'integer', description: 'first line (1-based), optional' },
    end_line: { type: 'integer', description: 'last line, optional' },
  },
  required: ['path'],
  async run(a, env) {
    const abs = resolvePath(env.cwd, String(a.path));
    const brief = `read_file ${show(env.cwd, abs)}${a.start_line ? `:${a.start_line}-${a.end_line ?? ''}` : ''}`;
    const no = await ask(env, { name: 'read_file', input: a, kind: 'read', files: [abs] }, brief);
    if (no) return no;
    if (!existsSync(abs)) return { ok: false, brief, files: [abs], output: `${show(env.cwd, abs)} does not exist. Use find_files or list_dir to find the right path.` };
    const st = statSync(abs);
    if (st.isDirectory()) return { ok: false, brief, files: [abs], output: `${show(env.cwd, abs)} is a folder. Use list_dir.` };
    if (st.size > 20 * 1024 * 1024) return { ok: false, brief, files: [abs], output: `${show(env.cwd, abs)} is ${(st.size / 1e6).toFixed(0)} MB, too large to read. Use search on it instead.` };
    const buf = readFileSync(abs);
    if (isBinary(buf)) return { ok: false, brief, files: [abs], output: `${show(env.cwd, abs)} is a binary file.` };
    const text = normalise(buf.toString('utf8')).text;
    const lines = text.split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    const total = lines.length;
    if (!total) return { ok: true, brief, files: [abs], output: `${show(env.cwd, abs)} is empty.` };
    let from = Math.max(1, Number(a.start_line ?? 1) || 1);
    if (from > total) return { ok: false, brief, files: [abs], output: `${show(env.cwd, abs)} has only ${total} lines.` };
    const wanted = a.end_line ? Math.max(from, Number(a.end_line)) : from + BUDGET.readLines - 1;
    let to = Math.min(total, wanted, from + BUDGET.readMaxLines - 1);
    const out: string[] = [];
    let chars = 0;
    for (let n = from; n <= to; n++) {
      const line = `${n}| ${clipLine(lines[n - 1], BUDGET.lineChars)}`;
      if (chars + line.length > BUDGET.readChars && out.length) { to = n - 1; break; }
      out.push(line);
      chars += line.length + 1;
    }
    const head = from === 1 && to === total ? `${show(env.cwd, abs)} (${total} lines)` : `${show(env.cwd, abs)} lines ${from}-${to} of ${total}`;
    const more = to < total ? `\n[${total - to} more lines; read from line ${to + 1} if you need them]` : '';
    return { ok: true, brief, files: [abs], output: `${head}\n${out.join('\n')}${more}` };
  },
};

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'target', '__pycache__', '.venv', 'venv']);

const listDir: ToolSpec = {
  name: 'list_dir',
  description: 'List a folder: sub-folders end with "/", files show their size. Contents of node_modules, .git and build folders are not listed.',
  params: { path: { type: 'string', description: 'folder, relative to the project; default the project folder' } },
  required: [],
  async run(a, env) {
    const abs = resolvePath(env.cwd, String(a.path ?? '.'));
    const brief = `list_dir ${show(env.cwd, abs)}`;
    const no = await ask(env, { name: 'list_dir', input: a, kind: 'read', files: [abs] }, brief);
    if (no) return no;
    if (!existsSync(abs) || !statSync(abs).isDirectory()) return { ok: false, brief, files: [abs], output: `${show(env.cwd, abs)} is not a folder.` };
    const entries = readdirSync(abs, { withFileTypes: true }).sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name));
    const lines = entries.slice(0, BUDGET.listEntries).map((e) => {
      if (e.isDirectory()) return `${e.name}/${SKIP_DIRS.has(e.name) ? '  (not listed)' : ''}`;
      let size = '';
      try { const s = statSync(join(abs, e.name)).size; size = s < 1024 ? `${s} B` : s < 1048576 ? `${(s / 1024).toFixed(1)} KB` : `${(s / 1048576).toFixed(1)} MB`; } catch { /* unreadable */ }
      return `${e.name}  ${size}`;
    });
    if (entries.length > BUDGET.listEntries) lines.push(`[… ${entries.length - BUDGET.listEntries} more entries]`);
    return { ok: true, brief, files: [abs], output: `${show(env.cwd, abs)}/\n${lines.join('\n') || '(empty)'}` };
  },
};

const findFiles: ToolSpec = {
  name: 'find_files',
  description: 'Find files by glob pattern, e.g. "*.test.ts", "src/**/*.tsx", "package.json". Skips files ignored by .gitignore.',
  params: {
    pattern: { type: 'string', description: 'glob pattern' },
    path: { type: 'string', description: 'folder to search in, default the project folder' },
  },
  required: ['pattern'],
  async run(a, env) {
    const dir = resolvePath(env.cwd, String(a.path ?? '.'));
    const pattern = String(a.pattern);
    const brief = `find_files ${pattern}${a.path ? ' in ' + show(env.cwd, dir) : ''}`;
    const no = await ask(env, { name: 'find_files', input: a, kind: 'read', files: [dir] }, brief);
    if (no) return no;
    const r = await rg(env, ['--files', '--path-separator', '/', '--glob', pattern, '--glob', '!node_modules', '--glob', '!.git'], dir);
    if (r.code === null || r.code === 2 && !r.out) return { ok: false, brief, files: [dir], output: `Search failed: ${r.err.trim() || 'unknown error'}` };
    const prefix = show(env.cwd, dir);
    const files = r.out.split('\n').filter(Boolean).map((f) => (prefix === '.' ? f : `${prefix}/${f}`)).sort();
    if (!files.length) return { ok: true, brief, files: [dir], output: `No files match ${pattern}.${pattern.includes('/') ? '' : ' (Patterns without "/" match file names at any depth.)'}` };
    const shown = files.slice(0, BUDGET.findResults).join('\n');
    return { ok: true, brief, files: [dir], output: files.length > BUDGET.findResults ? `${shown}\n[… ${files.length - BUDGET.findResults} more; narrow the pattern]` : shown };
  },
};

const search: ToolSpec = {
  name: 'search',
  description: 'Search file contents with a regular expression (ripgrep). Returns "path:line: text". Use this to find where something is defined or used before reading files.',
  params: {
    pattern: { type: 'string', description: 'regular expression (or plain text with literal: true)' },
    path: { type: 'string', description: 'file or folder to search, default the project folder' },
    glob: { type: 'string', description: 'only files matching this glob, e.g. "*.ts"' },
    literal: { type: 'boolean', description: 'treat pattern as plain text' },
    ignore_case: { type: 'boolean', description: 'case-insensitive' },
  },
  required: ['pattern'],
  async run(a, env) {
    const target = resolvePath(env.cwd, String(a.path ?? '.'));
    const pattern = String(a.pattern);
    const brief = `search "${pattern.slice(0, 60)}"${a.path ? ' in ' + show(env.cwd, target) : ''}`;
    const no = await ask(env, { name: 'search', input: a, kind: 'read', files: [target] }, brief);
    if (no) return no;
    const args = ['-n', '--no-heading', '--color', 'never', '--path-separator', '/', '--max-columns', '240', '--max-columns-preview', '--max-count', '20', '--glob', '!node_modules', '--glob', '!.git'];
    if (a.literal) args.push('-F');
    if (a.ignore_case) args.push('-i');
    if (a.glob) args.push('--glob', String(a.glob));
    args.push('-e', pattern, '--', show(env.cwd, target));
    const r = await rg(env, args, env.cwd);
    if (r.code === 1) return { ok: true, brief, files: [target], output: 'No matches.' };
    if (r.code !== 0) return { ok: false, brief, files: [target], output: `Search failed: ${r.err.trim().slice(0, 500) || 'unknown error'}${/regex/i.test(r.err) ? '\nIf you meant plain text, set literal: true.' : ''}` };
    const cwdSlash = env.cwd.split(sep).join('/');
    const lines = r.out.split('\n').filter(Boolean).map((l) => {
      const s = l.startsWith('./') ? l.slice(2) : l;
      return s.startsWith(cwdSlash + '/') ? s.slice(cwdSlash.length + 1) : s;
    });
    const shown = lines.slice(0, BUDGET.searchMatches);
    let out = trimHead(shown.join('\n'), BUDGET.searchChars, 'matches');
    if (lines.length > shown.length) {
      const files = new Set(lines.slice(shown.length).map((l) => l.split(':')[0]));
      out += `\n[… ${lines.length - shown.length} more matches in ${files.size} files; narrow the search with path or glob]`;
    }
    return { ok: true, brief, files: [target], output: out };
  },
};

const writeFile: ToolSpec = {
  name: 'write_file',
  description: 'Create a file, or replace a whole file, with the given content. Parent folders are created. With append: true the content is added to the end, so a long new file can be written in parts of up to about 150 lines. For changes to an existing file use edit_file instead.',
  params: {
    path: { type: 'string', description: 'file path, relative to the project' },
    content: { type: 'string', description: 'the file content (or the part to append)' },
    append: { type: 'boolean', description: 'add to the end of the file instead of replacing it' },
  },
  required: ['path', 'content'],
  async run(a, env) {
    const abs = resolvePath(env.cwd, String(a.path));
    const append = Boolean(a.append);
    const brief = `write_file ${show(env.cwd, abs)}${append ? ' (append)' : ''}`;
    const no = await ask(env, { name: 'write_file', input: { path: show(env.cwd, abs), content: String(a.content).slice(0, 2000), chars: String(a.content).length, append }, kind: 'edit', files: [abs] }, brief);
    if (no) return no;
    if (existsSync(abs) && statSync(abs).isDirectory()) return { ok: false, brief, files: [abs], output: `${show(env.cwd, abs)} is a folder.` };
    const existed = existsSync(abs);
    const form = existed ? normalise(readFileSync(abs, 'utf8')) : { text: '', crlf: false, bom: false };
    let content = String(a.content).replace(/\r\n/g, '\n');
    if (content && !content.endsWith('\n')) content += '\n';
    if (append && form.text) content = (form.text.endsWith('\n') ? form.text : form.text + '\n') + content;
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, restore(content, form));
    const lines = content.split('\n').length - 1;
    const verb = append && existed ? 'Appended to' : existed ? 'Replaced' : 'Created';
    return { ok: true, mutated: true, brief, files: [abs], output: `${verb} ${show(env.cwd, abs)} (now ${lines} lines).` };
  },
};

const editFile: ToolSpec = {
  name: 'edit_file',
  description: 'Change a file by replacing old_text with new_text. old_text must match the file exactly (copy it from read_file without the "12| " prefix) and occur once; include a neighbouring line to make it unique. Keep old_text short. Use replace_all to change every occurrence.',
  params: {
    path: { type: 'string', description: 'file path, relative to the project' },
    old_text: { type: 'string', description: 'exact text to replace' },
    new_text: { type: 'string', description: 'replacement text' },
    replace_all: { type: 'boolean', description: 'replace every occurrence (default false)' },
  },
  required: ['path', 'old_text', 'new_text'],
  async run(a, env) {
    const abs = resolvePath(env.cwd, String(a.path));
    const brief = `edit_file ${show(env.cwd, abs)}`;
    const no = await ask(env, { name: 'edit_file', input: { path: show(env.cwd, abs), old_text: String(a.old_text).slice(0, 2000), new_text: String(a.new_text).slice(0, 2000) }, kind: 'edit', files: [abs] }, brief);
    if (no) return no;
    if (!existsSync(abs)) return { ok: false, brief, files: [abs], output: `${show(env.cwd, abs)} does not exist. Check the path with find_files, or create the file with write_file.` };
    const form = normalise(readFileSync(abs, 'utf8'));
    const r = applyEdit(form.text, String(a.old_text), String(a.new_text), Boolean(a.replace_all));
    if (!r.ok) return { ok: false, brief, files: [abs], output: `Edit failed in ${show(env.cwd, abs)}: ${r.error}` };
    writeFileSync(abs, restore(r.content, form));
    const snippet = numbered(r.content, r.firstLine - 2, Math.min(r.lastLine + 2, r.firstLine + 30));
    const where = r.count > 1 ? `${r.count} places replaced; the first at line ${r.firstLine}` : `lines ${r.firstLine}-${r.lastLine} now read`;
    return { ok: true, mutated: true, brief, files: [abs], output: `Edited ${show(env.cwd, abs)}: ${where}:\n${snippet}${r.note ? '\n' + r.note : ''}` };
  },
};

const runShell: ToolSpec = {
  name: 'run_command',
  description: 'Run a shell command in the project folder and get its exit code and output (long output is cut in the middle). Use it for tests, builds, type checks and git status. The command must end by itself: no servers, watchers or interactive prompts.',
  params: {
    command: { type: 'string', description: 'the command line' },
    timeout_seconds: { type: 'integer', description: 'default 120, at most 600' },
  },
  required: ['command'],
  async run(a, env) {
    const command = String(a.command);
    const brief = `run_command ${command.slice(0, 100)}`;
    const no = await ask(env, { name: 'run_command', input: { command }, kind: 'shell', command, files: [env.cwd] }, brief);
    if (no) return no;
    const timeout = Math.min(600, Math.max(5, Number(a.timeout_seconds ?? 120) || 120));
    const r = await runCommand(command, { cwd: env.cwd, timeoutMs: timeout * 1000, signal: env.signal, shell: env.shell, env: env.env });
    const status = r.aborted ? 'interrupted' : r.timedOut ? `timed out after ${timeout} s (process ended)` : `exit code ${r.exitCode}`;
    const body = r.output.trim() ? trimMiddle(r.output.trim(), BUDGET.commandChars, 0.35) : '(no output)';
    return { ok: !r.aborted && !r.timedOut && r.exitCode === 0, brief: `${brief} → ${status}`, files: [env.cwd], output: `${status}, ${r.seconds.toFixed(1)} s\n${body}` };
  },
};

const updatePlan: ToolSpec = {
  name: 'update_plan',
  description: 'Write or update your plan as a short checklist ("[x] done", "[ ] open"). The latest plan survives when old steps are removed from the context, so keep it current on longer tasks.',
  params: { plan: { type: 'string', description: 'the checklist, a few short lines' } },
  required: ['plan'],
  async run(a) {
    const plan = String(a.plan).trim().slice(0, 2000);
    return { ok: true, plan, brief: 'update_plan', output: 'Plan saved.' };
  },
};

const finish: ToolSpec = {
  name: 'finish',
  description: 'End the task. Give a short summary for the owner: what you changed (files), how you checked it (commands and results), and anything left open. Use it also when you cannot go on, explaining why.',
  params: { summary: { type: 'string', description: 'the report for the owner' } },
  required: ['summary'],
  async run(a) {
    const summary = String(a.summary).trim();
    return { ok: true, finish: summary, brief: 'finish', output: 'Finished.' };
  },
};

export const TOOLS: ToolSpec[] = [readFile, listDir, findFiles, search, editFile, writeFile, runShell, updatePlan, finish];
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

export function chatTools(): ChatTool[] {
  return TOOLS.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: {
        type: 'object',
        properties: Object.fromEntries(Object.entries(t.params).map(([k, p]) => [k, { type: p.type, description: p.description }])),
        required: t.required,
      },
    },
  }));
}

/**
 * Check the arguments against the tool's parameters; coerce what is clearly meant ("12" → 12, "true" → true).
 * Returns the cleaned arguments or an error the model can act on.
 */
export function validate(name: string, args: unknown, raw?: string): { args: Args } | { error: string } {
  const spec = BY_NAME.get(name);
  if (!spec) return { error: `There is no tool "${name}". Available: ${TOOLS.map((t) => t.name).join(', ')}.` };
  const usage = `${name}(${Object.entries(spec.params).map(([k, p]) => `${k}${spec.required.includes(k) ? '' : '?'}: ${p.type}`).join(', ')})`;
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { error: `The arguments for ${name} were not a JSON object${raw ? ` (received: ${raw.slice(0, 200)})` : ''}. Call it again with a JSON object: ${usage}.` };
  }
  const out: Args = {};
  for (const [k, v] of Object.entries(args as Args)) {
    const p = spec.params[k];
    if (!p || v === null || v === undefined) continue;
    if (p.type === 'string') out[k] = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
    else if (p.type === 'integer') {
      const n = typeof v === 'number' ? v : Number(String(v).trim());
      if (!Number.isFinite(n)) return { error: `"${k}" must be a whole number, got ${JSON.stringify(v).slice(0, 50)}. Usage: ${usage}.` };
      out[k] = Math.round(n);
    } else if (p.type === 'boolean') {
      out[k] = typeof v === 'boolean' ? v : String(v).toLowerCase() === 'true';
    }
  }
  const missing = spec.required.filter((k) => out[k] === undefined || (k !== 'new_text' && k !== 'content' && out[k] === ''));
  if (missing.length) return { error: `${name} needs ${missing.map((k) => `"${k}"`).join(' and ')}. Usage: ${usage}.` };
  return { args: out };
}

export async function runTool(name: string, args: Args, env: ToolEnv): Promise<ToolOutcome> {
  const spec = BY_NAME.get(name)!;
  try {
    return await spec.run(args, env);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    const msg = err.code === 'EACCES' || err.code === 'EPERM' ? `access refused by the operating system (${err.code})` : err.code === 'EBUSY' ? 'the file is locked by another program' : err.message;
    return { ok: false, brief: name, output: `${name} failed: ${msg}` };
  }
}
