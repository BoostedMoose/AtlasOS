// Known kinds of output, read into a short summary: node:test (spec and TAP), tsc and ESLint. Pure functions; what they do
// not recognise stays plain text.
import { plain } from './ansi.ts';

export interface Failure { name: string; message: string; file?: string; line?: number }
export interface Tests { total: number; passed: number; failed: number; skipped: number; ms?: number; failures: Failure[] }
export interface Problem { tool: 'tsc' | 'eslint'; file: string; line: number; col: number; level: 'error' | 'warning'; message: string; code?: string }
export interface Summary { tests?: Tests; problems?: Problem[] }

const MAX_LISTED = 200;
const MAX_MESSAGE = 600;

const lineOf = (text: string) => Number(text) || undefined;

/** file:///C:/a b/x.ts → C:/a b/x.ts */
export function localPath(file: string): string {
  if (!file.startsWith('file:')) return file;
  let path = file.replace(/^file:\/\//, '');
  try { path = decodeURIComponent(path); } catch { /* as it is */ }
  return path.replace(/^\/(?=[A-Za-z]:)/, '');
}

const norm = (p: string) => p.replaceAll('\\', '/').toLowerCase();
/** where in the test's own file it went wrong: more exact than where the test begins */
function inStack(stack: string[], file: string): number | undefined {
  for (const s of stack) {
    const m = /(?:\(|\s|^)((?:file:\/\/)?[^()]+?):(\d+):\d+\)?\s*$/.exec(s);
    if (m && norm(localPath(m[1].trim().replace(/^at (async )?/, ''))).endsWith(norm(file).replace(/^\.\//, ''))) return Number(m[2]);
  }
  return undefined;
}

const said = (lines: string[]) => {
  const text = lines.map((l) => l.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');
  const indent = Math.min(...text.split('\n').filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length));
  const out = text.split('\n').map((l) => l.slice(Number.isFinite(indent) ? indent : 0)).join('\n').replace(/\n{2,}/g, '\n');
  return out.length > MAX_MESSAGE ? `${out.slice(0, MAX_MESSAGE)} …` : out;
};

const TIME = /\s+\(\d[\d.]*ms\)(?:\s+#.*)?$/;

/** The part "failing tests:" of the spec reporter. */
function specFailures(lines: string[]): Failure[] {
  const out: Failure[] = [];
  for (let i = 0; i < lines.length; i++) {
    const at = /^test at (.+):(\d+):\d+$/.exec(lines[i]);
    const head = at && /^\s*✖ (.*)$/.exec(lines[i + 1] ?? '');
    if (!at || !head) continue;
    const body: string[] = [];
    let j = i + 2;
    for (; j < lines.length && (lines[j] === '' || /^\s/.test(lines[j])) && !/^test at /.test(lines[j]); j++) body.push(lines[j]);
    const cut = body.findIndex((l) => /^\s+at /.test(l));
    const message = said(cut < 0 ? body : body.slice(0, cut)).replace(/^\[?AssertionError \[ERR_ASSERTION\]: /, '').replace(/^Error: /, '');
    out.push({ name: head[1].replace(TIME, ''), message, file: localPath(at[1]), line: inStack(cut < 0 ? [] : body.slice(cut), localPath(at[1])) ?? lineOf(at[2]) });
    i = j - 1;
  }
  return out;
}

const yaml = (v: string) => (/^'.*'$/s.test(v) ? v.slice(1, -1).replaceAll("''", "'").replaceAll('\\\\', '\\') : /^".*"$/s.test(v) ? v.slice(1, -1).replace(/\\(["\\])/g, '$1') : v);

function tapFailures(lines: string[]): Failure[] {
  const out: Failure[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)not ok \d+(?: - (.*))?$/.exec(lines[i]);
    if (!m || /(^|\s)# (TODO|SKIP)\b/i.test(m[2] ?? '')) continue;
    const pad = `${m[1]}  `;
    const facts: Record<string, string> = {};
    const blocks: Record<string, string[]> = {};
    if (lines[i + 1]?.trimEnd() === `${pad}---`) {
      let key = '';
      for (i += 2; i < lines.length && lines[i].trimEnd() !== `${pad}...`; i++) {
        const f = lines[i].startsWith(pad) ? /^([\w-]+):(?: (.*))?$/.exec(lines[i].slice(pad.length)) : null;
        if (f) { key = f[1]; if (/^[|>][-+]?$/.test(f[2] ?? '')) blocks[key] = []; else facts[key] = yaml(f[2] ?? ''); } else blocks[key]?.push(lines[i].slice(pad.length + 2));
      }
    }
    // a group fails because a test in it failed, and that one is listed itself
    if (facts.failureType === 'subtestsFailed') continue;
    const at = /^(.*):(\d+):\d+$/.exec(facts.location ?? ''), file = at ? localPath(at[1]) : undefined;
    out.push({
      name: (m[2] ?? '').replace(/\\([#\\])/g, '$1'), message: said(blocks.error ?? [facts.error ?? '']),
      ...(file ? { file, line: inStack(blocks.stack ?? [facts.stack ?? ''], file) ?? lineOf(at![2]) } : {}),
    });
  }
  return out;
}

export function parseTests(text: string): Tests | undefined {
  const lines = text.split('\n');
  const sum: Record<string, number> = {};
  let runs = 0;
  for (const l of lines) {
    const m = /^(?:ℹ|#) (tests|pass|fail|cancelled|skipped|todo|duration_ms) (\d[\d.]*)$/.exec(l.trimEnd());
    if (!m) continue;
    if (m[1] === 'tests') runs++;
    // several runs in one command (workspaces) count together
    sum[m[1]] = (sum[m[1]] ?? 0) + Number(m[2]);
  }
  if (!runs || sum.pass === undefined || sum.fail === undefined) return undefined;
  const failures = [...specFailures(lines), ...tapFailures(lines)];
  return {
    total: sum.tests, passed: sum.pass, failed: sum.fail + (sum.cancelled ?? 0), skipped: (sum.skipped ?? 0) + (sum.todo ?? 0),
    ...(sum.duration_ms !== undefined ? { ms: sum.duration_ms } : {}), failures: failures.slice(0, MAX_LISTED),
  };
}

export function parseTsc(text: string): Problem[] {
  const out = new Map<string, Problem>();
  const lines = text.split('\n');
  lines.forEach((l, i) => {
    const m = /^(\S.*?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/.exec(l) ?? /^(\S.*?):(\d+):(\d+) - (error|warning) (TS\d+): (.*)$/.exec(l);
    if (!m) return;
    // the reasons follow indented; the quoted source of the long form does not belong to them
    const more: string[] = [];
    for (let j = i + 1; j < lines.length && /^ {2,}\S/.test(lines[j]) && !/~/.test(lines[j]) && more.length < 6; j++) more.push(lines[j]);
    const p: Problem = { tool: 'tsc', file: localPath(m[1]), line: Number(m[2]), col: Number(m[3]), level: m[4] as Problem['level'], code: m[5], message: [m[6], ...more].join('\n') };
    out.set(`${p.file}:${p.line}:${p.col}:${p.code}`, p);
  });
  return [...out.values()];
}

/** ESLint's standard format ("stylish"). */
export function parseEslint(text: string): Problem[] {
  const out: Problem[] = [];
  let file = '';
  for (const l of text.split('\n')) {
    const m = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)\s*$/.exec(l);
    if (m && file) {
      const rule = /^(.*\S)\s{2,}([@\w][\w@/.-]*)$/.exec(m[4]);
      out.push({ tool: 'eslint', file, line: Number(m[1]), col: Number(m[2]), level: m[3] as Problem['level'], message: rule ? rule[1] : m[4], ...(rule ? { code: rule[2] } : {}) });
    } else if (/^(\/|[A-Za-z]:[\\/])\S.*\.\w+$/.test(l.trimEnd())) file = l.trimEnd();
    else if (l.trim()) file = '';
  }
  return out;
}

/** What is known about the output of a finished command. */
export function summarize(output: string): Summary | undefined {
  const text = plain(output);
  const tests = parseTests(text);
  const problems = [...parseTsc(text), ...parseEslint(text)];
  if (!tests && !problems.length) return undefined;
  return { ...(tests ? { tests } : {}), ...(problems.length ? { problems: problems.sort((a, b) => Number(b.level === 'error') - Number(a.level === 'error')) } : {}) };
}

/** 0.4 s, 12 s, 3 min 5 s */
export function took(ms: number): string {
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.floor(Math.round(s) / 60);
  return m < 60 ? `${m} min ${Math.round(s) % 60} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** A file named by a program, as a full path. */
export function fullPath(cwd: string, file: string): string {
  if (/^([A-Za-z]:[\\/]|[\\/])/.test(file)) return file;
  const sep = /^[A-Za-z]:|\\/.test(cwd) ? '\\' : '/';
  const parts = cwd.replace(/[\\/]+$/, '').split(/[\\/]/);
  for (const p of file.split(/[\\/]/)) { if (p === '..') { if (parts.length > 1) parts.pop(); } else if (p && p !== '.') parts.push(p); }
  return parts.join(sep) || sep;
}
