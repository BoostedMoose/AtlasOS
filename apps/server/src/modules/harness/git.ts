// Small git helpers: every call is a child process with a timeout, never through a shell.
import { spawnSync } from 'node:child_process';

let GIT = 'git';
/** the git executable from the settings (`git`) */
export function setGitPath(path: string | undefined) {
  GIT = path?.trim() || 'git';
}

export interface GitResult { ok: boolean; out: string; err: string; code: number | null }

export function git(cwd: string, args: string[], opts: { input?: string; timeoutMs?: number; env?: Record<string, string> } = {}): GitResult {
  const r = spawnSync(GIT, args, {
    cwd, windowsHide: true, encoding: 'utf8', timeout: opts.timeoutMs ?? 30_000, input: opts.input,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env ?? {}) },
  });
  if (r.error) return { ok: false, out: '', err: r.error.message, code: null };
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim(), code: r.status };
}

export const gitOut = (cwd: string, args: string[]) => {
  const r = git(cwd, args);
  return r.ok ? r.out : undefined;
};

export interface NumStat { file: string; added: number; deleted: number; binary: boolean }

export function numstat(cwd: string, range: string): NumStat[] {
  const out = gitOut(cwd, ['diff', '--numstat', '-M', range]) ?? '';
  return out.split('\n').filter(Boolean).map((line) => {
    const [a, d, ...rest] = line.split('\t');
    let file = rest.join('\t');
    // renames: "src/{a => b}.ts" or "a => b"
    file = file.replace(/\{[^}]* => ([^}]*)\}/, '$1').replace(/^.* => /, '');
    return { file: file.replace(/\/\//g, '/'), added: Number(a) || 0, deleted: Number(d) || 0, binary: a === '-' };
  });
}
