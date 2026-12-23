// What one tool call amounts to, for the map: its kind, the files, the lines it changes and a few words. Of a command
// only the program and a subcommand from a list leave here, of a search only where it looks: events are kept for days, and
// any other word may be a password.
import { isAbsolute, resolve } from 'node:path';
import type { Verb } from '@atlas/protocol';
import { verbOf } from '@atlas/protocol';

export interface Act { verb: Verb; text: string; files: string[]; add?: number; del?: number }

export interface Call {
  /** the provider's name of the tool */
  name: string;
  input?: unknown;
  /** what the adapter knows of the files, absolute */
  files?: string[];
  /** where the agent works */
  cwd?: string;
}

const MAX_FILES = 8;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const base = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;

// ── the kind ──

/** names verbOf would take for something else */
const OTHERWISE: [RegExp, Verb][] = [
  [/^Task(Create|Update|List|Get|Output|Stop)$|^ToolSearch$/, 'other'],
  [/^write_stdin$/, 'run'],
  [/^agent\.(spawnAgent|started)$/, 'delegate'],
  [/^agent\./, 'other'],
];
/** the tool without its server: `mcp__github__search_code`, `playwright.browser_click` */
const bare = (tool: string) => (tool.startsWith('agent.') ? tool : tool.replace(/^mcp__.*?__(?=[^_])/, '').replace(/^.*\./, ''));

export function verbFor(tool: string): Verb {
  const name = bare(tool);
  return OTHERWISE.find(([re]) => re.test(name))?.[1] ?? verbOf(name);
}

/** the same step reads the same whichever provider takes it */
const LABEL: Record<string, string> = {
  shell: 'Run', local_shell: 'Run', exec_command: 'Run', unified_exec: 'Run', exec: 'Run', run_command: 'Run', write_stdin: 'Run',
  apply_patch: 'Edit', edit_file: 'Edit', MultiEdit: 'Edit', NotebookEdit: 'Edit', write_file: 'Write', read_file: 'Read', view_image: 'View',
  list_dir: 'List', find_files: 'Find', search: 'Search', web_search: 'WebSearch', web_read: 'WebFetch', update_plan: 'Plan',
  Task: 'Agent', 'agent.spawnAgent': 'Agent', 'agent.started': 'Agent',
};

// ── the command line ──

/** `to`: where the command reads from or writes to */
interface Word { text: string; quoted: boolean; to?: boolean }

/**
 * A command line as its commands, each as its words without quotes; one that only sets variables has none, and `)` stands
 * alone. Shells differ in how they quote: wherever a text could go on as if it were a command, the reading ends.
 */
