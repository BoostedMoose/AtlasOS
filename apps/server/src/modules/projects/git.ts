// Git facts of a project. Branch and remotes are read from the files in .git, so they work without a git
// executable; changed-file count and last commit ask git (async, with a timeout, never taking the index lock).
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { withTimeout } from './util.ts';

export interface GitInfo {
  git: boolean;
  /** folder holding HEAD, index and config */
  gitDir?: string;
  branch: string | null;
  dirty: number | null;
  lastCommit: number | null;
  /** remote URLs as written in .git/config */
  remotes: string[];
  /** submodules as written in .gitmodules */
  submodules: { path: string; url: string }[];
}

const EMPTY: GitInfo = { git: false, branch: null, dirty: null, lastCommit: null, remotes: [], submodules: [] };

/** git with the repository named explicitly, so it never wanders up into a repository around the project */
function run(git: string, cwd: string, gitDir: string, args: string[], timeoutMs: number, extra: string[] = []): Promise<string> {
  return new Promise((res, rej) => {
    execFile(git, ['--no-optional-locks', '-c', 'safe.directory=*', '-c', 'core.quotepath=off', ...extra, ...args], {
      cwd, windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8',
      env: { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: cwd, GIT_TERMINAL_PROMPT: '0' },
    }, (err, stdout) => (err ? rej(err) : res(stdout)));
  });
}

/** `.git` is a folder, or a file `gitdir: <path>` for worktrees and submodules. */
export async function findGitDir(project: string, timeoutMs: number, mapPath?: (p: string) => string): Promise<string | undefined> {
  const dotGit = join(project, '.git');
  try {
    const s = await withTimeout(stat(dotGit), timeoutMs, 'reading .git');
    if (s.isDirectory()) return dotGit;
    const text = await withTimeout(readFile(dotGit, 'utf8'), timeoutMs, 'reading .git');
    const m = /^gitdir:\s*(.+)$/m.exec(text);
    if (m) {
      const target = m[1].trim();
      // a worktree on a mounted share names its repository in the remote machine's own terms
      if (target.startsWith('/') && mapPath) return mapPath(target);
      return isAbsolute(target) ? target : resolve(project, target);
    }
  } catch { /* not a repository */ }
  return undefined;
}

export function parseRemotes(config: string): string[] {
  const out: string[] = [];
  let inRemote = false;
  for (const line of config.split(/\r?\n/)) {
    const sec = /^\s*\[\s*([^\]\s]+)(?:\s+"[^"]*")?\s*\]/.exec(line);
    if (sec) { inRemote = sec[1].toLowerCase() === 'remote'; continue; }
    const kv = /^\s*url\s*=\s*(.+?)\s*$/i.exec(line);
    if (inRemote && kv) out.push(kv[1]);
  }
  return out;
}

export function parseGitmodules(text: string): { path: string; url: string }[] {
  const out: { path: string; url: string }[] = [];
  let cur: { path: string; url: string } | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[submodule\b/.test(line)) { cur = { path: '', url: '' }; out.push(cur); continue; }
    const kv = /^\s*(path|url)\s*=\s*(.+?)\s*$/.exec(line);
    if (cur && kv) cur[kv[1] as 'path' | 'url'] = kv[2];
  }
  return out.filter((s) => s.path || s.url);
}

/** What the files in .git say: branch, remotes, submodules. A few small reads, no git process. */
export async function gitFiles(project: string, opts: { timeoutMs: number; mapPath?: (p: string) => string }): Promise<GitInfo> {
  const gitDir = await findGitDir(project, opts.timeoutMs, opts.mapPath);
  if (!gitDir) return { ...EMPTY };
  const info: GitInfo = { ...EMPTY, git: true, gitDir, remotes: [], submodules: [] };
  const read = (f: string) => withTimeout(readFile(f, 'utf8'), opts.timeoutMs, `reading ${f}`).catch(() => '');

  const head = (await read(join(gitDir, 'HEAD'))).trim();
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
  info.branch = ref ? ref[1] : head ? head.slice(0, 7) : null;

  // a worktree keeps its config in the common dir
  const common = (await read(join(gitDir, 'commondir'))).trim();
  const configDir = common ? resolve(gitDir, common) : gitDir;
  info.remotes = parseRemotes(await read(join(configDir, 'config')));
  info.submodules = parseGitmodules(await read(join(project, '.gitmodules')));
  return info;
}

export async function gitInfo(project: string, opts: { git: string; timeoutMs: number; slow?: boolean; mapPath?: (p: string) => string }): Promise<GitInfo> {
  const info = await gitFiles(project, opts);
  const gitDir = info.gitDir;
  // no branch: HEAD is not readable, the repository is somewhere this machine cannot see
  if (!gitDir || !info.branch) return info;

  const gitTimeout = opts.slow ? opts.timeoutMs * 4 : opts.timeoutMs;
  // a share from another operating system reports file modes this one cannot keep: every file would look changed
  const extra = opts.slow ? ['-c', 'core.fileMode=false'] : [];
  const [status, log] = await Promise.allSettled([
    run(opts.git, project, gitDir, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], gitTimeout, extra),
    run(opts.git, project, gitDir, ['log', '-1', '--format=%ct'], gitTimeout),
  ]);
  if (status.status === 'fulfilled') info.dirty = status.value.split('\0').filter((l) => /^[ MADRCU?!]{2} /.test(l)).length;
  if (log.status === 'fulfilled' && /^\d+/.test(log.value.trim())) info.lastCommit = Number(log.value.trim()) * 1000;
  else {
    // without git (or before the first commit): the time HEAD last moved
    try {
      const s = await withTimeout(stat(join(gitDir, 'logs', 'HEAD')), opts.timeoutMs, 'reading git log');
      info.lastCommit = Math.round(s.mtimeMs);
    } catch { /* no commits */ }
  }
  return info;
}
