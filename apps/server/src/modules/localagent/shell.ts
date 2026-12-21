// Run one shell command in the project: the platform's shell (Windows PowerShell on Windows,
// bash or sh on Linux), a timeout that ends the whole process tree, output merged and cleaned.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { stripAnsi } from './trim.ts';

export interface ShellInfo {
  /** what the model is told, e.g. "Windows PowerShell 5.1" */
  label: string;
  kind: 'powershell' | 'posix';
  exe: string;
  /** extra lines for the system prompt about this shell */
  notes: string;
}

let cached: ShellInfo | undefined;

export function detectShell(): ShellInfo {
  if (cached) return cached;
  if (process.platform === 'win32') {
    const pwsh = spawnSync('pwsh.exe', ['-NoLogo', '-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { windowsHide: true, encoding: 'utf8', timeout: 8000 });
    if (pwsh.status === 0 && pwsh.stdout.trim()) {
      cached = {
        label: `PowerShell ${pwsh.stdout.trim()}`, kind: 'powershell', exe: 'pwsh.exe',
        notes: 'PowerShell 7: `&&` and `||` work. Call npm and npx as npm.cmd / npx.cmd.',
      };
    } else {
      cached = {
        label: 'Windows PowerShell 5.1', kind: 'powershell', exe: 'powershell.exe',
        notes: 'Windows PowerShell 5.1: `&&` and `||` do NOT exist; separate commands with `;`. Call npm and npx as npm.cmd / npx.cmd. ' +
          'Unix tools like grep, sed, head, cat may be missing: use the search and read_file tools instead.',
      };
    }
    cached.notes += ' Output (stdout and stderr) is captured and shortened for you: do not add 2>&1, pipes to Select-Object/head/tail, or Out-String.';
  } else {
    const bash = ['/bin/bash', '/usr/bin/bash'].find((p) => existsSync(p));
    cached = bash
      ? { label: 'bash', kind: 'posix', exe: bash, notes: 'bash: `&&`, pipes and the usual Unix tools are available.' }
      : { label: 'sh', kind: 'posix', exe: '/bin/sh', notes: 'POSIX sh (no bash features): `&&` and pipes work.' };
    cached.notes += ' Output (stdout and stderr) is captured and shortened for you: no need for 2>&1 or pipes to head/tail.';
  }
  return cached;
}

export interface CommandResult {
  exitCode: number | null;
  output: string;
  timedOut: boolean;
  aborted: boolean;
  seconds: number;
}

function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
  }
}

/** Environment for commands: no colours, no prompts, and extra folders (AtlasOS's own Node) on PATH. */
export function commandEnv(extraPath: string[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', CI: '1', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', PAGER: 'cat' };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const extra = extraPath.filter((p) => existsSync(p));
  if (extra.length) env[key] = [...extra, env[key] ?? ''].join(delimiter);
  delete env.ANTHROPIC_API_KEY;
  delete env.OPENAI_API_KEY;
  // the server's own settings must not leak into a project's commands (a test server would take the port)
  for (const k of Object.keys(env)) if (k.startsWith('ATLAS_')) delete env[k];
  return env;
}

/** Folders with AtlasOS's portable Node, so `node` and `npm` work in commands even when not on PATH. */
export function toolPaths(root: string): string[] {
  return [join(root, '.tools', 'node'), join(root, '.tools', 'node', 'bin')];
}

export function runCommand(
  command: string,
  opts: { cwd: string; timeoutMs: number; signal: AbortSignal; shell: ShellInfo; env: NodeJS.ProcessEnv; maxBytes?: number },
): Promise<CommandResult> {
  const started = Date.now();
  const maxBytes = opts.maxBytes ?? 4 * 1024 * 1024;
  return new Promise((resolve) => {
    let args: string[];
    if (opts.shell.kind === 'powershell') {
      const script = [
        "$ProgressPreference = 'SilentlyContinue'",
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        '$OutputEncoding = [System.Text.Encoding]::UTF8',
        command,
        '$__ok = $?',
        'if ($LASTEXITCODE) { exit $LASTEXITCODE } elseif (-not $__ok) { exit 1 }',
      ].join('\n');
      args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
    } else {
      args = ['-c', command];
    }
    const child = spawn(opts.shell.exe, args, {
      cwd: opts.cwd, env: opts.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let dropped = 0;
    const take = (b: Buffer) => {
      if (bytes < maxBytes) { chunks.push(b); bytes += b.length; } else dropped += b.length;
    };
    child.stdout!.on('data', take);
    child.stderr!.on('data', take);
    let timedOut = false;
    let aborted = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, opts.timeoutMs);
    const onAbort = () => { aborted = true; killTree(child.pid); };
    opts.signal.addEventListener('abort', onAbort, { once: true });
    let settled = false;
    const done = (code: number | null, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal.removeEventListener('abort', onAbort);
      let output = stripAnsi(Buffer.concat(chunks).toString('utf8')).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      if (dropped) output += `\n[… ${dropped} more bytes of output dropped]`;
      resolve({ exitCode: code, output: output + extra, timedOut, aborted, seconds: (Date.now() - started) / 1000 });
    };
    child.on('error', (e) => done(null, `\n${opts.shell.label} could not be started: ${e.message}`));
    // Windows reports negative exit codes as large unsigned numbers
    child.on('close', (code) => done(code !== null && code > 0x7fffffff ? code - 0x100000000 : code));
    if (opts.signal.aborted) onAbort();
  });
}