function commandsIn(line: string): Word[][] {
  const out: Word[][] = [[]];
  let text = '', quoted = false, open = false, to = false;
  const word = () => { if (open) { out.at(-1)!.push({ text, quoted, ...(to ? { to } : {}) }); to = false; } text = ''; quoted = open = false; };
  const next = () => { word(); to = false; if (out.at(-1)!.length) out.push([]); };
  const end = Math.min(line.length, 4000);
  for (let i = 0; i < end; i++) {
    const c = line[i];
    if (c === '"' || c === "'") {
      const escapes = c === '"' || text.endsWith('$'); // $'it\'s'
      let j = i + 1;
      while (j < line.length && line[j] !== c) j += escapes && line[j] === '\\' && line[j + 1] === c ? 2 : 1;
      const inner = line.slice(i + 1, j);
      // never closed, a here-string of PowerShell, or a quote that may not be the last one
      if (j >= line.length || (text === '@' && /^[ \t]*\r?\n/.test(inner)) || (c === '"' && /\$\(|`$/.test(inner))) { open = false; break; }
      text += inner;
      quoted = open = true;
      i = j;
    } else if (c === '`') {
      if (!/^\r?\n/.test(line.slice(i + 1, i + 3))) { open = false; break; }
      word();
      i += line[i + 1] === '\r' ? 2 : 1;
    } else if (c === '\\' && /\s/.test(line[i + 1] ?? '')) {
      if (line[i + 1] === ' ') { text += ' '; open = true; }
      i += line[i + 1] === '\r' ? 2 : 1;
    } else if (c === '$' && line[i + 1] === '{') {
      const j = line.indexOf('}', i);
      if (j < 0) { open = false; break; }
      text += line.slice(i, j + 1);
      open = true;
      i = j;
    } else if (c === '<' && line[i + 1] === '<') break; // a here-document: what follows is content
    else if (c === '#' && !open) { while (i + 1 < end && line[i + 1] !== '\n') i++; }
    else if (c === '>' && /[=-]$/.test(text)) text += c;
    else if (c === '<' || c === '>') {
      if (/^\d$/.test(text)) { text = ''; open = false; }
      word();
      to = true;
      if (line[i + 1] === '>') i++;
      if (line[i + 1] === '&') { i += 2; to = false; } // 2>&1
    } else if (c === '(' && open && !text.endsWith('$')) { open = false; break; } // a list or the arguments of a function
    else if (c === ')') { next(); out.at(-1)!.push({ text: c, quoted: false }); out.push([]); }
    else if (/[;&|(\n]/.test(c)) next();
    else if (/\s/.test(c)) word();
    else { text += c; open = true; }
  }
  word();
  const list = out.filter((w) => w.length).map((w) => { let i = 0; while (i < w.length && /^\w+\+?=/.test(w[i].text)) i++; return w.slice(i); });
  // a shell that is only handed a command: that one counts
  const first = list[0] ?? [], at = first.findIndex((w, i) => i > 0 && /^(-l?i?c|-command|\/c)$/i.test(w.text));
  if (at > 0 && first.slice(1, at).every((w) => /^[-/]/.test(w.text)) && /^(bash|sh|zsh|dash|pwsh|powershell|cmd)(\.exe)?$/i.test(base(first[0].text)) && first[at + 1]) {
    const rest = first.slice(at + 1);
    return commandsIn(rest[0].quoted ? rest[0].text : rest.map((w) => (w.quoted ? `'${w.text.replaceAll("'", '')}'` : w.text)).join(' '));
  }
  return list;
}

const CD = /^(cd|chdir|pushd|Set-Location|sl)$/i;
const SETS = /^(export|declare|local|readonly|set|\$.*)$/i;
const looksSecret = (s: string) => /^(?=.*\d)(?=.*[a-z])[\w+/=-]{20,}$/i.test(s) || /^(sk|pk|rk|ghp|gho|ghs|glpat|xox\w|AKIA|AIza|eyJ|hvs|github_pat)[\w.-]{8,}/.test(s);

const words = (o: Record<string, string>) => new Map(Object.entries(o).map(([k, v]) => [k, new Set(v.split(' '))]));
/** The only words of a command that are shown besides its program. Whatever is not listed may be a password. */
const KNOWN = words({
  git: 'add am apply bisect blame branch checkout cherry-pick clean clone commit config describe diff fetch gc grep init log ls-files ls-remote merge mv pull push rebase reflog remote reset restore rev-list rev-parse revert rm shortlog show stash status submodule switch tag worktree',
  'git stash': 'apply drop list pop push show', 'git worktree': 'add list prune remove', 'git submodule': 'add init status sync update',
  npm: 'run test start ci install i uninstall update outdated audit ls view pack publish link exec init version run-script', 'npm run': 'build check clean dev format lint preview start test test:unit test:e2e typecheck types watch',
  pnpm: 'run test start install i add remove update outdated audit ls exec dlx build dev lint', 'pnpm run': 'build check clean dev format lint preview start test typecheck watch',
  yarn: 'run test start install add remove upgrade build dev lint', 'yarn run': 'build check clean dev format lint preview start test typecheck watch',
  bun: 'run test install add remove build', 'bun run': 'build check dev lint start test typecheck', deno: 'run test check lint fmt task compile',
  npx: 'eslint jest playwright prettier tsc tsx vite vitest', 'npx playwright': 'test install', 'npx vite': 'build preview',
  node: '--test --check --version -v', python: '-m --version -V', 'python -m': 'black build compileall http.server isort json.tool mypy pip pytest ruff unittest venv',
  'python -m pip': 'install uninstall list show freeze check download', pip: 'install uninstall list show freeze check download',
  uv: 'run sync add remove lock pip venv tool', 'uv pip': 'install uninstall list', poetry: 'run install add remove update lock build', ruff: 'check format', pytest: '--version',
  cargo: 'add bench build check clean clippy doc fix fmt install metadata new publish remove run test tree update',
  go: 'build clean env fmt generate get install list mod run test tool version vet', 'go mod': 'download init tidy vendor verify',
  dotnet: 'add build clean format new pack publish restore run test', gradle: 'assemble build check clean test', gradlew: 'assemble build check clean test', mvn: 'clean compile install package test verify',
  make: 'all build check clean debug docs flash format install lint release run test', ninja: 'all clean flash install test', cmake: '--build --install --preset --version', ctest: '--version',
  west: 'boards build debug flash init list sign status twister update', 'idf.py': 'build clean flash fullclean menuconfig monitor size', pio: 'run test check device', platformio: 'run test check device',
  docker: 'build buildx compose cp exec images info inspect kill logs network pause ps pull push restart rm rmi run start stop system tag version volume',
  'docker compose': 'build config down exec images logs ps pull push restart rm run start stop up', 'docker-compose': 'build config down exec logs ps pull restart run start stop up',
  podman: 'build compose exec images logs ps pull push restart rm run start stop', kubectl: 'apply delete describe diff exec get logs port-forward rollout scale top',
  terraform: 'apply destroy fmt init plan validate', gh: 'api issue pr release repo run search workflow', 'gh pr': 'checkout checks close create diff edit list merge ready review status view',
  'gh issue': 'close comment create edit list status view', 'gh run': 'list rerun view watch', 'gh release': 'create list view', 'gh repo': 'clone create list view',
  apt: 'install list remove search show update upgrade', 'apt-get': 'install remove update upgrade', brew: 'info install list update upgrade', winget: 'install list search show upgrade',
  systemctl: 'daemon-reload disable enable list-units reload restart start status stop', 'kicad-cli': 'pcb sch sym fp version', tsc: '--noEmit --version',
});
const ALIAS: Record<string, string> = { python3: 'python', py: 'python', pip3: 'pip' };
/** options that stand between a program and its subcommand; the first kind takes a value */
const VALUED: Record<string, RegExp> = {
  git: /^(-C|-c|--git-dir|--work-tree)$/, npm: /^(--prefix|-w|--workspace)$/, pnpm: /^(-C|--dir|--filter)$/, yarn: /^--cwd$/, make: /^(-C|-f)$/, ninja: /^-C$/,
  docker: /^(-f|-p|--file|--project-name|--context|--env-file)$/, 'docker-compose': /^(-f|-p|--file|--project-name|--env-file)$/, kubectl: /^(-n|--namespace|--context)$/,
};
const FLAG = /^(--no-pager|--silent|--quiet|--verbose|-s|-q|\+(nightly|stable|beta))$/;

/** The program a command starts, unless the word may be something else, as a text handed to a pipe in PowerShell. */
function programOf(w: Word): string | undefined {
  if (w.quoted && !/^([a-z]:[\\/]|\.{0,2}[\\/])|\.(exe|cmd|bat|ps1|sh)$/i.test(w.text)) return undefined;
  if (/[:@]/.test(w.text.replace(/^[a-z]:(?=[\\/])/i, ''))) return undefined;
  const name = base(w.text).replace(/\.(exe|cmd|bat|ps1)$/i, '');
  return /^(?!\d+$)\w[\w.+-]*$/.test(name) && name.length <= 30 && !looksSecret(name) ? name : undefined;
}

/** What a command runs: its program and, of the known ones, the subcommand. Never an argument. */
export function commandWords(command: string): string {
  let sets = false, only = '';
  for (const all of commandsIn(command)) {
    const list = all.filter((w) => !w.to), first = list[0]?.text;
    if (!first || SETS.test(first)) { sets = true; if (/^\w+$/.test(first ?? '')) only ||= first; continue; }
    if (CD.test(first)) { only ||= first; continue; }
    if (/^(source|\.|true|:|\))$/i.test(first)) continue;
    const head = programOf(list[0]);
    if (!head) return '';
    const lower = head.toLowerCase(), program = Object.hasOwn(ALIAS, lower) ? ALIAS[lower] : lower;
    // the rest of a value that was not quoted as this reads it would stand here as well
    if (sets && !KNOWN.has(program) && !PLAIN.test(head)) return '';
    const said = [head], valued = Object.hasOwn(VALUED, program) ? VALUED[program] : undefined;
    for (let i = 1, key = program; KNOWN.has(key); i++) {
      for (; i < list.length; i++) {
        const [name, value] = list[i].text.split('=', 2);
        if (valued?.test(name)) { if (value === undefined) i++; } else if (!FLAG.test(list[i].text)) break;
      }
      const w = list[i];
      if (!w || w.quoted || !KNOWN.get(key)!.has(w.text)) break;
      said.push(w.text);
      key += ` ${w.text}`;
    }
    return said.join(' ');
  }
  return only;
}

/** programs whose plain words are files and folders */
const FILES = /^(ls|cat|head|tail|wc|tree|sort|diff|cp|mv|rm|mkdir|rmdir|touch|du|dir|Get-Content|Get-ChildItem|Get-Item|Test-Path|gc|gci)$/i;
/** the same after a pattern or a script, with the options that take no value */
const AFTER_PATTERN: Record<string, RegExp> = { grep: /^-[rRnilLEFPwxovcshHq]+$/, rg: /^-[nilFPwxovcsuU]+$/, sed: /^-[nErsi]+$/ };
const RUNS_FILE = /^(node|tsx|python|python3|py|bash|sh|zsh|ruby)$/i;
/** what they are given is a text, or a path on another machine */
const NOT_HERE = /^(echo|printf|Write-Output|Write-Host|ssh|plink|docker|podman|kubectl|wsl|adb)$/i;
const PLAIN = new RegExp(`${FILES.source}|${NOT_HERE.source}|^(grep|rg|sed|awk|find|curl|wget|less|which|sleep|pwd|eslint|vitest|jest|mypy|clang|gcc)$`, 'i');
const WINDOWS = process.platform === 'win32';

/** The file or folder a word names, absolute. Read from the text alone: to look for it would keep the whole server
 *  waiting when it lies on a drive that is asleep or gone. `named`: it stands where only a path can stand. */
function placeOf(w: Word, here: string | undefined, named: boolean): string | undefined {
  let t = w.text;
  if (t.startsWith('-')) t = /^--?[\w-]+=(.+)$/s.exec(t)?.[1] ?? '';
  if (!t || t.length > 400 || /[*?$`{}<>|"\n;=,&%~]/.test(t) || (/\s/.test(t) && !(named && w.quoted))) return undefined;
  if (/:/.test(t.replace(/^[a-z]:(?=[\\/])/i, '')) || /^([+-]?\d+|nul)$/i.test(t) || looksSecret(base(t))) return undefined;
  const drive = WINDOWS && /^\/([a-z])(\/.+)$/i.exec(t); // Git Bash
  if (drive) t = `${drive[1].toUpperCase()}:${drive[2]}`;
  if (WINDOWS ? /^([a-z]:[\\/]|\\\\\w)/i.test(t) : named ? isAbsolute(t) : /^\/(home|mnt|media|srv|opt|data|etc|var|tmp|root|Users)\/./.test(t)) return resolve(t);
  return isAbsolute(t) || !here || !named ? undefined : resolve(here, t);
}

/** Those words of a command that stand where only a path can stand. */
function pathWords(head: string, rest: Word[]): Word[] {
  if (FILES.test(head)) return rest.filter((w, i) => !w.text.startsWith('-') && (!rest[i - 1]?.text.startsWith('-') || /^-([aAfhlnprRsv1]+|Path|LiteralPath|Recurse|Force|Raw|File|Directory)$/i.test(rest[i - 1].text)));
  if (/^find$/i.test(head)) { const n = rest.findIndex((w) => /^[-(!]/.test(w.text)); return n < 0 ? rest : rest.slice(0, n); }
  if (RUNS_FILE.test(head)) return rest.slice(rest[0]?.text === '--test' ? 1 : 0).slice(0, 1).filter((w) => /\.([cm]?[jt]sx?|py|sh|rb)$/i.test(w.text));
  return [];
}

/** Files and folders a command names, as far as that is certain; without any, the folder it changes to first. */
export function commandPaths(command: string, cwd?: string): string[] {
  const start = cwd && isAbsolute(cwd) ? resolve(cwd) : undefined;
  let here = start, folder: string | undefined;
  const out: string[] = [];
  const add = (p: string | undefined) => { if (p && !out.includes(p) && out.length < MAX_FILES) out.push(p); };
  for (const all of commandsIn(command)) {
    // a target has to look like a file: people write <name> for what is to be filled in
    for (const w of all) if (w.to) add(placeOf(w, here, /[\\/]|\.\w{1,8}$/.test(w.text)));
    const [head, ...rest] = all.filter((w) => !w.to);
    if (!head) continue;
    if (/^(\)|popd|Pop-Location)$/i.test(head.text)) { if (here !== start) here = undefined; continue; }
    if (CD.test(head.text)) {
      const to = rest.filter((w) => !/^(\/d|-\w+)$/i.test(w.text));
      here = to.length === 1 ? placeOf(to[0], here, true) : undefined;
      if (here) folder = here;
      continue;
    }
    const name = programOf(head) ?? '', flags = Object.hasOwn(AFTER_PATTERN, name) ? AFTER_PATTERN[name] : undefined;
    if (NOT_HERE.test(name) || SETS.test(name)) continue;
    if (flags || /^(awk|Select-String|sls|findstr)$/i.test(name)) {
      // which word is the pattern is certain only when no option can have taken it
      const plain = rest.filter((w) => !w.text.startsWith('-'));
      if (flags && rest.every((w) => !w.text.startsWith('-') || flags.test(w.text) || /^--[a-z-]+=/.test(w.text))) for (const w of plain.slice(1)) add(placeOf(w, here, true));
      continue;
    }
    const paths = pathWords(name, rest);
    for (const w of rest) add(placeOf(w, here, paths.includes(w)));
  }
  return out.length ? out : folder ? [folder] : [];
}

function commandOf(input: Record<string, unknown>): string | undefined {
  for (const v of [input.command, input.cmd]) {
    if (typeof v === 'string') return v;
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) return v.length === 3 && /^(-l?c|-command|\/c)$/i.test(v[1]) ? v[2] : v.map((x: string) => (/^[\w@%+.,:\\/=-]+$/.test(x) ? x : `'${x.replaceAll("'", '')}'`)).join(' ');
  }
  return undefined;
}

// ── the lines ──

const split = (s: string) => (s ? s.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n') : []);
export const countLines = (s: string) => split(s).length;

/** Lines that are new and lines that are gone between two versions of a piece of text. */
export function changedLines(before: string, after: string): { add: number; del: number } {
  let a = split(before), b = split(after), i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  a = a.slice(i); b = b.slice(i);
  while (a.length && b.length && a.at(-1) === b.at(-1)) { a.pop(); b.pop(); }
  let same = 0;
  if (a.length * b.length <= 250_000) {
    let row = new Uint32Array(b.length + 1);
    for (const x of a) {
      const next = new Uint32Array(b.length + 1);
      for (let j = 0; j < b.length; j++) next[j + 1] = x === b[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]);
      row = next;
    }
    same = row[b.length];
  }
  return { add: b.length - same, del: a.length - same };
}

/** Lines of a patch: a unified diff, or the form Codex writes. */
export function patchLines(patch: string): { add: number; del: number } {
  let add = 0, del = 0, on = patch.includes('*** Begin Patch');
  for (const l of patch.split('\n')) {
    if (l.startsWith('@@')) on = true;
    else if (/^(diff --git|Index:) /.test(l)) on = false;
    else if (on && l[0] === '+') add++;
    else if (on && l[0] === '-') del++;
  }
  return { add, del };
}

/** How many lines an edit adds and takes away, from its input; nothing where the input does not say. */
export function editLines(input: Record<string, unknown>): { add?: number; del?: number } {
  const list = Array.isArray(input.changes) ? input.changes : Array.isArray(input.edits) ? input.edits : [input];
  let add: number | undefined, del: number | undefined;
  for (const e of list) {
    if (!isObj(e)) continue;
    const old = [e.old_string, e.old_text, e.old_str].find((v) => typeof v === 'string') as string | undefined;
    const now = [e.new_string, e.new_text, e.new_str].find((v) => typeof v === 'string') as string | undefined;
    const whole = [e.content, e.new_source, e.file_text].find((v) => typeof v === 'string') as string | undefined;
    const patch = [e.patch, e.input, e.code, e.diff].find((v) => typeof v === 'string' && /^(\*\*\* Begin Patch|@@|diff --git|--- )/m.test(v)) as string | undefined;
    const n: { add?: number; del?: number } = typeof e.add === 'number' || typeof e.del === 'number' ? { add: Number(e.add) || 0, del: Number(e.del) || 0 }
      : old !== undefined || now !== undefined ? changedLines(old ?? '', now ?? '')
      : patch !== undefined ? patchLines(patch)
      : whole !== undefined ? { add: countLines(whole) } : {};
    if (n.add !== undefined) add = (add ?? 0) + n.add;
    if (n.del !== undefined) del = (del ?? 0) + n.del;
  }
  return { ...(add !== undefined ? { add } : {}), ...(del !== undefined ? { del } : {}) };
}

// ── all of it ──

/** the host of an address; none where a password with odd characters may have been cut */
function hostOf(url: string): string {
  const authority = /^[a-z][a-z\d+.-]*:\/\/([^/?#\\\s]*)/i.exec(url)?.[1] ?? '';
  return /^([\w.-]+)(?::\d*)?$/.exec(authority.slice(authority.lastIndexOf('@') + 1))?.[1] ?? '';
}

export function actOf(call: Call): Act {
  const input = isObj(call.input) ? call.input : {};
  const verb = verbFor(call.name), name = bare(call.name), label = LABEL[name] ?? name;
  const from = [str(input.cwd), str(input.workdir), call.cwd].find((d) => d && isAbsolute(d));
  let files = (call.files ?? []).map((f) => (isAbsolute(f) ? resolve(f) : call.cwd && isAbsolute(call.cwd) ? resolve(call.cwd, f) : '')).filter(Boolean);
  const command = verb === 'run' ? commandOf(input) : undefined;
  if (command && !files.length) {
    files = commandPaths(command, from);
    // it names no file, but runs somewhere else than the agent works
    if (!files.length && from && call.cwd && isAbsolute(call.cwd) && resolve(from) !== resolve(call.cwd)) files = [resolve(from)];
  }
  const about = verb === 'run' ? (command ? commandWords(command) : '')
    : verb === 'web' ? hostOf(str(input.url) ?? '')
    : verb === 'delegate' ? cut(str(input.description) ?? '', 40)
    : files[0] ? base(files[0]) : /^[\w:.-]{1,40}$/.exec(str(input.skill) ?? '')?.[0] ?? '';
  return { verb, text: about ? `${label} ${about}` : label, files, ...(verb === 'edit' ? editLines(input) : {}) };
}
