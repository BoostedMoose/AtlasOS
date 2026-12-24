// The one way this module runs git: the program with a list of arguments (never a shell), a time limit, no questions
// on a terminal or in a window, no pager, and nothing from the environment that would point git at another repository.
import { spawn } from 'node:child_process';
import { ActionError } from '../../kernel/actions.ts';

export interface GitResult {
  ok: boolean;
  out: string;
  err: string;
  code: number | null;
  /** the output was larger than `maxBytes`: only its beginning is here */
  cut: boolean;
  timedOut: boolean;
}

export interface RunOptions {
  input?: string;
  timeoutMs?: number;
  maxBytes?: number;
}

/** Same for every call: file names as they are, no program from the repository's settings while something is only read. */
const FIXED = [
  '--no-pager', '-c', 'core.quotepath=off', '-c', 'color.ui=false', '-c', 'core.fsmonitor=false',
  '-c', 'safe.directory=*', '-c', 'log.showSignature=false', '-c', 'advice.detachedHead=false',
];

/* Paths are taken as they are, without patterns, in calls that name some. Not in the others: the switch is handed on to
 * hooks, which may use patterns, and `git stash` needs one of its own. */

/** set by a git hook or another git around us; they would send a call to the wrong repository */
const STRAY = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_EXTERNAL_DIFF', 'GIT_DIFF_OPTS', 'GIT_CONFIG_PARAMETERS'];

function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', SSH_ASKPASS_REQUIRE: 'never', GIT_PAGER: 'cat', GIT_EDITOR: 'true',
    GIT_SEQUENCE_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no', LC_ALL: 'C', LANGUAGE: 'C',
  };
  for (const k of STRAY) delete env[k];
  return env;
}

/** Sign-in data in an address never leaves this module. */
export const withoutSignIn = (s: string) => s.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, '$1');

/** What git said, short enough for a message. */
export function said(r: Pick<GitResult, 'err' | 'out' | 'timedOut'>, most = 600): string {
  if (r.timedOut) return 'git did not finish in time and was stopped';
  const text = (r.err.trim() || r.out.trim()).split('\n').map((l) => l.trimEnd())
    .filter((l) => l && !/^(hint:|warning: .*(LF|CRLF) will be replaced)/.test(l)).join('\n');
  const clean = withoutSignIn(text).replace(/^(fatal|error): /gm, '');
  return clean.length > most ? `${clean.slice(0, most)}…` : clean || 'git gave no reason';
}

export class Git {
  private program: () => string | undefined;
  constructor(program: () => string | undefined) {
    this.program = program;
  }

  run(dir: string, args: string[], opts: RunOptions = {}): Promise<GitResult> {
    const max = opts.maxBytes ?? 32 * 1024 * 1024;
    return new Promise((done, fail) => {
      const child = spawn(this.program()?.trim() || 'git', [...FIXED, ...(args.includes('--') ? ['--literal-pathspecs'] : []), ...args], { cwd: dir, windowsHide: true, env: environment(), stdio: ['pipe', 'pipe', 'pipe'] });
      const out: Buffer[] = [], err: Buffer[] = [];
      let size = 0, errSize = 0, cut = false, timedOut = false;
      const end = () => {
        // on Windows git starts the real git below itself, and that one its hooks
        if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
        else child.kill('SIGKILL');
      };
      const timer = setTimeout(() => { timedOut = true; end(); }, opts.timeoutMs ?? 30_000);
      child.stdout.on('data', (d: Buffer) => {
        if (cut) return;
        size += d.length;
        if (size > max) { out.push(d.subarray(0, d.length - (size - max))); cut = true; end(); } else out.push(d);
      });
      child.stderr.on('data', (d: Buffer) => { if ((errSize += d.length) < 256 * 1024) err.push(d); });
      child.on('error', (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        fail(new ActionError(e.code === 'ENOENT' ? 'git was not found on this computer. Set its path in Settings, or install it.' : `git could not be started: ${e.message}`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        done({ ok: code === 0 && !timedOut && !cut, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8'), code, cut, timedOut });
      });
      child.stdin.on('error', () => { /* it ended without reading everything */ });
      child.stdin.end(opts.input ?? '');
    });
  }

  /** The output, or the reason as an error the owner can read. `what`: "The commit failed" */
  async must(dir: string, args: string[], what: string, opts: RunOptions = {}): Promise<string> {
    const r = await this.run(dir, args, opts);
    if (!r.ok) throw new ActionError(`${what}: ${said(r)}`);
    return r.out;
  }

  /** The trimmed output, or undefined where git says no. */
  async ask(dir: string, args: string[], opts: RunOptions = {}): Promise<string | undefined> {
    const r = await this.run(dir, args, opts);
    return r.ok ? r.out.trim() : undefined;
  }

  /** The full id of a commit; undefined when there is none by that name. */
  commit(dir: string, name: string): Promise<string | undefined> {
    return this.ask(dir, ['rev-parse', '--verify', '-q', '--end-of-options', `${name}^{commit}`]);
  }
}
