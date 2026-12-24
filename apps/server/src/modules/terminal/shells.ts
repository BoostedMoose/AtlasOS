// The shells a terminal can use, and how one command is run in them. Every command gets a shell process of its own that
// begins where the last one ended: same folder, same environment variables. That way Ctrl+C can end the whole process
// tree without losing the terminal, and what the command reads from the keyboard is never the next command. What does
// not live on: shell variables that are not exported, functions and aliases.
import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import type { ShellId, TerminalShell } from '@atlas/protocol';
import { withNode } from '../../kernel/nodepath.ts';

const WIN = process.platform === 'win32';

export interface Shell extends TerminalShell { exe: string; kind: 'powershell' | 'posix' }

/** Git Bash lies next to the git.exe on the PATH; the bash.exe of Windows itself is WSL, another system. */
function gitBash(env: NodeJS.ProcessEnv): string | undefined {
  const path = env[Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'] ?? '';
  const roots = path.split(delimiter).filter((d) => existsSync(join(d, 'git.exe'))).flatMap((d) => [dirname(d), dirname(dirname(d))]);
  for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs')]) if (base) roots.push(join(base, 'Git'));
  return roots.map((r) => join(r, 'bin', 'bash.exe')).find((f) => existsSync(f));
}

/** The first one is the default. */
export function findShells(env: NodeJS.ProcessEnv = process.env): Shell[] {
  if (WIN) {
    const bash = gitBash(env);
    return [
      { id: 'powershell', name: 'PowerShell', exe: 'powershell.exe', kind: 'powershell' },
      ...(bash ? [{ id: 'gitbash' as ShellId, name: 'Git Bash', exe: bash, kind: 'posix' as const }] : []),
    ];
  }
  const bash = ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash'].find((f) => existsSync(f));
  return [
    ...(bash ? [{ id: 'bash' as ShellId, name: 'bash', exe: bash, kind: 'posix' as const }] : []),
    { id: 'sh', name: 'sh', exe: '/bin/sh', kind: 'posix' },
  ];
}

// The command arrives in an environment variable, so nothing in it has to be quoted for a command line. At the end, also
// after `exit`, comes the note: folder, processes left in the background, environment; each part ends with a zero character.

const POWERSHELL = [
  "$ProgressPreference = 'SilentlyContinue'",
  'try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; [Console]::InputEncoding = New-Object Text.UTF8Encoding $false } catch {}',
  '$OutputEncoding = New-Object Text.UTF8Encoding $false',
  '$global:__atlas = @{ mark = $env:ATLAS_TERM_MARK; text = $env:ATLAS_TERM_COMMAND; code = 1; ok = $false }',
  'Remove-Item env:ATLAS_TERM_MARK, env:ATLAS_TERM_COMMAND -ErrorAction SilentlyContinue',
  'try {',
  '  $__atlas_errors = $null',
  '  [void][Management.Automation.Language.Parser]::ParseInput($global:__atlas.text, [ref]$null, [ref]$__atlas_errors)',
  '  if ($__atlas_errors) {',
  '    foreach ($e in $__atlas_errors) { [Console]::Error.WriteLine("Line " + $e.Extent.StartLineNumber + ", character " + $e.Extent.StartColumnNumber + ": " + $e.Message) }',
  '  } else {',
  '    $global:LASTEXITCODE = 0',
  '    . ([scriptblock]::Create($global:__atlas.text + "`n;`$global:__atlas.ok = `$?"))',
  '    if ($global:LASTEXITCODE) { $global:__atlas.code = $global:LASTEXITCODE } elseif ($global:__atlas.ok) { $global:__atlas.code = 0 }',
  '  }',
  '} finally {',
  '  $z = [string][char]0',
  "  $n = (Get-Location -PSProvider FileSystem).ProviderPath + $z + $z + ((Get-ChildItem env: | ForEach-Object { $_.Name + '=' + $_.Value }) -join $z)",
  '  [Console]::Out.Write($global:__atlas.mark + $n + $global:__atlas.mark)',
  '  [Console]::Out.Flush()',
  '}',
  'exit $global:__atlas.code',
].join('\n');

const POSIX = [
  '__atlas_mark=$ATLAS_TERM_MARK; __atlas_text=$ATLAS_TERM_COMMAND; __atlas_state=$ATLAS_TERM_STATE',
  'unset ATLAS_TERM_MARK ATLAS_TERM_COMMAND ATLAS_TERM_STATE',
  // pwd -W and /proc/…/winpid: Git Bash has paths and process ids of its own
  `trap '__atlas_code=$?; trap - EXIT; __atlas_jobs=$(jobs -p 2>/dev/null); { printf %s "$__atlas_mark"; __atlas_dir=$(pwd -W 2>/dev/null || pwd); printf "%s\\0" "$__atlas_dir"; for __atlas_p in $__atlas_jobs; do cat "/proc/$__atlas_p/winpid" 2>/dev/null || echo "$__atlas_p"; done; printf "\\0"; env -0; printf %s "$__atlas_mark"; }; exit $__atlas_code' EXIT`,
  'eval "$__atlas_state"',
  'eval "$__atlas_text"',
].join('\n');

/** What a command changed in the environment, compared with how the shell came up: undefined = taken away. */
export type EnvChanges = Map<string, string | undefined>;

export interface Note { cwd: string; jobs: number[]; env: Map<string, string> }

export function readNote(text: string): Note | undefined {
  const [cwd, jobs, ...vars] = text.split('\0');
  if (!cwd?.trim() || jobs === undefined) return undefined;
  const env = new Map<string, string>();
  for (const v of vars) {
    const i = v.indexOf('=', 1);
    if (i > 0) env.set(v.slice(0, i), v.slice(i + 1));
  }
  return { cwd: cwd.trim(), jobs: jobs.split(/\s+/).map(Number).filter((n) => n > 0), env };
}

/** the shell sets these itself */
const OWN = /^(_|SHLVL|PWD|ATLAS_.*|=.*)$/;
const NAME = /^[A-Za-z_]\w*$/;

export function changesOf(base: Map<string, string>, now: Map<string, string>): EnvChanges {
  const out: EnvChanges = new Map();
  for (const [k, v] of now) if (!OWN.test(k) && base.get(k) !== v) out.set(k, v);
  for (const k of base.keys()) if (!OWN.test(k) && !now.has(k)) out.set(k, undefined);
  return out;
}

/** Windows gives a program no environment variable longer than this */
export const MAX_VAR = 30_000;

export const quotePosix = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** The changes as lines a POSIX shell runs first. Bash sees Windows' variables in its own form, so they are set inside it. */
export function statement(changes: EnvChanges): string {
  return [...changes].filter(([k]) => NAME.test(k)).map(([k, v]) => (v === undefined ? `unset ${k}` : `export ${k}=${quotePosix(v)}`)).join('\n');
}

/** The environment terminals begin with: the server's, without what belongs to AtlasOS itself. */
export function baseEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...from };
  for (const k of Object.keys(env)) if (k.startsWith('ATLAS_') || k === 'NODE_TEST_CONTEXT' || k === 'NO_COLOR') delete env[k];
  // the output goes through a pipe: programs are told that colours are welcome, and not to hold text back or page it
  Object.assign(env, { FORCE_COLOR: '1', PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PAGER: 'cat', GIT_PAGER: 'cat' });
  return withNode(env);
}

/** Program, arguments and environment that run one command. */
export function invocation(shell: Shell, command: string, mark: string, base: NodeJS.ProcessEnv, changes: EnvChanges): { file: string; args: string[]; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = { ...base };
  if (shell.kind === 'powershell') {
    for (const [k, v] of changes) {
      for (const same of Object.keys(env)) if (same.toUpperCase() === k.toUpperCase()) delete env[same];
      if (v !== undefined) env[k] = v;
    }
  } else env.ATLAS_TERM_STATE = statement(changes);
  env.ATLAS_TERM_MARK = mark;
  env.ATLAS_TERM_COMMAND = command;
  return shell.kind === 'powershell'
    // without -InputFormat None, PowerShell would read the keyboard input away from the program it runs
    ? { file: shell.exe, args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-InputFormat', 'None', '-Command', POWERSHELL], env }
    : { file: shell.exe, args: ['-c', POSIX], env };
}
