// Shell command classifier for the policy. It reads a command line the way a POSIX shell or PowerShell
// would split it (quotes, chains, pipes, redirections, substitutions, script blocks, nested shells) and
// sorts every command it finds into one of four levels:
//   read  – clearly changes nothing
//   work  – changes things inside the working folder: builds, tests, edits, commits to the own branch
//   ask   – AtlasOS cannot tell what it does, or it reaches beyond the project
//   owner – deletes, moves, pushes, publishes, installs system-wide, rewrites git history or remotes,
//           changes git configuration or the harness: always the owner's decision
// The worst command decides. When in doubt the classifier says "ask"; it never guesses "read".
// It also collects the paths read and written where it can work them out, so the policy can check zones.
// This is a static reading of text: it cannot see what a program does once it runs.
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import type { FreeCommand } from '@atlas/protocol';
import { fold, isInside, resolveFrom } from './paths.ts';

export type Flavor = 'posix' | 'powershell' | 'auto';
export type Level = 'read' | 'work' | 'ask' | 'owner';
export const RANK: Record<Level, number> = { read: 0, work: 1, ask: 2, owner: 3 };

export interface ShellOptions {
  cwd: string;
  home: string;
  /** posix (bash, sh), powershell, or auto: read it both ways and keep the worse */
  flavor?: Flavor;
  /** root of the working folder; deleting disposable build output below it counts as work */
  root?: string;
  /** reads a script or package.json a command refers to; undefined when it cannot be read */
  readFile?: (path: string) => string | undefined;
  /** folder names whose deletion inside `root` loses nothing (build output, caches) */
  disposable?: string[];
  /** owner-supplied command prefixes, e.g. "just build" as work. They cannot lower an owner-level command. */
  extra?: { read?: string[]; work?: string[]; owner?: string[] };
  /** single commands the owner set for a free hand (see freehand.ts); they never lift what is marked 'fixed' */
  commands?: FreeCommand[];
  /** set while reading: this text or one that started it changes the temporary folder's variables (see changesTemp) */
  noTemp?: boolean;
}

/** One thing a command does, with the kind of action it is (FREE_ACTIONS in the protocol).
 *  'fixed': always the owner's decision. undefined: asked, unless the owner listed the command itself.
 *  'listed', 'listed-ask', 'listed-never': the owner's own rule for this command. */
export interface Need { level: Level; action?: string; text: string }

export interface ShellVerdict {
  level: Level;
  /** why, in plain words, most serious first; empty for read */
  reasons: string[];
  reads: string[];
  writes: string[];
  network: boolean;
  /** everything the command does beyond reading, most serious first */
  needs: Need[];
  /** network use other than fetching the project's dependencies */
  openNetwork: boolean;
}

const MAX_DEPTH = 4;

// ───────────────────────── accumulation ─────────────────────────

interface Reason { level: Level; text: string; unknown: boolean; action?: string }

class Acc {
  level: Level = 'read';
  reasons: Reason[] = [];
  reads = new Set<string>();
  writes = new Set<string>();
  network = false;
  /** fetches the project's dependencies */
  depsNetwork = false;
  /** the text could not be split into commands at all */
  unreadable = false;

  raise(level: Level, text: string, unknown = false, action?: string) {
    if (RANK[level] > RANK[this.level]) this.level = level;
    if (RANK[level] > 0 && !this.reasons.some((r) => r.text === text && r.action === action)) this.reasons.push({ level, text, unknown, action });
  }

  merge(o: Acc) {
    for (const r of o.reasons) this.raise(r.level, r.text, r.unknown, r.action);
    if (RANK[o.level] > RANK[this.level]) this.level = o.level;
    for (const p of o.reads) this.reads.add(p);
    for (const p of o.writes) this.writes.add(p);
    this.network ||= o.network;
    this.depsNetwork ||= o.depsNetwork;
  }

  /** inside a script, lines AtlasOS does not understand count as running the script (work); owner hits stay */
  softenUnknown() {
    for (const r of this.reasons) if (r.unknown && r.level === 'ask') r.level = 'work';
    this.level = this.reasons.reduce<Level>((m, r) => (RANK[r.level] > RANK[m] ? r.level : m), 'read');
  }

  verdict(): ShellVerdict {
    const sorted = [...this.reasons].sort((a, b) => RANK[b.level] - RANK[a.level]);
    return {
      level: this.level, reasons: [...new Set(sorted.map((r) => r.text))], reads: [...this.reads], writes: [...this.writes],
      network: this.network || this.depsNetwork, openNetwork: this.network,
      needs: sorted.map((r) => ({ level: r.level, text: r.text, action: r.action ?? (r.level === 'work' ? 'run' : r.unknown ? 'unknown' : undefined) })),
    };
  }
}

// ───────────────────────── lexing ─────────────────────────

/** sets: the variable this word sets when it stands where an assignment can (S=x, S+=x, S[1]=x); whole: it is plainly S=…
 *  vars: what the variables hold for the commands in `subs`
 *  unset: begins with a variable this line does not set; expr: a PowerShell expression ($x…, […]…); post: what follows a closing
 *  bracket at once, (…).Delete(); env: the environment variable it begins with, $env:X */
interface Word { k: 'w'; v: string; dyn: boolean; quoted: boolean; subs: string[]; sets?: string; whole?: boolean; vars?: Values; unset?: boolean; expr?: boolean; post?: boolean; env?: string }
/** exact: the text arrives as it is written. In an unquoted here-document the shell fills in variables and runs `subs`. */
interface Heredoc { k: 'heredoc'; body: string; exact: boolean; subs: string[]; vars?: Values }
type Tok =
  | Word
  | { k: 'op'; v: string }
  | { k: 'redir'; v: string }
  | { k: 'group'; text: string; kind: 'paren' | 'block'; vars?: Values }
  | Heredoc;

/** placeholder for a value only known at run time */
const DYN = '\u0000';

type Values = ReadonlyMap<string, string>;
/** either: the line is read both ways; then what the shell in question refuses to parse is no reading at all */
interface LexCtx { home: string; cwd: string; vars?: Vars; either?: boolean; noTemp?: boolean }

class LexError extends Error {}

const LOOP_MAX = 24;
const OPENS = new Set(['if', 'while', 'until', 'for', 'select', 'case', '{']);
const CLOSES = new Set(['fi', 'done', 'esac', '}']);
const BETWEEN = new Set(['then', 'else', 'elif', 'do', '!', 'time']);
/** run text or change names in a way that cannot be followed */
const OPAQUE = new Set(['eval', 'source', '.', 'trap', 'alias', 'shopt']);
/** set the variables named in their arguments */
const SETTERS = new Set(['read', 'mapfile', 'readarray', 'getopts', 'unset', 'declare', 'typeset', 'local', 'readonly', 'printf', 'let', 'select', 'wait']);

/** f() { … }, not S=() */
const definesFunction = (seg: Tok[]) => seg.some((t, i) => { const p = seg[i - 1]; return t.k === 'group' && !t.text.trim() && p?.k === 'w' && !p.sets; }) || (seg[0]?.k === 'w' && seg[0].v === 'function' && !seg[0].quoted);

/**
 * What the variables of a POSIX command line hold, as far as the line itself says so: S=.scratch/x set once, for certain
 * and with a plain value, and the variable of a `for` over a written-out list. Everything else stays unknown, as before.
 * A first reading (`survey`) finds what is set where; only then are values filled in, so that a second assignment further
 * down counts too.
 */
class Vars {
  private set = new Map<string, number>();
  private off = false;
  private now = new Map<string, string>();
  private depth = 0;
  private before = '';
  /** set in this list of commands (up to ; or a line break); `maybe`: only if what stands before && succeeded */
  private inList: string[] = [];
  private maybe: string[] = [];
  private loop?: { name: string; depth: number };
  /** the longest list a `for` runs over: the line is read once per value */
  rounds = 1;
  private surveying = true;
  private from: Values;
  private pick: number;

  constructor(from: Values = new Map(), pick = 0) { this.from = from; this.pick = pick; }

  start() {
    this.surveying = false;
    if (!this.off) for (const [k, v] of this.from) if (!this.set.has(k)) this.now.set(k, v);
    this.depth = 0;
    this.before = '';
  }

  /** the line sets it somewhere, so it no longer holds what the environment gave it */
  isSet(name: string) { return this.off || this.set.has(name); }

  get(name: string, quoted: boolean): string | undefined {
    const v = this.now.get(name);
    // unquoted, a value with blanks becomes several words
    return v && (quoted || !/\s/.test(v)) ? v : undefined;
  }

  values(): Values | undefined { return this.now.size ? new Map(this.now) : undefined; }

  /** (( S = 1 )), $((S++)) */
  arithmetic(text: string) {
    if (this.surveying && /=|\+\+|--/.test(text)) for (const m of text.matchAll(/[A-Za-z_]\w*/g)) this.count(m[0], 2);
  }

  private count(name: string, by = 1) { this.set.set(name, (this.set.get(name) ?? 0) + by); }

  /** One command has been read, up to `op`. */
  command(seg: Tok[], op: string) {
    if (!seg.length) { if (op !== '\n' || !/^(&&|\|\||\|)$/.test(this.before)) this.before = op; return; }
    const words = seg.filter((t): t is Word => t.k === 'w');
    let i = 0;
    let opened = '';
    let closed = false;
    for (; i < words.length; i++) {
      const w = words[i];
      if (w.quoted || w.dyn) break;
      if (OPENS.has(w.v)) { this.depth++; opened = w.v; if (w.v === 'for' || w.v === 'select' || w.v === 'case') { i++; break; } } else if (CLOSES.has(w.v)) { this.depth--; closed = true; } else if (!BETWEEN.has(w.v)) break;
    }
    const rest = words.slice(i);
    if (this.surveying) this.survey(seg, rest, opened);
    else if (!this.off) this.follow(seg, rest, opened, closed, op);
    this.before = op;
  }

  private survey(seg: Tok[], rest: Word[], opened: string) {
    if (opened === 'for' || opened === 'select') { if (rest[0]) this.count(rest[0].v, opened === 'for' ? 0 : 2); return; }
    if (definesFunction(seg)) { this.off = true; return; } // its commands run later, and who knows how often
    for (const w of seg) if (w.k === 'w' && w.sets) this.count(w.sets, w.whole ? 1 : 2);
    let k = 0;
    while (k < rest.length && (rest[k].sets || rest[k].v === 'builtin' || rest[k].v === 'command')) k++;
    const head = rest[k];
    if (!head) { if (rest.some((w) => w.sets === 'IFS')) this.off = true; return; } // `IFS= read x` sets it for that command only
    if (OPAQUE.has(head.v)) { this.off = true; return; }
    if (!SETTERS.has(head.v)) return;
    for (const a of rest.slice(k + 1)) {
      if (a.dyn && !a.sets) { if (head.v !== 'printf' && head.v !== 'wait') this.off = true; continue; }
      const name = /^[A-Za-z_]\w*/.exec(a.v)?.[0];
      if (name) this.count(name, 2);
    }
  }

  private follow(seg: Tok[], rest: Word[], opened: string, closed: boolean, op: string) {
    if (closed && this.loop && this.depth < this.loop.depth) { this.now.delete(this.loop.name); this.loop = undefined; }
    if (opened === 'for') {
      const name = rest[0]?.v ?? '';
      const list = rest.slice(2);
      const plain = rest[1]?.v === 'in' && list.length > 0 && list.length <= LOOP_MAX && list.every((w) => !w.dyn && !w.quoted && this.plain(w.v)) && !seg.some((t) => t.k !== 'w');
      this.now.delete(name);
      // one at a time: with two, every pair of values would have to be read
      if (plain && !this.loop && this.set.get(name) === 0) {
        this.now.set(name, list[this.pick % list.length].v);
        this.loop = { name, depth: this.depth };
        this.rounds = Math.max(this.rounds, list.length);
      }
    } else if (!opened && !closed && this.depth === 0 && (op === ';' || op === '\n' || op === '&&' || op === '') && this.before !== '||' && this.before !== '|') {
      const sets = rest[0]?.v === 'export' ? rest.slice(1) : rest;
      if (sets.length && sets.every((w) => w.sets) && !seg.some((t) => t.k !== 'w')) {
        for (const w of sets) {
          const v = w.v.slice(w.sets!.length + 1);
          // S=$(mktemp -d): its name is made at run time, but it lies in the temporary folder
          if (w.dyn && w.whole && v === DYN && this.set.get(w.sets!) === 1 && w.subs.length === 1 && /^\s*mktemp(\s+-d)?\s*$/.test(w.subs[0])) {
            this.now.set(w.sets!, `${process.env.TMPDIR || '/tmp'}/${DYN}`);
            this.inList.push(w.sets!);
            if (this.before === '&&') this.maybe.push(w.sets!);
            continue;
          }
          if (w.dyn || !w.whole || this.set.get(w.sets!) !== 1 || !this.plain(v)) continue;
          this.now.set(w.sets!, v);
          this.inList.push(w.sets!);
          if (this.before === '&&') this.maybe.push(w.sets!);
        }
      }
    }
    if (op === '&&' || op === '|') return;
    // behind the end of the list nobody knows whether the part after && ran; a list in the background sets nothing here
    for (const n of op === '&' ? this.inList : this.maybe) this.now.delete(n);
    this.maybe = [];
    if (op !== '||') this.inList = [];
  }

  private plain(v: string) { return !!v && !/^~|[\n{}\u0000]/.test(v) && !OPAQUE.has(v) && !SETTERS.has(v); }
}

/** the commands an unquoted here-document runs while the shell fills it in */
function heredocSubs(body: string): string[] {
  const subs: string[] = [];
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') { i++; continue; }
    if (body[i] === '$' && body[i + 1] === '(' && body[i + 2] !== '(') { const end = closeOf(body, i + 1, 'posix'); subs.push(body.slice(i + 2, end - 1)); i = end - 1; continue; }
    if (body[i] === '`') {
      let j = i + 1;
      while (j < body.length && body[j] !== '`') j += body[j] === '\\' ? 2 : 1;
      if (j >= body.length) throw new LexError('unclosed backquote');
      subs.push(body.slice(i + 1, j).replace(/\\([`\\$])/g, '$1'));
      i = j;
    }
  }
  return subs;
}

/** Index just after the bracket that closes the one at `i`, respecting quotes. */
function closeOf(src: string, i: number, flavor: 'posix' | 'powershell'): number {
  const open = src[i];
  const close = open === '(' ? ')' : open === '{' ? '}' : ']';
  let depth = 0;
  const heredocs: { delim: string; strip: boolean }[] = [];
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (flavor === 'posix' && c === '<' && src[j + 1] === '<' && src[j + 2] !== '<') {
      const m = /^<<(-?)\s*(['"]?)([A-Za-z_][\w-]*)\2/.exec(src.slice(j));
      if (m) { heredocs.push({ delim: m[3], strip: m[1] === '-' }); j += m[0].length - 1; continue; }
    }
    if (c === '\n' && heredocs.length) {
      // skip here-document bodies: their text is data, not syntax
      let k = j + 1;
      while (heredocs.length && k <= src.length) {
        const nl = src.indexOf('\n', k);
        const line = src.slice(k, nl < 0 ? src.length : nl).replace(/\r$/, '');
        const h = heredocs[0];
        if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) heredocs.shift();
        if (nl < 0) { k = src.length; break; }
        k = nl + 1;
      }
      j = k - 1;
      continue;
    }
    if (flavor === 'posix' && c === '\\') { j++; continue; }
    if (flavor === 'powershell' && c === '`') { j++; continue; }
    if (c === "'") {
      const end = src.indexOf("'", j + 1);
      if (end < 0) throw new LexError('unclosed quote');
      j = end;
      continue;
    }
    if (c === '"') {
      let k = j + 1;
      for (; k < src.length && src[k] !== '"'; k++) if (src[k] === (flavor === 'posix' ? '\\' : '`')) k++;
      if (k >= src.length) throw new LexError('unclosed quote');
      j = k;
      continue;
    }
    if (c === '#' && flavor === 'posix' && (j === 0 || /\s/.test(src[j - 1]))) {
      const nl = src.indexOf('\n', j);
      j = nl < 0 ? src.length : nl - 1;
      continue;
    }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return j + 1;
  }
  throw new LexError(`unclosed "${open}"`);
}

const VAR_HOME = new Set(['home', 'userprofile']);
/** The folder for temporary files, where the server's own environment names it: agents are started with the same one.
 *  A variable the environment does not set stays unknown ($TMPDIR/x would be /x). */
const VAR_TEMP = new Set(['TEMP', 'TMP', 'TMPDIR']);
const tempOf = (name: string): string | undefined => (VAR_TEMP.has(name) && process.env[name]) || undefined;
/** plainly reading one of them: $TEMP, ${TEMP}, $env:TEMP, but not the left side of an assignment */
const READS_TEMP = /\$(?:\{(?:env:)?(?:TEMP|TMP|TMPDIR)\}|(?:env:)?(?:TEMP|TMP|TMPDIR)\b)(?!\s*[-+]?=(?!=))/gi;
/** what can give a variable another value without naming it in a way that is followed here, or start a program with
 *  another environment: then nobody knows what the temporary folder's variable holds */
const CHANGES_VARS = /(?<![\w$.\/\\-])(?:unset|export|read|readarray|mapfile|declare|typeset|local|readonly|getopts|eval|source|env|exec|iex|invoke-expression)(?![\w.\/\\-])|(?:^|[;&|\n({]\s*)\.\s|\bprintf\s+-v|\bwait\s+-\w*p|(?<!\$)env:|\$env:\w*`|Environment\]?\s*::|-UseNewEnvironment|-Environment\b/i;
/**
 * Does this text touch the temporary folder's variables other than by reading them? Then they are not replaced by the
 * server's value, here and in every script the text starts: `TEMP=/ bash -c 'rm -rf "$TEMP/src"'` deletes /src.
 * Rather too careful than too trusting: a line that is held back here is only asked about as it was before.
 */
export function changesTemp(src: string): boolean {
  let text = src;
  // the text of a here-document is data for the command that gets it; where it is a script, that script is read on its own
  if (src.includes('<<')) {
    try {
      for (const t of lexPosix(src, { home: '', cwd: '' })) if (t.k === 'heredoc' && t.body) text = text.replace(t.body, '\n');
    } catch { /* not a POSIX line: nothing is left out */ }
  }
  const rest = text.replace(READS_TEMP, '');
  return /(?<![A-Za-z0-9_])(?:TEMP|TMP|TMPDIR)(?![A-Za-z0-9_])/.test(rest) || /\$\{?(?:env:)?(?:temp|tmp|tmpdir)\b/i.test(rest) || CHANGES_VARS.test(rest);
}

function lexPosix(src: string, x: LexCtx): Tok[] {
  const toks: Tok[] = [];
  const { vars } = x;
  const heredocs: { delim: string; strip: boolean; to: Heredoc }[] = [];
  let first = 0; // of the command being read
  const op = (v: string) => { vars?.command(toks.slice(first), v); toks.push({ k: 'op', v }); first = toks.length; };
  /** [[ $a =~ (x) && ( … ) ]] has brackets of its own */
  const inTest = () => toks.some((t) => t.k === 'w' && t.v === '[[');
  /** commands inside a word see what the variables hold here */
  const sees = <T extends Word | Heredoc>(w: T): T => { const v = w.subs.length ? vars?.values() : undefined; if (v) w.vars = v; return w; };
  let i = 0;
  const wordStop = (c: string) => /[\s;&|()<>]/.test(c);

  const variable = (w: Word, name: string, quoted: boolean) => {
    const n = name.toLowerCase();
    const known = vars?.get(name, quoted);
    // a value with a part made at run time (mktemp) holds only while nothing moved the temporary folder
    if (known !== undefined && !(known.includes(DYN) && x.noTemp)) { w.v += known; if (known.includes(DYN)) w.dyn = true; }
    else if (vars?.isSet(name)) { w.v += DYN; w.dyn = true; }
    else if (VAR_HOME.has(n)) w.v += x.home;
    else if (n === 'pwd') w.v += x.cwd;
    else if (!x.noTemp && tempOf(name)) w.v += tempOf(name);
    else { if (!w.v && !quoted) w.unset = true; w.v += DYN; w.dyn = true; }
  };

  const dollar = (w: Word, quoted: boolean) => {
    // at src[i] === '$'
    const nx = src[i + 1];
    if (src.startsWith('$((', i)) { const end = closeOf(src, i + 1, 'posix'); vars?.arithmetic(src.slice(i, end)); w.v += DYN; w.dyn = true; i = end; return; }
    if (nx === '(') { const end = closeOf(src, i + 1, 'posix'); w.subs.push(src.slice(i + 2, end - 1)); w.v += DYN; w.dyn = true; i = end; return; }
    if (nx === '{') {
      const end = src.indexOf('}', i);
      if (end < 0) throw new LexError('unclosed ${');
      const inner = src.slice(i + 2, end);
      const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(inner)?.[0] ?? '';
      if (name && name === inner) variable(w, name, quoted);
      else { w.v += DYN; w.dyn = true; }
      i = end + 1;
      return;
    }
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i + 1));
    if (m) { variable(w, m[0], quoted); i += 1 + m[0].length; return; }
    if (nx && /[@*#?$!0-9-]/.test(nx)) { w.v += DYN; w.dyn = true; i += 2; return; }
    w.v += '$';
    i++;
  };

  const backtick = (w: Word) => {
    let j = i + 1;
    let inner = '';
    for (; j < src.length && src[j] !== '`'; j++) {
      if (src[j] === '\\' && j + 1 < src.length) { inner += src[j + 1]; j++; } else inner += src[j];
    }
    if (j >= src.length) throw new LexError('unclosed backquote');
    w.subs.push(inner);
    w.v += DYN;
    w.dyn = true;
    i = j + 1;
  };

  const readWord = (): Word => {
    const w: Word = { k: 'w', v: '', dyn: false, quoted: false, subs: [] };
    const sets = /^([A-Za-z_]\w*)(\[[^\]\s]*\])?(\+?)=/.exec(src.slice(i, i + 200));
    if (sets) { w.sets = sets[1]; w.whole = !sets[2] && !sets[3]; }
    if (src[i] === '~' && (i + 1 >= src.length || /[\/\s;&|)]/.test(src[i + 1]))) { w.v += x.home; i++; }
    while (i < src.length && !wordStop(src[i])) {
      const c = src[i];
      if (c === '\\') {
        if (src[i + 1] === '\n') { i += 2; continue; }
        if (i + 1 < src.length) w.v += src[i + 1];
        i += 2;
      } else if (c === "'") {
        const end = src.indexOf("'", i + 1);
        if (end < 0) throw new LexError('unclosed quote');
        w.v += src.slice(i + 1, end);
        w.quoted = true;
        i = end + 1;
      } else if (c === '$' && src[i + 1] === "'") {
        let j = i + 2;
        for (; j < src.length && src[j] !== "'"; j++) {
          if (src[j] === '\\' && j + 1 < src.length) { w.v += src[j + 1] === 'n' ? '\n' : src[j + 1] === 't' ? '\t' : src[j + 1]; j++; } else w.v += src[j];
        }
        if (j >= src.length) throw new LexError('unclosed quote');
        w.quoted = true;
        i = j + 1;
      } else if (c === '"') {
        w.quoted = true;
        i++;
        while (i < src.length && src[i] !== '"') {
          const d = src[i];
          if (d === '\\' && /[$`"\\\n]/.test(src[i + 1] ?? '')) { if (src[i + 1] !== '\n') w.v += src[i + 1]; i += 2; } else if (d === '$') dollar(w, true);
          else if (d === '`') backtick(w);
          else { w.v += d; i++; }
        }
        if (i >= src.length) throw new LexError('unclosed quote');
        i++;
      } else if (c === '$') dollar(w, false);
      else if (c === '`') backtick(w);
      else { w.v += c; i++; }
    }
    return sees(w);
  };

  while (i < src.length) {
    const c = src[i];
    if (c === '\n') {
      i++;
      // here-document bodies belong to the command before the line break
      while (heredocs.length) {
        const h = heredocs.shift()!;
        const lines: string[] = [];
        let found = false;
        while (i < src.length) {
          const nl = src.indexOf('\n', i);
          const line = src.slice(i, nl < 0 ? src.length : nl);
          i = nl < 0 ? src.length : nl + 1;
          if ((h.strip ? line.replace(/^\t+/, '') : line).replace(/\r$/, '') === h.delim) { found = true; break; }
          lines.push(line);
        }
        if (!found) throw new LexError('unfinished here-document');
        h.to.body = lines.join('\n');
        if (!h.to.exact) { h.to.exact = !/[$`\\]/.test(h.to.body); h.to.subs = heredocSubs(h.to.body); }
      }
      op('\n');
      continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '\\' && src[i + 1] === '\n') { i += 2; continue; }
    if (c === '#') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
    if (src.startsWith('<(', i) || src.startsWith('>(', i)) {
      const end = closeOf(src, i + 1, 'posix');
      toks.push(sees({ k: 'w', v: DYN, dyn: true, quoted: false, subs: [src.slice(i + 2, end - 1)] }));
      i = end;
      continue;
    }
    const sep = /^(&&|\|\||\|&|;;|;|\||&(?![>]))/.exec(src.slice(i, i + 2));
    if (sep) { op(sep[1] === '|&' ? '|' : sep[1]); i += sep[1].length; continue; }
    if (c === '(') {
      if (src[i + 1] === '(') { const end = closeOf(src, i, 'posix'); vars?.arithmetic(src.slice(i, end)); toks.push({ k: 'w', v: DYN, dyn: true, quoted: false, subs: [] }); i = end; continue; }
      const end = closeOf(src, i, 'posix');
      if (x.either && !src.includes('\n') && !inTest() && noBracketHere(toks.slice(first), src, i)) throw new LexError('"(" behind a word');
      const values = vars?.values();
      toks.push({ k: 'group', text: src.slice(i + 1, end - 1), kind: 'paren', ...(values ? { vars: values } : {}) });
      i = end;
      continue;
    }
    if (c === ')') throw new LexError('unbalanced ")"');
    const rd = /^(\d*)(&>>|&>|>>|>\||>&|>|<<<|<<-|<<|<>|<&|<)/.exec(src.slice(i, i + 8));
    if (rd && (c === '<' || c === '>' || c === '&' || /\d/.test(c))) {
      i += rd[0].length;
      const opv = rd[2];
      if (opv === '<<' || opv === '<<-') {
        while (src[i] === ' ' || src[i] === '\t') i++;
        const from = i;
        const d = readWord();
        // the text follows after the line break; it belongs to the command that asked for it, not to the last one on the line
        const to: Heredoc = { k: 'heredoc', body: '', exact: /['"\\]/.test(src.slice(from, i)), subs: [] };
        const values = vars?.values();
        if (values) to.vars = values;
        heredocs.push({ delim: d.v, strip: opv === '<<-', to });
        toks.push({ k: 'redir', v: '<<' }, to);
        continue;
      }
      toks.push({ k: 'redir', v: opv });
      continue;
    }
    const w = readWord();
    // (Get-Content x).Length: bash takes no word right behind a subshell
    if (x.either && !src.includes('\n') && toks.length === first + 1 && toks[first].k === 'group' && !RESERVED_POSIX.has(w.v) && !inTest() && !toks.some((t) => t.k === 'w' && t.v === 'case')) throw new LexError('a word behind ")"');
    toks.push(w);
  }
  if (heredocs.length) throw new LexError('unfinished here-document');
  vars?.command(toks.slice(first), '');
  // if (…) { … } of PowerShell: no shell runs a line with an `if` that has no `then`
  if (x.either && !src.includes('\n')) {
    const plain = (v: RegExp) => toks.some((t) => t.k === 'w' && !t.quoted && v.test(t.v));
    const begins = (v: RegExp) => toks.some((t, k) => t.k === 'w' && !t.quoted && v.test(t.v) && (k === 0 || toks[k - 1].k === 'op'));
    if (begins(/^if$/) && !plain(/^then$/) || begins(/^(while|until)$/) && !plain(/^do$/)) throw new LexError('unfinished "if" or "while"');
  }
  return toks;
}

/** A bracket with something in it right behind the words of a command: a syntax error in bash, usual in PowerShell. Only the
 *  certain cases; what bash allows there (functions, case, arrays, patterns, [[ ( … ) ]]) does not count. */
function noBracketHere(seg: Tok[], src: string, at: number): boolean {
  const last = seg[seg.length - 1];
  if (last?.k !== 'w' || last.sets || !closedGroup(src, at)) return false;
  if (/[!?*+@=]/.test(src[at - 1] ?? '')) return false;
  if (seg.length === 1 && last.v === 'for') return true;
  if (!last.quoted && RESERVED_POSIX.has(last.v)) return false;
  return !seg.some((t) => t.k !== 'w' || (!t.quoted && /^(\[\[|case|for|select|function|coproc|time|declare|typeset|local|readonly|export|eval|let)$/.test(t.v)) || !!t.sets);
}
const closedGroup = (src: string, at: number) => /\S/.test(src.slice(at + 1, closeOf(src, at, 'posix') - 1));

function lexPowerShell(src: string, x: LexCtx): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const wordStop = (c: string) => /[\s;|&(){}<>]/.test(c);

  const variable = (w: Word) => {
    // at '$'
    if (src[i + 1] === '(') { const end = closeOf(src, i + 1, 'powershell'); w.subs.push(src.slice(i + 2, end - 1)); w.v += DYN; w.dyn = true; i = end; return; }
    if (src[i + 1] === '{') {
      const end = src.indexOf('}', i);
      if (end < 0) throw new LexError('unclosed ${');
      w.v += DYN; w.dyn = true; i = end + 1; return;
    }
    const m = /^(?:env:)?[A-Za-z_][A-Za-z0-9_]*|^_/i.exec(src.slice(i + 1));
    if (!m) { w.v += '$'; i++; return; }
    const n = m[0].toLowerCase().replace(/^env:/, '');
    if (VAR_HOME.has(n)) w.v += x.home;
    else if (n === 'pwd') w.v += x.cwd;
    else if (/^env:/i.test(m[0]) && !x.noTemp && tempOf(n.toUpperCase())) w.v += tempOf(n.toUpperCase());
    else if (n === 'null' || n === 'true' || n === 'false') w.v += `$${n}`;
    else { if (!w.v && /^env:/i.test(m[0])) w.env = m[0].slice(4); w.v += DYN; w.dyn = true; }
    i += 1 + m[0].length;
  };

  const readWord = (post = false): Word => {
    const w: Word = { k: 'w', v: '', dyn: false, quoted: false, subs: [] };
    const expression = post || src[i] === '$' || src[i] === '[';
    if (post) w.post = true;
    if (expression) w.expr = true;
    if (src[i] === '~' && (i + 1 >= src.length || /[\/\\\s;|)]/.test(src[i + 1]))) { w.v += x.home; i++; }
    if (src.startsWith("@'", i) || src.startsWith('@"', i)) {
      const q = src[i + 1];
      const end = src.indexOf(`\n${q}@`, i);
      if (end < 0) throw new LexError('unclosed here-string');
      w.v = src.slice(src.indexOf('\n', i) + 1, end);
      w.quoted = true;
      if (q === '"' && /\$/.test(w.v)) w.dyn = true;
      i = end + 3;
      return w;
    }
    while (i < src.length) {
      const c = src[i];
      if (wordStop(c)) {
        // an expression keeps its brackets: $x.Delete(), [IO.File]::Move('a','b')
        if (expression && (c === '(' || c === '{')) {
          const end = closeOf(src, i, 'powershell');
          w.v += src.slice(i, end);
          i = end;
          continue;
        }
        break;
      }
      if (c === '`') { if (src[i + 1] === '\n') { i += 2; continue; } if (i + 1 < src.length) w.v += src[i + 1]; i += 2; }
      else if (c === "'") {
        let j = i + 1;
        for (; j < src.length; j++) {
          if (src[j] === "'") { if (src[j + 1] === "'") { w.v += "'"; j++; continue; } break; }
          w.v += src[j];
        }
        if (j >= src.length) throw new LexError('unclosed quote');
        w.quoted = true;
        i = j + 1;
      } else if (c === '"') {
        w.quoted = true;
        i++;
        while (i < src.length) {
          const d = src[i];
          if (d === '"') { if (src[i + 1] === '"') { w.v += '"'; i += 2; continue; } break; }
          if (d === '`') { if (i + 1 < src.length) w.v += src[i + 1]; i += 2; } else if (d === '$') variable(w);
          else { w.v += d; i++; }
        }
        if (i >= src.length) throw new LexError('unclosed quote');
        i++;
      } else if (c === '[' && expression) {
        const end = closeOf(src, i, 'powershell');
        w.v += src.slice(i, end);
        i = end;
      } else if (c === '$') variable(w);
      else if (c === '@' && (src[i + 1] === '(' || src[i + 1] === '{')) {
        const end = closeOf(src, i + 1, 'powershell');
        if (src[i + 1] === '(') w.subs.push(src.slice(i + 2, end - 1));
        else w.subs.push(...hashSubs(src.slice(i + 2, end - 1)));
        w.v += DYN; w.dyn = true; i = end;
      } else { w.v += c; i++; }
    }
    return w;
  };

  /** nothing of the command has been read yet */
  const starts = () => { const t = toks[toks.length - 1]; return !t || (t.k === 'op' && t.v !== '|'); };

  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { toks.push({ k: 'op', v: '\n' }); i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '`' && (src[i + 1] === '\n' || src.startsWith('\r\n', i + 1))) { i += src[i + 1] === '\n' ? 2 : 3; continue; }
    if (src.startsWith('<#', i)) { const end = src.indexOf('#>', i); if (end < 0) throw new LexError('unclosed comment'); i = end + 2; continue; }
    if (c === '#') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
    if (src.startsWith('--%', i)) {
      const nl = src.indexOf('\n', i);
      const rest = src.slice(i + 3, nl < 0 ? src.length : nl);
      for (const part of rest.trim().split(/\s+/).filter(Boolean)) toks.push({ k: 'w', v: part.replace(/^"|"$/g, ''), dyn: /%\w+%/.test(part), quoted: false, subs: [] });
      i = nl < 0 ? src.length : nl;
      continue;
    }
    const op = /^(&&|\|\||;|\||&)/.exec(src.slice(i, i + 2));
    if (op) { toks.push({ k: 'op', v: op[1] }); i += op[1].length; continue; }
    if (c === '(' || c === '{') {
      const end = closeOf(src, i, 'powershell');
      toks.push({ k: 'group', text: src.slice(i + 1, end - 1), kind: c === '(' ? 'paren' : 'block' });
      i = end;
      if (c === '(' && /^(\.[\w'"$]|::|\[)/.test(src.slice(i, i + 2))) toks.push(readWord(true));
      continue;
    }
    if (c === ')' || c === '}') throw new LexError(`unbalanced "${c}"`);
    const rd = /^([1-6*]?)(>>|>)(&[1-6])?/.exec(src.slice(i, i + 5));
    if (rd && (c === '>' || /[1-6*]/.test(c))) {
      i += rd[0].length;
      toks.push({ k: 'redir', v: rd[3] ? '>&' : rd[2] });
      if (rd[3]) toks.push({ k: 'w', v: rd[3].slice(1), dyn: false, quoted: false, subs: [] });
      continue;
    }
    if (c === '<') {
      if (x.either) throw new LexError('PowerShell has no "<"');
      i++; toks.push({ k: 'redir', v: '<' }); continue;
    }
    // PowerShell parses the whole text before it runs any of it: `for f in …`, `if [ … ]` and `while read …` stop it
    if (x.either && starts()) {
      const m = /^(for|if|while)(\s+)(?=[^\s(#`<])/i.exec(src.slice(i, i + 40));
      if (m && !m[2].includes('\n')) throw new LexError(`"(" is missing after ${m[1]}`);
    }
    toks.push(readWord());
  }
  return toks;
}

/** The commands in a PowerShell hash table: brackets and script blocks, and a bare command as a value (@{ a = git push }). */
function hashSubs(text: string): string[] {
  const subs: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '`') i++;
    else if (c === "'" || c === '"') {
      if (c === '"') { // only $( … ) runs in there
        let j = i + 1;
        for (; j < text.length && text[j] !== '"'; j++) {
          if (text[j] === '`') j++;
          else if (text[j] === '$' && text[j + 1] === '(') { const end = closeOf(text, j + 1, 'powershell'); subs.push(text.slice(j + 2, end - 1)); j = end - 1; }
        }
        i = j;
      } else { const end = text.indexOf("'", i + 1); if (end < 0) break; i = end; }
    } else if (c === '(' || c === '{') {
      const end = closeOf(text, i, 'powershell');
      const inner = text.slice(i + 1, end - 1);
      subs.push(...(c === '{' && text[i - 1] === '@' ? hashSubs(inner) : [inner]));
      i = end - 1;
    } else if (c === '=') {
      const m = /^=\s*([A-Za-z][\w-]*(?:\s[^;\n]*)?)/.exec(text.slice(i));
      if (m) subs.push(m[1]);
    }
  }
  return subs;
}

// ───────────────────────── command tables ─────────────────────────

const lowerSet = (s: string) => new Set(s.trim().split(/\s+/).map((w) => w.toLowerCase()));

/** Changes nothing; any path argument is a read. */
const READ = lowerSet(`
  ls dir gci get-childitem cat type gc get-content head tail less more wc tree pwd get-location gl
  echo printf write-output write-host write-verbose write-debug write-warning write-error write-information
  which where.exe whereis get-command gcm whoami hostname date get-date uname file stat du df diff cmp comm
  uniq cut tr basename dirname realpath readlink test [ [[ true false : sleep start-sleep get-item gi get-itemproperty gp
  test-path resolve-path rvpa split-path join-path measure-object measure select-object select where-object where ?
  sort-object group-object format-table ft format-list fl format-wide out-string out-null out-host convertto-json convertfrom-json
  convertto-csv convertfrom-csv get-process ps get-service get-filehash md5sum sha1sum sha256sum sha512sum shasum
  xxd od hexdump strings column nl fold fmt expand unexpand rev seq yes id groups env printenv locale tty
  history clear cls get-history get-host get-variable gv get-alias get-module get-psdrive get-date get-culture get-uptime
  compare-object diff-object tasklist ver systeminfo nproc free uptime lsof netstat get-netipaddress ipconfig ifconfig ip
  set-variable sv new-variable nv remove-variable rv clear-variable clv clear-host export unset alias unalias local read
  shift exit return wait hash umask trap set break continue wait-process read-host get-acl get-filehash
  jq yq column bc expr man help get-help apropos whatis info
`);

/** Search tools: the first positional argument is a pattern, not a path. */
const SEARCH = lowerSet('grep egrep fgrep rg ag ack findstr select-string sls');

/** Builds, tests, linters and compilers: change only the working folder. */
const BUILD = lowerSet(`
  tsc eslint prettier vitest jest mocha ava tap vite webpack rollup esbuild parcel turbo nx biome oxlint swc
  pytest ruff black mypy flake8 pylint isort tox nox coverage bandit pyright
  gcc g++ clang clang++ cc c++ cl javac kotlinc zig swiftc rustc rustfmt gofmt golangci-lint shellcheck shfmt clang-format clang-tidy
  cmake ninja meson msbuild ctest scons bazel bazelisk ant just task gradle gradlew mvn mvnw sbt lein mix rebar3 dune stack cabal
  invoke-pester svelte-check vue-tsc astro next nuxi ng ember stylelint markdownlint cspell knip depcheck playwright cypress storybook
`);

/** Windows programs whose /x arguments are switches, not paths */
const WIN_SWITCH: Record<string, RegExp> = {
  dir: /^(\/(-?[bcdlnpqrswx4]|a(:?-?[dhrsailo]{1,4})?|o(:?-?[nsegd]{1,4})?|t(:?[caw])?|\?))+$/i,
  where: /^\/[rqft]$/i,
  tasklist: /^\/(v|svc|apps|m|fi|fo|nh)$/i,
  systeminfo: /^\/(fo|nh)$/i,
  whoami: /^\/(all|user|groups|priv|claims|upn|fqdn|logonid|fo|nh)$/i,
  tree: /^\/[fa]$/i,
};

/** System, accounts, services, scheduling, registry, firewall: always the owner's decision. */
const SYSTEM = lowerSet(`
  sudo su doas runas pkexec gsudo systemctl service launchctl sc.exe schtasks crontab at register-scheduledtask unregister-scheduledtask
  new-service set-service start-service stop-service restart-service remove-service reg reg.exe regedit setx set-executionpolicy
  netsh new-netfirewallrule set-netfirewallrule ufw iptables nft firewall-cmd shutdown reboot poweroff halt restart-computer stop-computer
  logoff format diskpart mkfs fdisk parted dd mount umount useradd usermod userdel groupadd passwd chpasswd net chown chgrp icacls takeown
  set-acl bcdedit vssadmin wmic mklink.exe set-date set-timezone dism sfc
`);

/** Package managers of the system: installing through them is system-wide. */
const SYSTEM_PKG = lowerSet(`
  apt apt-get aptitude dpkg dnf yum zypper pacman yay paru apk emerge snap flatpak brew port choco chocolatey winget scoop
  install-module install-package install-script update-module update-script uninstall-module uninstall-package msiexec add-appxpackage
  remove-appxpackage install-psresource nix-env pipx gem
`);

const DELETE = lowerSet('rm rmdir del erase rd ri remove-item unlink shred rimraf trash srm wipe clear-content clc clear-item cli clear-recyclebin');
const MOVE = lowerSet('mv move mi move-item ren rename rni rename-item');
const WRITE = lowerSet(`
  mkdir md new-item ni touch cp copy cpi copy-item xcopy robocopy set-content sc add-content ac out-file tee tee-object
  ln mklink chmod export-csv export-clixml compress-archive expand-archive tar unzip zip 7z gzip gunzip bzip2 xz patch truncate
  install new-temporaryfile
`);
const PROCESS = lowerSet('kill pkill killall taskkill stop-process spps');
const NET_CLIENT = lowerSet('curl curl.exe wget invoke-webrequest iwr invoke-restmethod irm');
const REMOTE = lowerSet('ssh scp sftp ftp tftp telnet nc ncat netcat socat rsh rlogin mosh enter-pssession new-pssession');
/** programs that talk to the network without being a download client; a hostname alone can carry data out (DNS) */
const NET_PROBE = lowerSet('nslookup dig host drill ping ping.exe tnc tracert tracepath traceroute pathping mtr certutil certutil.exe bitsadmin bitsadmin.exe arp-scan whois ftp.exe tftp.exe');
/** PowerShell nouns that reach the network, whatever the verb */
const NET_NOUN = /^(dnsname|connection|netconnection|wsman\w*|webrequest|restmethod|nettcp\w*|webserviceproxy|cimsession|pssession|mailmessage|bitstransfer|tcpclient)$/;
const OPENERS = lowerSet('code code-insiders start explorer explorer.exe open xdg-open invoke-item ii notepad notepad.exe');
const SHELLS = lowerSet('bash sh zsh dash ksh fish ash busybox pwsh powershell cmd cmd.exe pwsh.exe powershell.exe wsl wsl.exe');
const WRAPPERS = lowerSet('nohup time nice ionice stdbuf caffeinate unbuffer chronic setsid');
const INTERP = lowerSet('node deno bun tsx ts-node python python3 py pythonw ruby perl php lua Rscript julia');
const PKG_JS = lowerSet('npm pnpm yarn bun');
const NPX = lowerSet('npx pnpx bunx');

const RESERVED_POSIX = lowerSet('if then else elif fi do done while until ! { } time coproc');
const RESERVED_HEADER = lowerSet('for select case function');
const RESERVED_PS = lowerSet('if elseif else foreach for while do until switch try catch finally trap param begin process end return break continue throw exit function filter');

const SCRIPT_EXT = new Set(['.sh', '.bash', '.zsh', '.ps1', '.psm1', '.bat', '.cmd', '.py', '.js', '.mjs', '.cjs', '.ts', '.mts', '.rb', '.pl']);

/** Patterns that make a script, Makefile or program file the owner's decision. Used where a full reading is not possible. */
const OWNER_TEXT: [RegExp, string][] = [
  [/\bgit\b[^\n|;&]*?\bpush\b|["'`]git["'`]\s*,\s*\[?\s*["'`]push["'`]/i, 'contains `git push`'],
  [/\bgit\b[^\n|;&]*?\b(reset\s+--hard|rebase|filter-branch|filter-repo|update-ref|remote\s+(add|remove|rm|set-url|rename)|commit\b[^\n]*--amend)/i, 'rewrites git history or remotes'],
  [/\b(npm|pnpm|yarn|cargo|poetry|gem|vsce|ovsx|twine|dotnet\s+nuget)\s+(publish|upload|push)\b|\bgh-pages\b|\b(docker|podman)\s+push\b|\bgh\s+(release|pr\s+(create|merge)|repo\s+(create|delete))\b|\bsemantic-release\b|\brelease-it\b/i, 'publishes'],
  [/\b(sudo|apt-get|apt|choco|winget|scoop|brew|msiexec|Install-Module)\s|\bnpm\s+(i|install|add)\s+(-g|--global)\b/i, 'installs system-wide'],
];
const DELETE_TEXT: [RegExp, string][] = [
  [/(^|[\s;&|(])(rm|rmdir|del|erase|rd|unlink|shred|Remove-Item|rimraf)\s/im, 'deletes files'],
  [/(^|[\s;&|(])(mv|move|Move-Item|Rename-Item|ren)\s/im, 'moves files'],
];
/** inline program code that can reach files, processes or the network */
const CODE_RISK = /\b(open\s*\(|os\.|shutil|subprocess|pathlib|Path\s*\(|\.write|remove|unlink|rmdir|rmtree|rename|system\s*\(|popen|exec|eval|compile|__import__|getattr|importlib|socket|urllib|requests|https?\b|fetch\s*\(|child_process|require\s*\(|\bfs\b|process\.|Deno\.|Bun\.|spawn|writeFile|appendFile|mkdir|chmod|import\s*\(|File\.|IO\.|Net\.)/i;

/** the same for the languages where running a program or reading a file needs no such word: `rm x`, <>, system "…" */
const CODE_RISK_IN: Record<string, RegExp> = {
  perl: /`|<(?!STDIN>)[^\s<>=;,()]*>|\$\^|\$\{\^|[^\w\s][a-z]{0,9}e[a-z]{0,9}e[a-z]{0,9}(?=\W|$)|\bdo\s*[^{\s]|\b(use|no)\s+(?!strict\b|warnings\b|utf8\b|feature\b)|\b(system|qx|fork|syscall|\w*open\w*|unlink|link|symlink|rename|chown|utime|truncate|chroot|chdir|kill|socket\w*|connect|glob|read|sysread|readline|readlink|syswrite|evalbytes|require|tie|dbm\w+|ARGV\w*|CORE|POSIX|File|IO)\b/,
  ruby: /`|%x|\$<|\b(system|syscall|fork|open|send|__send__|public_send|method|instance_method|const_get|\w+_eval|\w+_exec|require\w*|load|autoload|File\w*|IO|Dir|Pathname|Kernel|Process|Open3|\w*Socket|URI|Gem|ObjectSpace|Fiddle|RubyVM|binding|TOPLEVEL_BINDING|ARGV|ARGF|trap)\b/,
  other: /`|\b(run|rm|cp|mv|touch|open|read\w*|write\w*|include\w*|using|import|ccall|download|library|source|file\w*|scan|pipe|shell\w*|load\w*|dofile|require|package|io|os|sink|save\w*|list\.files)\b/i,
};

/** variables whose value other programs run, or load code from */
const STARTS_PROGRAMS = /^(PATH|IFS|ENV|SHELL|BROWSER|PS4|PROMPT_COMMAND|BASH_.*|LD_.*|DYLD_.*|GIT_.*|SSH_.*|NODE_.*|PYTHON.*|PERL.*|RUBY.*|JAVA_.*|npm_.*|.*(PAGER|EDITOR|VISUAL|ASKPASS|LESSOPEN|_CMD|_COMMAND|_OPTS|_OPTIONS))$/i;

/** the ones among them that name a program, or settings that can name one, and are asked about wherever a line sets them */
const NAMES_PROGRAM = /^(.*(PAGER|EDITOR|VISUAL|ASKPASS)|LESSOPEN|LESSCLOSE|BROWSER|GIT_(EXTERNAL_DIFF|SSH|SSH_COMMAND|PROXY_COMMAND|EXEC_PATH|TEMPLATE_DIR|DIR|WORK_TREE|COMMON_DIR|CONFIG(?!_NOSYSTEM).*)|BASH_ENV|PROMPT_COMMAND|LD_PRELOAD|LD_AUDIT|DYLD_INSERT_LIBRARIES|PERL5OPT|PERL5DB|RUBYOPT|RIPGREP_CONFIG_PATH)$/i;
/** values that only show text or do nothing */
const HARMLESS_PROGRAM = /^((cat|less|more|most|head|tail|true|echo)( -[A-Za-z]+)*|:|)$/;
/** NODE_OPTIONS that load code */
const NODE_LOADS = /(^|\s)(-r|--require|--import|--loader|--experimental-loader)\b/;

const NULL_DEVICES = new Set(['/dev/null', '$null', 'nul', 'nul:', '/dev/stdout', '/dev/stderr']);

// ───────────────────────── analysis ─────────────────────────

interface Run {
  o: ShellOptions;
  acc: Acc;
  depth: number;
  flavor: 'posix' | 'powershell';
  /** current folder of this command line, after `cd`; null once it cannot be known */
  cwd: string | null;
  wrote: Wrote;
  /** what `echo` and the like write into the pipe that is being read */
  said?: Word[];
}

/** one of the two readings of a line whose shell is not known */
type Half = ShellOptions & { half?: true };

/** Files this very command line writes before it runs them: every text they can hold by then. `unsure`: something else changed them. */
interface Wrote { files: Map<string, { texts: string[]; unsure: boolean }>; /** the line defines functions, so the order of its commands is not the written one */ functions: boolean; /** a command set with `trap` that depends on the folder it will run in */ trap?: string }

const show = (words: Word[], max = 80) => {
  const s = words.map((w) => (w.dyn ? w.v.replace(/\u0000/g, '…') : /\s/.test(w.v) ? `"${w.v}"` : w.v)).join(' ');
  return '`' + (s.length > max ? s.slice(0, max - 1) + '…' : s) + '`';
};

/** `vars`: for a subshell or a substitution, which know the variables of the line; a new shell or a script does not. */
function child(run: Run, text: string, flavor: Flavor, cwd: string | null, script = false, vars?: Values): Acc {
  if (run.depth >= MAX_DEPTH) {
    const a = new Acc();
    a.raise('ask', 'nests commands deeper than AtlasOS follows', true);
    return a;
  }
  const a = analyze(text, { ...run.o, cwd: cwd ?? run.o.cwd }, flavor, run.depth + 1, cwd === null, run.wrote, vars);
  if (script) a.softenUnknown();
  return a;
}

function analyze(src: string, o: ShellOptions, flavor: Flavor, depth: number, cwdUnknown = false, wrote: Wrote = { files: new Map(), functions: false }, vars?: Values): Acc {
  if (!o.noTemp && changesTemp(src)) o = { ...o, noTemp: true };
  if (flavor === 'auto') {
    // a shell that cannot even parse the text will not run it: then only the other reading counts
    const half: Half = { ...o, half: true };
    const a = analyze(src, half, 'posix', depth, cwdUnknown, wrote);
    const b = analyze(src, half, 'powershell', depth, cwdUnknown, wrote);
    if (a.unreadable && !b.unreadable) return b;
    if (b.unreadable && !a.unreadable) return a;
    a.merge(b);
    return a;
  }
  const acc = new Acc();
  const at = { home: o.home, cwd: o.cwd, either: !!(o as Half).half, noTemp: o.noTemp };
  /** the line with the variables it sets filled in; a `for` over a written-out list is read once per value */
  const reading = (pick: number) => {
    const v = new Vars(vars, pick);
    lexPosix(src, { ...at, vars: v });
    v.start();
    return { toks: lexPosix(src, { ...at, vars: v }), rounds: v.rounds };
  };
  let readings: Tok[][];
  try {
    if (flavor === 'posix') {
      const { toks, rounds } = reading(0);
      readings = [toks];
      for (let pick = 1; pick < rounds; pick++) readings.push(reading(pick).toks);
    } else readings = [lexPowerShell(src, at)];
  } catch (e) {
    acc.raise('ask', `cannot be read as a ${flavor === 'posix' ? 'POSIX shell' : 'PowerShell'} command (${(e as Error).message})`, true);
    acc.unreadable = true;
    return acc;
  }
  for (const toks of readings) {
    const run: Run = { o, acc, depth, flavor, cwd: cwdUnknown ? null : o.cwd, wrote };
    let seg: Tok[] = [];
    let piped: string[] | undefined;
    const flush = (op = '') => {
      if (seg.length) {
        const out = segment(run, seg, piped);
        piped = op === '|' ? out : undefined;
        const words = seg.filter((t): t is Word => t.k === 'w');
        if (op !== '|') run.said = undefined;
        else if (/^(echo|printf|write-output)$/i.test(words[0]?.v ?? '')) run.said = [...(run.said ?? []), ...words.slice(1)];
        else if (flavor === 'powershell' && words[0]?.quoted) run.said = [...(run.said ?? []), ...words];
      }
      seg = [];
    };
    for (const t of toks) {
      if (t.k === 'op') {
        if (t.v === '&' && flavor === 'powershell' && seg.length === 0) { seg.push(t); continue; }
        flush(t.v);
        continue;
      }
      seg.push(t);
    }
    flush();
  }
  return acc;
}

function resolvePath(run: Run, w: Word): string | null {
  let v = w.v;
  if (!v || NULL_DEVICES.has(v.toLowerCase())) return null;
  const g = v.search(/[*?[\u0000]/);
  if (g >= 0) {
    const head = v.slice(0, g);
    // a value that starts with a run-time part may be anywhere
    if (head === '' && v[g] === DYN) return '';
    if (/(^|[\\/])\.\.([\\/]|$)/.test(v.slice(g))) return ''; // back out of a folder nobody can name
    if (head === '' || head === '.') return run.cwd ?? '';
    v = /[\\/]$/.test(head) ? head : dirname(head);
  }
  if (run.cwd === null && !/^([a-zA-Z]:|[\\/]|~)/.test(v)) return '';
  return resolveFrom(run.cwd ?? run.o.cwd, v);
}

/** Add paths; returns false if one could not be worked out. */
function addPaths(run: Run, words: Word[], into: 'reads' | 'writes'): boolean {
  let ok = true;
  for (const w of words) {
    // "a","b" arrives as one word: the parts count, and the whole, as a name may hold a comma
    const list = run.flavor === 'powershell' && w.v.includes(',') ? w.v.split(',').map((v) => ({ ...w, v })) : [];
    const parts = !list.length ? [w] : w.quoted ? [w, ...list] : list;
    for (const part of parts) {
      const p = resolvePath(run, part);
      if (p === null) continue;
      if (into === 'writes') for (const [f, known] of run.wrote.files) if (!p || isInside(p, f)) known.unsure = true;
      if (p === '') { ok = false; continue; }
      run.acc[into].add(p);
    }
  }
  return ok;
}

interface Args {
  all: Word[];
  /** arguments that are not options (after `--` everything) */
  pos: Word[];
  has(...flags: string[]): boolean;
  /** value of an option: `-o file`, `--output=file`, `-Path:x` */
  value(...flags: string[]): Word | undefined;
}

function args(words: Word[], valued: string[] = []): Args {
  const pos: Word[] = [];
  const flags: string[] = [];
  const takes = new Set(valued);
  let rest = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!rest && w.v === '--') { rest = true; continue; }
    if (!rest && !w.quoted && /^-./.test(w.v)) {
      flags.push(w.v);
      if ((takes.has(w.v) || (w.v.length > 2 && takes.has(w.v.toLowerCase()))) && !w.v.includes('=')) i++;
      continue;
    }
    pos.push(w);
  }
  const has = (...f: string[]) => f.some((x) => {
    // short flags are case-sensitive (-f is not -F) and may be bundled (-rf contains -f)
    if (x.length === 2) return flags.some((g) => g === x || (/^-[A-Za-z]{2,5}$/.test(g) && g.includes(x[1])));
    const l = x.toLowerCase();
    return flags.some((g) => { const h = g.toLowerCase(); return h === l || h.startsWith(l + '=') || h.startsWith(l + ':'); });
  });
  const value = (...f: string[]) => {
    const want = new Set(f.map((x) => x.toLowerCase()));
    for (let i = 0; i < words.length; i++) {
      const l = words[i].v.toLowerCase();
      if (want.has(l)) return words[i + 1];
      for (const x of want) {
        if (l.startsWith(x + '=') || l.startsWith(x + ':')) return { ...words[i], v: words[i].v.slice(x.length + 1) };
      }
    }
    return undefined;
  };
  return { all: words, pos, has, value };
}

/** Arguments the way Unix programs read them. `short`: letters that take a value (-A 3, -A3, -nA 3); `long`: names whose value may
 *  stand on its own (--file x). Quotes make no difference to the program: '-d/' is an option too. */
interface UnixArgs { pos: Word[]; opts: { name: string; value?: Word }[]; get(...names: string[]): Word[]; has(...names: string[]): boolean }
function unixArgs(words: Word[], short = '', long = '', stopAtFirst = false): UnixArgs {
  const takes = new Set(long.split(' '));
  const pos: Word[] = [];
  const opts: UnixArgs['opts'] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.v === '--') { pos.push(...words.slice(i + 1)); break; }
    if (!/^-./.test(w.v)) { if (stopAtFirst) { pos.push(...words.slice(i)); break; } pos.push(w); continue; }
    if (w.v.startsWith('--')) {
      const eq = w.v.indexOf('=');
      const name = (eq < 0 ? w.v : w.v.slice(0, eq)).slice(2);
      opts.push({ name, value: eq >= 0 ? { ...w, v: w.v.slice(eq + 1) } : takes.has(name) ? words[++i] : undefined });
      continue;
    }
    for (let k = 1; k < w.v.length; k++) {
      const name = w.v[k];
      if (!short.includes(name)) { opts.push({ name }); continue; }
      opts.push({ name, value: k + 1 < w.v.length ? { ...w, v: w.v.slice(k + 1) } : words[++i] });
      break;
    }
  }
  return {
    pos, opts,
    get: (...names) => opts.flatMap((o) => (names.includes(o.name) && o.value ? [o.value] : [])),
    has: (...names) => opts.some((o) => names.includes(o.name)),
  };
}

/** Every text a file can hold when this command line gets to it; undefined when that cannot be known. */
function textsOf(run: Run, path: string): string[] | undefined {
  const own = run.wrote.files.get(fold(path));
  const disk = run.o.readFile?.(path);
  if (!own) return disk === undefined ? undefined : [disk];
  if (own.unsure || run.wrote.functions) return undefined;
  // what was there before counts as well: the writing may stand behind a condition
  return disk === undefined ? own.texts : [...own.texts, disk];
}
/** the same where only one text can be read */
const textOf = (run: Run, path: string) => { const t = textsOf(run, path); return t?.length === 1 ? t[0] : undefined; };

/** `cat > file <<E`: the text the file gets. `cat <<E | …`: the text the next command reads. */
function catText(seg: Tok[]): { to?: Word; text: string } | undefined {
  const words = seg.filter((t, i): t is Word => t.k === 'w' && !(seg[i - 1]?.k === 'redir' && (seg[i - 1] as { v: string }).v !== '<<'));
  const docs = seg.filter((t): t is Heredoc => t.k === 'heredoc');
  const out = seg.flatMap((t, i) => (t.k === 'redir' && t.v !== '<<' ? [{ v: t.v, to: seg[i + 1] }] : []));
  if (words.length !== 1 || words[0].v !== 'cat' || docs.length !== 1 || !docs[0].exact || out.length > 1 || seg.some((t) => t.k === 'group')) return undefined;
  if (!out.length) return { text: docs[0].body };
  return /^(>|>\||>>)$/.test(out[0].v) && out[0].to?.k === 'w' && !out[0].to.dyn ? { to: out[0].to, text: docs[0].body } : undefined;
}

/** Returns what the next command of a pipe reads, where that is a text of the line itself. */
function segment(run: Run, seg: Tok[], piped?: string[]): string[] | undefined {
  const { acc } = run;
  const words: Word[] = [];
  const heredocs: string[] = [];
  const cat = run.flavor === 'posix' ? catText(seg) : undefined;
  if (run.flavor === 'posix' && definesFunction(seg)) run.wrote.functions = true;
  let callOp = false;
  let group: Word | undefined;
  for (let i = 0; i < seg.length; i++) {
    const t = seg[i];
    if (t.k === 'op') { callOp = true; continue; }
    if (t.k === 'heredoc') { heredocs.push(t.body); for (const s of t.subs) acc.merge(child(run, s, run.flavor, run.cwd, false, t.vars)); continue; }
    if (t.k === 'group') {
      // a group runs its own commands; a subshell does not move the caller's folder
      acc.merge(child(run, t.text, run.flavor, run.cwd, false, t.vars));
      const ps = run.flavor === 'powershell';
      const name = words[0] && !words[0].dyn ? progName(words[0].v) : '';
      group = undefined;
      if (ps && t.kind === 'paren' && (!words.length || pathFrom(name, t.text))) words.push(group = { k: 'w', v: DYN, dyn: true, quoted: false, subs: [] });
      // {} is the place of the name that xargs and find fill in
      else if (ps && t.kind === 'block' && !t.text.trim() && /^(xargs|find)$/.test(name)) words.push({ k: 'w', v: '{}', dyn: false, quoted: true, subs: [] });
      continue;
    }
    if (t.k === 'redir') {
      if (t.v === '<<') continue;
      const target = seg[i + 1];
      if (t.v === '>&' || t.v === '<&') { if (target?.k === 'w' && /^(\d+|-)$/.test(target.v)) i++; else if (target?.k === 'w') { i++; redirect(run, target, '>'); } continue; }
      if (target?.k !== 'w') { acc.raise('ask', 'has a redirection AtlasOS cannot follow', true); continue; }
      i++;
      for (const s of target.subs) acc.merge(child(run, s, run.flavor, run.cwd, false, target.vars));
      redirect(run, target, t.v, cat?.to === target ? cat.text : undefined);
      continue;
    }
    for (const s of t.subs) acc.merge(child(run, s, run.flavor, run.cwd, false, t.vars));
    if (t.post) { // belongs to the bracket before it: (Get-Item x).Delete()
      if (group && words[words.length - 1] === group) words[words.length - 1] = { ...group, v: group.v + t.v };
      else methodCalls(run, DYN + t.v, show([{ ...t, v: DYN + t.v, dyn: true }]));
      continue;
    }
    words.push(t);
  }
  if (words.length) command(run, words, heredocs.length ? heredocs : piped ?? [], callOp);
  return cat && !cat.to ? [cat.text] : undefined;
}

/** PowerShell commands that read what files hold, and those that run, write or go to what they are given */
const PS_CONTENT = lowerSet('get-content gc cat type select-string sls');
const PS_PLACE = lowerSet(`. source import-module ipmo cd chdir set-location sl push-location pushd start-process saps invoke-item ii
  set-content sc add-content ac out-file tee-object new-item ni mkdir md`);
/** An argument in brackets (Join-Path $a b) is a path only known at run time. Not where the bracket is a plain listing whose
 *  own path is read as a command anyway: Select-String foo (Get-ChildItem *.ts). */
const pathFrom = (name: string, text: string) => PS_CONTENT.has(name)
  ? !/^\s*(gci|dir|ls|get-childitem|gi|get-item|rvpa|resolve-path)(\s[^|;&{}()$\n]*)?$/i.test(text)
  : PS_PLACE.has(name) || WRITE.has(name) || DELETE.has(name) || MOVE.has(name);

/** `text`: what is written, where the line says so itself */
function redirect(run: Run, target: Word, op: string, text?: string) {
  const reading = op === '<' || op === '<>' || op === '<<<';
  if (op === '<<<') return;
  if (target.dyn && !target.v.replace(/\u0000/g, '')) { run.acc.raise('ask', `${reading ? 'reads' : 'writes'} through a redirection to a path only known at run time`, true); return; }
  const path = reading ? null : resolvePath(run, target);
  const own = path ? run.wrote.files.get(fold(path)) : undefined;
  const before = own && !own.unsure ? [...own.texts] : undefined;
  const placed = addPaths(run, [target], reading ? 'reads' : 'writes');
  if (path) {
    const add = op === '>>';
    const sure = text !== undefined && (add ? !!before : !own || !!before);
    run.wrote.files.set(fold(path), { texts: sure ? [...(before ?? []), ...(add ? before!.map((t) => `${t}\n${text}`) : [text!])] : [], unsure: !sure });
  }
  if (!placed) run.acc.raise('ask', `writes through a redirection to a path AtlasOS cannot work out`, true);
  else if (!reading && !NULL_DEVICES.has(target.v.toLowerCase())) run.acc.raise('work', `writes ${target.v} through a redirection`, false, 'edit');
}

/** strip path and extension of a program name: C:\x\git.exe → git */
function progName(v: string): string {
  const b = basename(v.replace(/\\/g, '/')).toLowerCase();
  return b === 'sc.exe' ? b : b.replace(/\.(exe|com)$/, '');
}

function matchesPrefix(words: Word[], prefixes: string[] | undefined): boolean {
  if (!prefixes?.length) return false;
  const line = words.map((w) => w.v).join(' ').toLowerCase();
  return prefixes.some((p) => { const q = p.trim().toLowerCase(); return q && (line === q || line.startsWith(q + ' ')); });
}

/** The owner's rule for this very command: the longest one that fits, the stricter one of equals. "ask" and "never" hold for
 *  everything that begins like this; "allow" only for exactly this command, unless it ends with *. */
export function ruleFor(words: string[], rules: FreeCommand[] | undefined): FreeCommand | undefined {
  if (!rules?.length || !words.length) return undefined;
  const name = progName(words[0]);
  const lines = [words, [name, ...words.slice(1)]];
  if (name === 'git') {
    let i = 1;
    while (i < words.length && words[i].startsWith('-')) i += words[i] === '-C' || words[i] === '-c' ? 2 : 1;
    lines.push(['git', ...words.slice(i)]);
  }
  const said = lines.map((l) => l.join(' ').toLowerCase());
  const strict = { never: 2, ask: 1, allow: 0 };
  let best: FreeCommand | undefined;
  let length = -1;
  for (const r of rules) {
    const open = /\s*\*$/.test(r.match);
    const want = r.match.replace(/\s*\*$/, '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (!want) continue;
    if (!said.some((l) => l === want || ((open || r.do !== 'allow') && l.startsWith(want + ' ')))) continue;
    if (want.length > length || (want.length === length && strict[r.do] > strict[best!.do])) { best = r; length = want.length; }
  }
  return best;
}

function command(run: Run, input: Word[], heredocs: string[], callOp: boolean) {
  const rule = ruleFor(input.map((w) => w.v), run.o.commands);
  if (!rule) return plainCommand(run, input, heredocs, callOp);
  if (rule.do !== 'allow') {
    run.acc.raise('ask', `${show(input)} is one of your exceptions ("${rule.match}")`, false, rule.do === 'never' ? 'listed-never' : 'listed-ask');
    return plainCommand(run, input, heredocs, callOp);
  }
  // what the command does counts as allowed; where it reads and writes is still checked
  const outer = run.acc;
  const own = new Acc();
  run.acc = own;
  try { plainCommand(run, input, heredocs, callOp); } finally { run.acc = outer; }
  for (const r of own.reasons) if (r.action !== 'fixed' && !r.action?.startsWith('listed-')) r.action = 'listed';
  own.network = own.depsNetwork = false;
  outer.merge(own);
}

/** GIT_PAGER=x, PAGER=x, … before a command, in `export`, `env` or `$env:`: the value is a program other programs start. */
function programVar(run: Run, w: Word, words: Word[]) {
  const m = /^([A-Za-z_]\w*)(?:\+?=([\s\S]*))?$/.exec(w.v);
  if (!m) return;
  const [, name, value] = m;
  if (name.toUpperCase() === 'NODE_OPTIONS' ? value === undefined || !(w.dyn || NODE_LOADS.test(value)) : !NAMES_PROGRAM.test(name)) return;
  if (value !== undefined && !w.dyn && (HARMLESS_PROGRAM.test(value.trim()) || NULL_DEVICES.has(value.toLowerCase()))) return;
  run.acc.raise('ask', `${show(words)} sets ${name}, which decides what other programs start`, true);
}

const PS_VERBS = 'Add|Clear|Compare|Convert|ConvertFrom|ConvertTo|Copy|Export|Find|ForEach|Format|Get|Group|Import|Invoke|Join|Measure|Move|New|Out|Read|Remove|Rename|Resolve|Select|Set|Sort|Split|Start|Stop|Tee|Test|Wait|Where|Write';
const PS_CMDLET = new RegExp(`^(${PS_VERBS})-[A-Z][A-Za-z]+$`);

/** A line is read both ways because its shell is not known. This command does not exist in the shell of this reading, so there it
 *  does nothing; what it holds (redirections, $( … ), further commands) has been read on its own. The other reading judges it. */
function notHere(run: Run, input: Word[]): boolean {
  const words = input.slice(input.findIndex((w) => w.quoted || !/^[{}]$/.test(w.v)));
  const head = words[0];
  if (!head || head.quoted || head.subs.length) return false;
  // PowerShell has no NAME=value before a command
  if (run.flavor === 'powershell') return /^[A-Za-z_]\w*=/.test(head.v);
  if (PS_CMDLET.test(head.v) || head.v === '%' || head.v === '?') return true;
  // $_.Name and $x = …, where the line gives $x no value a POSIX shell would know
  return !!head.unset && (/^\u0000\.[A-Z][A-Za-z]*$/.test(head.v) || (head.v === DYN && /^[-+*/%]?=$/.test(words[1]?.v ?? '')));
}

function plainCommand(run: Run, input: Word[], heredocs: string[], callOp: boolean) {
  const { acc } = run;
  let words = input;
  if ((run.o as Half).half && notHere(run, input)) return;
  // reserved words, and leading assignments: FOO=1 cmd
  const reserved = run.flavor === 'posix' ? RESERVED_POSIX : RESERVED_PS;
  for (;;) {
    // FOO="a b" cmd is an assignment too; "FOO=1" cmd, quoted from its first letter, is the name of a program
    if (words.length && ((!words[0].quoted && reserved.has(words[0].v.toLowerCase())) || (run.flavor === 'posix' && (words[0].quoted ? !!words[0].sets : /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.test(words[0].v))))) { programVar(run, words[0], input); words = words.slice(1); }
    else break;
  }
  if (!words.length) return;
  // S="a b" on its own; one that names a program others start (GIT_PAGER="…") stays a question
  if (words.every((w) => w.sets && !STARTS_PROGRAMS.test(w.sets))) return;
  const head = words[0];
  if (!head.quoted && RESERVED_HEADER.has(head.v.toLowerCase()) && run.flavor === 'posix') {
    // case x in (a) rm y;; – the commands behind the patterns are not told apart from them
    if (head.v === 'case' && words.length > 3) acc.raise('ask', `${show(words)}: AtlasOS does not follow what a "case" runs`, true);
    return;
  }
  // posix function definition: name() { … } – the body is read as commands anyway
  if (run.flavor === 'posix' && /^[A-Za-z_][\w-]*\(\)$/.test(head.v)) return;

  if (run.flavor === 'powershell' && !callOp && (head.v.startsWith('$') || head.v.startsWith('[') || head.dyn && head.v.startsWith(DYN) && !head.subs.length || /^[\d'"]/.test(head.v) || head.quoted && !callOp)) {
    if (head.quoted && !head.expr && words.length === 1) return; // a bare string is just output
    expression(run, words);
    return;
  }
  if (head.dyn) {
    acc.raise('ask', `runs a command whose name is only known at run time (${show(words)})`, true);
    return;
  }

  const name = progName(head.v);
  const rest = words.slice(1);
  const a = args(rest);
  const line = show(words);
  // an argument can call a method too: Write-Host $f.Delete()
  for (const w of rest) if (w.expr) methodCalls(run, w.v, line);

  if (matchesPrefix(words, run.o.extra?.owner)) { acc.raise('owner', `${line} is on the owner's list in the policy`); return; }

  // version and help questions change nothing
  if (rest.length === 1 && /^(--version|-v|-version|--help|-h|\/\?|version|help)$/i.test(rest[0].v) && !DELETE.has(name) && !SYSTEM.has(name)) return;

  // a script given by path (./build.sh, .\tools\x.ps1); a known program given by path is read as that program
  const ext = extname(head.v).toLowerCase();
  const wrapperName = name.replace(/\.(bat|cmd)$/, '');
  if (wrapperName === 'gradlew' || wrapperName === 'mvnw') { build(run, wrapperName, a, line); return; }
  const pathLike = /[\\/]/.test(head.v) || /^\.\.?$/.test(head.v) === false && head.v.startsWith('.');
  if (SCRIPT_EXT.has(ext) || (pathLike && !known(name))) { script(run, head, rest); return; }

  const extraWork = matchesPrefix(words, run.o.extra?.work);
  const extraRead = matchesPrefix(words, run.o.extra?.read);

  const handler = HANDLERS[name];
  if (handler) { handler({ run, name, words, rest, a, line, heredocs }); return; }

  if (READ.has(name) || extraRead) { readArgs(run, WIN_SWITCH[name] ? a.pos.filter((w) => !WIN_SWITCH[name].test(w.v)) : a.pos, line); return; }
  if (SEARCH.has(name)) { search(run, name, rest, line); return; }
  if (DELETE.has(name)) { remove(run, a, line, name); return; }
  if (MOVE.has(name)) {
    acc.raise('owner', `${line} moves or renames files`, false, 'move');
    if (!addPaths(run, a.pos, 'writes') || a.pos.some((w) => w.dyn)) acc.raise('ask', `${line} moves a path only known at run time`, true, 'fixed');
    return;
  }
  if (SYSTEM.has(name)) { acc.raise('owner', `${line} changes the system (${name})`, false, 'fixed'); return; }
  if (SYSTEM_PKG.has(name)) {
    const sub = a.pos[0]?.v.toLowerCase() ?? '';
    if (/^(list|search|show|info|outdated|query|-l|--list)$/.test(sub) || /^(find-module|get-package)$/.test(name)) return;
    acc.raise('owner', `${line} installs or removes software system-wide`, false, 'install');
    return;
  }
  if (WRITE.has(name)) { write(run, name, a, line); return; }
  if (BUILD.has(name)) { build(run, name, a, line); return; }
  if (PROCESS.has(name)) { acc.raise('ask', `${line} stops processes; AtlasOS cannot tell which ones belong to the task`, false, 'process'); return; }
  if (NET_CLIENT.has(name)) { netClient(run, a, line); return; }
  if (NET_PROBE.has(name)) { acc.network = true; acc.raise('ask', `${line} contacts the network (a host name or address can carry data out)`, false, 'send'); return; }
  if (REMOTE.has(name)) { acc.raise('owner', `${line} works on another machine`, false, 'remote'); localArgs(run, a, line); return; }
  if (OPENERS.has(name)) { acc.raise('ask', `${line} opens a program on the owner's desktop`); return; }
  if (SHELLS.has(name)) { shell(run, name, rest, heredocs, line); return; }
  if (WRAPPERS.has(name)) { command(run, wrapped(rest, name), heredocs, false); return; }
  if (INTERP.has(name)) { interpreter(run, name, rest, heredocs, line); return; }
  if (extraWork) { acc.raise('work', `${line} is on the work list in the policy`); return; }

  // PowerShell verbs
  if (/^[a-z]+-[a-z]+$/.test(name)) { cmdlet(run, name, a, line); return; }
  acc.raise('ask', `${line}: AtlasOS does not know the program "${head.v}"`, true);
}

const known = (n: string) => n in HANDLERS || [READ, SEARCH, BUILD, SYSTEM, SYSTEM_PKG, DELETE, MOVE, WRITE, PROCESS, NET_CLIENT, NET_PROBE, REMOTE, OPENERS, SHELLS, WRAPPERS, INTERP, PKG_JS, NPX].some((s) => s.has(n));

interface Call { run: Run; name: string; words: Word[]; rest: Word[]; a: Args; line: string; heredocs: string[] }

function readArgs(run: Run, pos: Word[], line: string) {
  if (!addPaths(run, pos, 'reads')) run.acc.raise('ask', `${line} reads a path only known at run time`, true);
}

/** search programs: options with a value; the first other argument is the pattern unless an option gives it */
const GREP_LONG = 'after-context before-context context max-count regexp file include exclude exclude-from exclude-dir label binary-files directories devices';
const SEARCH_ARGS: Record<string, { short: string; long: string; pattern: string[]; none?: string[]; files: string[]; runs?: string[] }> = {
  grep: { short: 'ABCmefdD', long: GREP_LONG, pattern: ['e', 'f', 'regexp', 'file'], files: ['f', 'file', 'exclude-from'] },
  rg: {
    short: 'ABCefgjmMrtTEd', pattern: ['e', 'f', 'regexp', 'file'], none: ['files', 'type-list'], files: ['f', 'file', 'ignore-file'], runs: ['pre', 'hostname-bin'],
    long: 'after-context before-context color colors context context-separator dfa-size-limit encoding engine field-context-separator field-match-separator file generate glob hostname-bin hyperlink-format iglob ignore-file max-columns max-count max-depth max-filesize path-separator pre pre-glob regex-size-limit regexp replace sort sortr threads type type-add type-clear type-not',
  },
  ag: { short: 'ABCGmpW', long: 'after before context depth file-search-regex ignore ignore-dir max-count pager path-to-ignore width workers', pattern: [], files: ['p', 'path-to-ignore'], runs: ['pager'] },
  ack: { short: 'ABCm', long: 'after-context before-context context max-count pager type ignore-dir ackrc', pattern: [], none: ['f'], files: ['ackrc'], runs: ['pager'] },
};

function search(run: Run, name: string, rest: Word[], line: string) {
  if (name === 'findstr') {
    const files: Word[] = [];
    const pos: Word[] = [];
    let given = false;
    for (const w of rest) {
      const m = /^[/-]{1,2}([a-z]+)(?::([\s\S]*))?$/i.exec(w.v);
      if (!m) { pos.push(w); continue; }
      const o = m[1].toLowerCase();
      if (o === 'c' || o === 'g') given = true;
      if (/^[fgd]$/.test(o) && m[2]) files.push(...m[2].split(';').map((v) => ({ ...w, v })));
    }
    readArgs(run, [...files, ...pos.slice(given ? 0 : 1)], line);
    return;
  }
  if (name === 'select-string' || name === 'sls') { selectString(run, rest, line); return; }
  const spec = SEARCH_ARGS[name] ?? SEARCH_ARGS.grep;
  const u = unixArgs(rest, spec.short, spec.long);
  const runs = spec.runs ? u.opts.find((o) => spec.runs!.includes(o.name) && (!o.value || o.value.v)) : undefined;
  if (runs) run.acc.raise('ask', `${line} starts a program for what it searches (--${runs.name})`, true);
  const given = u.has(...spec.pattern, ...(spec.none ?? []));
  readArgs(run, [...u.get(...spec.files), ...u.pos.slice(given ? 0 : 1)], line);
}

/** Select-String [-Pattern] x [-Path] y */
function selectString(run: Run, rest: Word[], line: string) {
  const files: Word[] = [];
  const pos: Word[] = [];
  let pattern = false;
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    const m = w.quoted && !/^-[A-Za-z]+:/.test(w.v) ? null : /^-([A-Za-z]+)(?::([\s\S]*))?$/.exec(w.v);
    if (!m) { pos.push(w); continue; }
    const o = m[1].toLowerCase();
    const isPath = /^(pspath|lp|pat?h?|l\w*path|li\w*)$/.test(o) && !/^list$/.test(o);
    const takes = isPath || /^(pat\w+|inp\w*|inc\w*|exc\w*|enc\w*|co\w*|cu\w*)$/.test(o);
    if (!takes) continue;
    const value = m[2] ? { ...w, v: m[2] } : rest[++i];
    if (isPath && value) {
      files.push(value);
      // -Path a, b
      while (files[files.length - 1].v.endsWith(',') && rest[i + 1]) files.push(rest[++i]);
    } else if (/^pat/.test(o)) pattern = true;
  }
  readArgs(run, [...files, ...pos.slice(pattern ? 0 : 1)], line);
}

/** What a copy to or from another machine touches here: read and written, as it cannot be told apart. */
function localArgs(run: Run, a: Args, line: string) {
  const here = a.pos.filter((w) => !/^[^/\\]{2,}:/.test(w.v) && /[\\/.]/.test(w.v) && !/@/.test(w.v));
  if (/^`(scp|sftp|rsync)\b/.test(line) && !addPaths(run, here, 'reads')) run.acc.raise('ask', `${line} copies a path only known at run time`, true, 'fixed');
}

function disposable(run: Run, p: string): boolean {
  const root = run.o.root;
  const names = run.o.disposable ?? [];
  if (!root || !names.length || !isInside(root, p) || p.length <= root.length) return false;
  const rel = p.slice(root.length).split(/[\\/]+/).filter(Boolean);
  return rel.some((seg) => names.some((n) => n.toLowerCase() === seg.toLowerCase()));
}

function remove(run: Run, a: Args, line: string, name: string) {
  const targets = a.pos.filter((w) => !(name === 'rd' || name === 'del' || name === 'erase' || name === 'rmdir') || !/^\/[a-z]$/i.test(w.v));
  const before = new Set(run.acc.writes);
  const ok = addPaths(run, targets, 'writes');
  const added = [...run.acc.writes].filter((p) => !before.has(p));
  if (ok && added.length && added.every((p) => disposable(run, p))) {
    run.acc.raise('work', `${line} deletes build output inside the project`);
    return;
  }
  run.acc.raise('owner', `${line} deletes files`, false, 'delete');
  // with the owner's leave to delete, these are still theirs: a path nobody can see beforehand, and the project as a whole
  // a name made at run time below the temporary folder is still one of the run's own files there
  const ownTemp = (w: Word) => { const p = run.o.noTemp ? null : resolvePath(run, w); return !!p && isInside(tmpdir(), p) && !(run.o.root && isInside(run.o.root, p)); };
  if (!ok || targets.some((w) => w.dyn && !ownTemp(w))) run.acc.raise('ask', `${line} deletes a path only known at run time`, true, 'fixed');
  const root = run.o.root;
  if (root && targets.some((w) => { const p = resolvePath(run, w); return !!p && isInside(p, root); })) run.acc.raise('ask', `${line} deletes everything in the project folder`, false, 'fixed');
}

function write(run: Run, name: string, a: Args, line: string) {
  const { acc } = run;
  if (name === 'tar') {
    const flags = a.all.map((w) => w.v).join(' ');
    if (/(^|\s)-?[a-z]*t[a-z]*(\s|$)|--list/.test(flags) && !/(^|\s)-?[a-z]*[cxru][a-z]*(\s|$)/.test(flags)) { readArgs(run, a.pos, line); return; }
  }
  if (name === 'chmod' && a.pos[0]) { if (!addPaths(run, a.pos.slice(1), 'writes')) acc.raise('ask', `${line} changes a path only known at run time`, true); acc.raise('work', `${line} changes file permissions`, false, 'edit'); return; }
  if (name === 'robocopy' && a.all.some((w) => /^\/(mir|purge|mov|move)$/i.test(w.v))) { acc.raise('owner', `${line} deletes or moves files (robocopy /MIR, /PURGE or /MOVE)`); return; }
  const targets = a.pos.filter((w) => !/^\/[a-z]{1,3}(:.*)?$/i.test(w.v) || !/^(xcopy|robocopy|copy|mklink)$/.test(name));
  // for copies only the destination is written
  const copy = /^(cp|copy|cpi|copy-item|xcopy|robocopy)$/.test(name);
  const dest = a.value('-destination', '--target-directory', '-t');
  if (copy && targets.length) {
    const writes = dest ? [dest] : [targets[targets.length - 1]];
    const reads = targets.filter((t) => !writes.includes(t));
    addPaths(run, reads, 'reads');
    if (!addPaths(run, writes, 'writes')) acc.raise('ask', `${line} copies to a path only known at run time`, true);
  } else if (!addPaths(run, targets.filter((t) => !/^(-|\+)/.test(t.v)), 'writes')) acc.raise('ask', `${line} writes to a path only known at run time`, true);
  acc.raise('work', `${line} writes files`, false, 'edit');
}

function build(run: Run, name: string, a: Args, line: string) {
  const { acc } = run;
  const sub = a.pos.map((w) => w.v.toLowerCase());
  if ((name === 'mvn' || name === 'mvnw') && sub.some((s) => s === 'deploy' || s.startsWith('release:'))) { acc.raise('owner', `${line} publishes artifacts`, false, 'publish'); return; }
  if ((name === 'gradle' || name === 'gradlew') && sub.some((s) => /^publish/.test(s) || s === 'uploadarchives')) { acc.raise('owner', `${line} publishes artifacts`, false, 'publish'); return; }
  if (name === 'cmake' && a.has('--install')) { acc.raise('owner', `${line} installs into the system`, false, 'install'); return; }
  if (name === 'ninja' || name === 'just' || name === 'task') {
    if (sub.includes('install')) { acc.raise('owner', `${line} installs into the system`, false, 'install'); return; }
  }
  if (name === 'playwright' && sub[0] === 'install' && a.has('--with-deps')) { acc.raise('owner', `${line} installs system packages`, false, 'install'); return; }
  acc.raise('work', `${line} builds, tests or checks the project`);
}

function netClient(run: Run, a: Args, line: string) {
  const { acc } = run;
  acc.network = true;
  const method = a.value('-x', '--request', '-method')?.v.toUpperCase();
  const sends = a.has('-d', '--data', '--data-raw', '--data-binary', '--data-urlencode', '-F', '--form', '-T', '--upload-file', '--json', '-body', '-infile', '--post-data', '--post-file');
  if ((method && method !== 'GET' && method !== 'HEAD') || sends) {
    acc.raise('owner', `${line} sends data to a server`, false, 'send');
    // files that go along
    const files = a.all.flatMap((w) => { const m = /(?:^|=)@(.+)$/.exec(w.v); return m && m[1] !== '-' ? [{ ...w, v: m[1] }] : []; });
    const upload = a.value('-T', '--upload-file', '-infile', '--post-file');
    if (!addPaths(run, upload ? [...files, upload] : files, 'reads')) acc.raise('ask', `${line} sends a file only known at run time`, true, 'fixed');
  }
  const out = a.value('-o', '--output', '-outfile', '-O', '--output-document');
  if (out) { if (!addPaths(run, [out], 'writes')) acc.raise('ask', `${line} saves to a path only known at run time`, true); acc.raise('work', `${line} downloads a file`); return; }
  if (a.has('-O', '--remote-name')) { addPaths(run, [{ k: 'w', v: '.', dyn: false, quoted: false, subs: [] }], 'writes'); acc.raise('work', `${line} downloads a file`); return; }
}

function wrapped(rest: Word[], name: string): Word[] {
  let i = 0;
  while (i < rest.length && /^-/.test(rest[i].v)) i += /^-(n|c|p|i|o|e)$/.test(rest[i].v) && name !== 'time' ? 2 : 1;
  return rest.slice(i);
}

function script(run: Run, file: Word, rest: Word[]) {
  const { acc } = run;
  const line = show([file, ...rest]);
  if (file.dyn) { acc.raise('ask', `${line} runs a script whose path is only known at run time`, true); return; }
  const path = resolvePath(run, file);
  if (!path) { acc.raise('ask', `${line} runs a script AtlasOS cannot locate`, true); return; }
  acc.reads.add(path);
  const texts = textsOf(run, path);
  if (!texts) { acc.raise('ask', `${line} runs ${basename(path)}, which AtlasOS cannot read`, true); return; }
  for (const text of texts) scriptText(run, path, text, line);
}

function scriptText(run: Run, path: string, text: string, line: string) {
  const { acc } = run;
  const ext = extname(path).toLowerCase();
  if (['.py', '.js', '.mjs', '.cjs', '.ts', '.mts', '.rb', '.pl'].includes(ext)) { programFile(run, path, text, line); return; }
  if (ext === '.bat' || ext === '.cmd') { textScan(run, text, `${basename(path)}`, line); return; }
  const flavor: Flavor = ext === '.ps1' || ext === '.psm1' ? 'powershell' : 'posix';
  const sub = child(run, text, flavor, run.cwd, true);
  for (const r of sub.reasons) r.text = `${basename(path)}: ${r.text}`;
  acc.merge(sub);
  acc.raise('work', `${line} runs the script ${basename(path)}`);
}

/** Program files cannot be read like a shell script; look for what would make them the owner's decision. */
function programFile(run: Run, path: string, text: string, line: string) {
  for (const [re, what] of OWNER_TEXT) if (re.test(text)) { run.acc.raise('owner', `${line}: ${basename(path)} ${what}`); return; }
  run.acc.raise('work', `${line} runs ${basename(path)}; AtlasOS cannot see everything a program does`);
}

/** Batch files and Makefiles: a word scan, worst match wins. */
function textScan(run: Run, text: string, what: string, line: string) {
  for (const [re, label] of OWNER_TEXT) if (re.test(text)) { run.acc.raise('owner', `${line}: ${what} ${label}`); return; }
  for (const [re, label] of DELETE_TEXT) if (re.test(text)) { run.acc.raise('owner', `${line}: ${what} ${label}`); return; }
  run.acc.raise('work', `${line} runs ${what}`);
}

function inlineCode(run: Run, code: string, line: string, language = '') {
  for (const [re, what] of OWNER_TEXT) if (re.test(code)) { run.acc.raise('owner', `${line}: the code ${what}`); return; }
  const more = CODE_RISK_IN[language] ?? (/^(lua|php|rscript|julia)$/.test(language) ? CODE_RISK_IN.other : undefined);
  if (CODE_RISK.test(code) || more?.test(code)) run.acc.raise('ask', `${line} runs inline code that can reach files, processes or the network`, true, 'run');
}

/** Perl and Ruby: options are bundled (-pe, -lane), -i edits the files that follow, and those files are read without being named in the code. */
function perlRuby(run: Run, name: 'perl' | 'ruby', rest: Word[], heredocs: string[], line: string) {
  const { acc } = run;
  const perl = name === 'perl';
  const code: Word[] = [];
  let odd = '';
  let overFiles = false; // -n, -p, -i: the code runs for every line of the files that follow
  let inPlace: Word | undefined;
  let i = 0;
  for (; i < rest.length; i++) {
    const w = rest[i];
    if (w.v === '--') { i++; break; }
    if (!/^-./.test(w.v)) break;
    if (w.v.startsWith('--')) { if (!/^--(version|help|disable|enable|encoding|yjit|jit)\b/.test(w.v)) odd ||= w.v; continue; }
    for (let k = 1; k < w.v.length; k++) {
      const f = w.v[k];
      const tail = w.v.slice(k + 1);
      if (f === 'e' || (perl && f === 'E')) { const c = tail ? { ...w, v: tail } : rest[++i]; if (c) code.push(c); break; }
      if (f === 'i') { inPlace = { ...w, v: tail }; overFiles = true; break; }
      if (f === 'n' || f === 'p') overFiles = true;
      if (f === '0' || f === 'l') { k += /^[0-7xXa-fA-F]*/.exec(f === 'l' ? /^[0-7]*/.exec(tail)![0] : tail.replace(/[aceilnp].*$/, ''))![0].length; continue; }
      if (f === 'F' || f === 'K' || (perl && f === 'C')) break; // a separator, an encoding
      if (perl ? 'acnpstTuUvVwWXh'.includes(f) : 'acnplsSwWvUhy12'.includes(f)) continue;
      if ((f === 'M' || f === 'm') && perl && /^(strict|warnings|utf8|feature|List::Util|Data::Dumper|Time::HiRes)(=[\w,]+)?$/.test(tail)) break;
      if (f === 'r' && !perl) { const lib = tail || rest[++i]?.v; if (!/^(json|set|date|time|securerandom|bigdecimal)$/.test(lib ?? '')) odd ||= '-r'; break; }
      odd ||= `-${f}`;
      break;
    }
  }
  const files = rest.slice(i);
  if (odd) acc.raise('ask', `${line} uses ${name} with ${odd}, which can load code or change what runs`, true);
  if (inPlace) {
    // a backup name with a folder or a star puts the old text somewhere else
    if (inPlace.dyn || /[*\\/]/.test(inPlace.v) || !addPaths(run, code.length ? files : files.slice(1), 'writes')) acc.raise('ask', `${line} edits a file only known at run time`, true);
    acc.raise('work', `${line} edits files in place`, false, 'edit');
  }
  if (!code.length) { if (!files.length && rest.length && rest.every((w) => /^-[vV]$/.test(w.v))) return; programArg(run, name, files[0], heredocs, line); return; }
  if (code.some((w) => w.dyn)) acc.raise('ask', `${line} runs code built at run time`, true);
  else inlineCode(run, code.map((w) => w.v).join('\n'), line, name);
  if (overFiles) acc.raise('ask', `${line} runs inline code over the files it is given`, true, 'run');
  // Perl opens "cmd |" and "> file" among its arguments as a command and a file to write
  if (perl && files.some((w) => /^\s*[|<>+]|\|\s*$/.test(w.v))) acc.raise('ask', `${line} hands Perl a name it runs or writes`, true);
  if (!inPlace) readArgs(run, files, line);
}

function interpreter(run: Run, name: string, given: Word[], heredocs: string[], line: string) {
  const { acc } = run;
  if (name === 'perl' || name === 'ruby') { perlRuby(run, name, given, heredocs, line); return; }
  const python = /^py/.test(name);
  const flags = python ? ['-c'] : /^(node|bun|tsx|ts-node)$/.test(name) ? ['-e', '--eval', '-p', '--print'] : ['-e'];
  // `-p -e code`: -p has no value of its own there
  const rest = given.filter((w, i) => !(flags.includes(w.v) && flags.includes(given[i + 1]?.v)));
  const valued = ['-m', '-c', '-e', '--eval', '-p', '--print', '-r', '--require', '-W', '-X', '--import', '--loader'];
  // what follows the program belongs to it: in `node x.js -p y` nothing is inline code
  const first = args(rest, valued).pos[0];
  const own = first ? rest.slice(0, rest.indexOf(first)) : rest;
  const a = args(rest, valued);
  const before = args(own, valued);
  const code = own.flatMap((w, i): Word[] => {
    const long = /^(--eval|--print)=([\s\S]*)$/.exec(w.v);
    if (long && flags.includes(long[1])) return [{ ...w, v: long[2] }];
    return !w.quoted && flags.includes(w.v) && own[i + 1] ? [own[i + 1]] : [];
  });
  if (before.has('--test') || before.has('--run')) { acc.raise('work', `${line} runs the project's tests or scripts`); return; }
  if (code.length && name !== 'deno') {
    if (code.some((w) => w.dyn)) acc.raise('ask', `${line} runs code built at run time`, true);
    else inlineCode(run, code.map((w) => w.v).join('\n'), line, name);
    if (!python && before.has('-r', '--require', '--import', '--loader')) acc.raise('ask', `${line} loads a program before the inline code`, true);
    return;
  }
  const mod = python ? before.value('-m') : undefined;
  if (mod) {
    const m = mod.v.toLowerCase();
    const after = rest.slice(rest.indexOf(mod) + 1);
    if (m === 'pip') { pip(run, after, line); return; }
    if (/^(json\.tool|pydoc|site|this|platform|sysconfig)$/.test(m)) return;
    if (/^(pytest|unittest|mypy|black|ruff|isort|flake8|pylint|build|compileall|py_compile|coverage|tox|nox|doctest|venv|virtualenv|pyright|pre_commit)$/.test(m)) { acc.raise('work', `${line} builds, tests or checks the project`); return; }
    if (m === 'http.server') { acc.raise('ask', `${line} starts a web server`); return; }
    acc.raise('ask', `${line} runs the Python module ${mod.v}`, true);
    return;
  }
  if (name === 'deno' || name === 'bun') {
    const sub = a.pos[0]?.v.toLowerCase();
    if (name === 'bun' && sub && !/\.(m?[jt]sx?|cjs)$/.test(sub)) { jsPackage(run, name, rest, line); return; }
    if (sub === 'test' || sub === 'check' || sub === 'lint' || sub === 'fmt' || sub === 'bench' || sub === 'compile') { acc.raise('work', `${line} builds, tests or checks the project`); return; }
    if (sub === 'install' && a.has('-g', '--global')) { acc.raise('owner', `${line} installs system-wide`, false, 'install'); return; }
    if (sub === 'eval') { const c = a.pos[1]; if (!c || c.dyn) acc.raise('ask', `${line} runs code built at run time`, true); else inlineCode(run, c.v, line); return; }
    if (sub === 'run' || sub === 'task') { const f = a.pos[1]; if (f) { const p = resolvePath(run, f); const t = p ? textsOf(run, p) : undefined; if (t && p) for (const x of t) programFile(run, p, x, line); else acc.raise('work', `${line} runs a program; AtlasOS cannot see everything a program does`); } return; }
  }
  programArg(run, name, a.pos[0], heredocs, line);
}

function programArg(run: Run, name: string, file: Word | undefined, heredocs: string[], line: string) {
  const { acc } = run;
  // `-` is no file: the code comes from the input
  if (!file || (file.v === '-' && !file.quoted)) {
    if (heredocs.length) { inlineCode(run, heredocs.join('\n'), line, name); return; }
    acc.raise('ask', `${line} starts an interactive interpreter or reads code from input`, true);
    return;
  }
  if (file.dyn) { acc.raise('ask', `${line} runs a program whose path is only known at run time`, true); return; }
  const p = resolvePath(run, file);
  if (p) acc.reads.add(p);
  const texts = p ? textsOf(run, p) : undefined;
  if (!texts || !p) { acc.raise('ask', `${line} runs ${file.v}, which AtlasOS cannot read`, true); return; }
  for (const text of texts) programFile(run, p, text, line);
}

function pip(run: Run, rest: Word[], line: string) {
  const sub = rest.find((w) => !w.v.startsWith('-'))?.v.toLowerCase() ?? '';
  if (/^(list|show|freeze|check|config|debug|help|index|inspect|search|--version)$/.test(sub) || sub === '') return;
  if (sub === 'download' || sub === 'wheel') { run.acc.raise('work', `${line} downloads packages into the project`); return; }
  run.acc.raise('owner', `${line} installs or removes Python packages, possibly system-wide (AtlasOS cannot tell whether a virtual environment is active)`, false, 'install');
}

/** npm, pnpm, yarn, bun */
function jsPackage(run: Run, name: string, rest: Word[], line: string) {
  const { acc } = run;
  const a = args(rest, ['--prefix', '-C', '--dir', '--filter', '-w', '--workspace', '--cwd']);
  let pos = a.pos.map((w) => w.v);
  if (pos[0]?.toLowerCase() === 'global' && name === 'yarn') { acc.raise('owner', `${line} installs system-wide`, false, 'install'); return; }
  const sub = (pos[0] ?? (name === 'yarn' ? 'install' : '')).toLowerCase();
  const global = a.has('-g', '--global', '--location=global');
  if (/^(publish|unpublish|deprecate|dist-tag|owner|access|adduser|login|logout|token|team|org|star|unstar|hook|release|npm)$/.test(sub)) { acc.raise('owner', `${line} publishes or changes a registry account`, false, /^(publish|unpublish|deprecate|dist-tag|release)$/.test(sub) ? 'publish' : undefined); return; }
  if (/^(i|in|ins|inst|insta|instal|install|isntall|add|ci|clean-install|uninstall|un|unlink|remove|rm|r|update|up|upgrade|dedupe|ddp|prune|rebuild|rb|link|ln)$/.test(sub)) {
    if (global || sub === 'link' || sub === 'ln') { acc.raise('owner', `${line} installs or links system-wide`, false, 'install'); return; }
    acc.depsNetwork = true;
    acc.raise('work', `${line} installs the project's dependencies into the project`, false, 'deps');
    return;
  }
  if (/^(ls|list|ll|la|view|v|info|show|outdated|why|explain|root|bin|prefix|help|search|s|find|doctor|fund|audit|query|get|whoami|ping|completion|licenses|-v|--version|version)$/.test(sub) && !(sub === 'version' && pos[1]) && !(sub === 'audit' && pos[1] === 'fix')) {
    if (sub === 'audit' || sub === 'outdated' || sub === 'view' || sub === 'info' || sub === 'search') acc.network = true;
    return;
  }
  if (sub === 'config' || sub === 'c' || sub === 'set') {
    if (/^(get|list|ls)$/.test(pos[1] ?? '')) return;
    acc.raise('owner', `${line} changes the package manager's user configuration`, false, 'fixed');
    return;
  }
  if (sub === 'version' || sub === 'pack' || sub === 'audit' || sub === 'init' || sub === 'create' || sub === 'cache' || sub === 'shrinkwrap' || sub === 'pkg' || sub === 'set-script') {
    // npm version commits and sets a tag
    acc.raise('work', `${line} changes files in the project`, false, sub === 'version' ? 'tag' : undefined);
    return;
  }
  if (sub === 'exec' || sub === 'x' || sub === 'dlx') { npx(run, rest.slice(rest.findIndex((w) => w.v.toLowerCase() === sub) + 1), line); return; }
  // run a package.json script: npm test, npm run build, yarn build
  let script = sub;
  if (sub === 'run' || sub === 'run-script' || sub === 'rum' || sub === 'urn') { script = (pos[1] ?? '').toLowerCase(); pos = pos.slice(1); }
  else if (sub === 't' || sub === 'tst') script = 'test';
  if (!script) { acc.raise('ask', `${line}: AtlasOS cannot tell which script runs`, true); return; }
  const ws = a.value('-w', '--workspace', '--prefix', '-C', '--dir', '--cwd', '--filter');
  let dir = run.cwd;
  if (ws) dir = ws.dyn || dir === null ? null : resolveFrom(dir, ws.v);
  packageScript(run, script, line, name, dir);
}

function packageScript(run: Run, script: string, line: string, manager: string, dir: string | null) {
  const { acc } = run;
  if (/^(publish|release|deploy|ship|push|upload)/.test(script)) { acc.raise('owner', `${line} runs the "${script}" script, which by its name publishes`, false, 'publish'); }
  const pkgPath = dir ? join(dir, 'package.json') : '';
  const raw = dir ? textOf(run, pkgPath) : undefined;
  let scripts: Record<string, string> | undefined;
  try { scripts = raw ? (JSON.parse(raw) as { scripts?: Record<string, string> }).scripts : undefined; } catch { scripts = undefined; }
  if (!scripts) {
    acc.raise('ask', `${line}: AtlasOS cannot read package.json to see what "${script}" does`, true);
    return;
  }
  const names = Object.keys(scripts);
  const real = names.find((n) => n.toLowerCase() === script);
  if (!real) {
    if (['test', 'start', 'stop', 'restart'].includes(script)) { acc.raise('work', `${line} runs the default ${script} command`); return; }
    if (manager === 'yarn' || manager === 'pnpm' || manager === 'bun') { npx(run, [{ k: 'w', v: script, dyn: false, quoted: false, subs: [] }], line); return; }
    acc.raise('work', `${line}: package.json has no "${script}" script (the command will fail)`);
    return;
  }
  for (const n of [`pre${real}`, real, `post${real}`]) {
    const body = scripts[n];
    if (typeof body !== 'string') continue;
    const sub = child(run, body, run.flavor === 'powershell' ? 'auto' : 'posix', dir, true);
    for (const r of sub.reasons) r.text = `script "${n}" (${body.length > 60 ? body.slice(0, 59) + '…' : body}): ${r.text}`;
    acc.merge(sub);
  }
  acc.raise('work', `${line} runs the package script "${real}"`);
}

function npx(run: Run, rest: Word[], line: string) {
  const { acc } = run;
  const a = args(rest, ['-p', '--package', '-c', '--call']);
  const call = a.value('-c', '--call');
  if (call) { acc.merge(child(run, call.v, 'auto', run.cwd)); return; }
  const tool = a.pos[0];
  if (!tool) { acc.raise('ask', `${line}: AtlasOS cannot tell which package runs`, true); return; }
  if (tool.dyn) { acc.raise('ask', `${line} runs a package whose name is only known at run time`, true); return; }
  const n = progName(tool.v).replace(/@[^/]*$/, '');
  const restArgs = a.pos.slice(1);
  if (n === 'rimraf' || n === 'del-cli' || n === 'trash-cli') { remove(run, args(restArgs), line, 'rm'); return; }
  if (/^(gh-pages|vercel|netlify|wrangler|surge|firebase|np|release-it|semantic-release|lerna|changeset|@changesets\/cli|clasp|vsce|@vscode\/vsce|ovsx)$/.test(n)) {
    if (n === 'lerna' && restArgs[0]?.v !== 'publish' && restArgs[0]?.v !== 'version') { acc.raise('work', `${line} runs package scripts across the workspace`); return; }
    if (n === 'changeset' && restArgs[0]?.v !== 'publish') { acc.raise('work', `${line} records a change set`); return; }
    if ((n === 'wrangler' || n === 'netlify' || n === 'vercel' || n === 'firebase') && restArgs[0] && /^(dev|build|whoami|login)$/.test(restArgs[0].v)) { acc.raise('work', `${line} runs a local tool`); return; }
    acc.raise('owner', `${line} publishes or deploys`, false, 'publish');
    return;
  }
  if (BUILD.has(n) || /^(typescript|ts-node|tsx|eslint|prettier|vitest|jest|@biomejs\/biome|@playwright\/test|vue-tsc|svelte-check|concurrently|cross-env|npm-run-all|run-s|run-p|husky|lint-staged|tailwindcss|postcss|sass|less|tsup|unbuild|vite-node|c8|nyc)$/.test(n)) {
    if (/^(cross-env|concurrently|npm-run-all|run-s|run-p)$/.test(n)) {
      // these run other commands; follow them
      if (n === 'cross-env') { for (const w of restArgs) if (/^[A-Za-z_]\w*=/.test(w.v)) programVar(run, w, [tool, ...restArgs]); command(run, restArgs.filter((w) => !/^[A-Za-z_]\w*=/.test(w.v)), [], false); return; }
      for (const w of restArgs) if (!w.v.startsWith('-')) acc.merge(child(run, n.startsWith('run-') || n === 'npm-run-all' ? `npm run ${w.v}` : w.v, 'posix', run.cwd, true));
      acc.raise('work', `${line} runs several commands`);
      return;
    }
    if (n === 'tsx' || n === 'ts-node' || n === 'vite-node') { interpreter(run, 'node', restArgs, [], line); return; }
    acc.raise('work', `${line} builds, tests or checks the project`);
    return;
  }
  acc.raise('ask', `${line} downloads and runs the package "${tool.v}", which AtlasOS does not know`, true);
}

function shell(run: Run, name: string, rest: Word[], heredocs: string[], line: string) {
  const { acc } = run;
  const ps = /^(pwsh|powershell)/.test(name);
  const cmd = /^cmd/.test(name);
  if (name === 'wsl' || name === 'wsl.exe') {
    const i = rest.findIndex((w) => w.v === '-e' || w.v === '--exec' || w.v === '--');
    const inner = rest.slice(i >= 0 ? i + 1 : 0).filter((w, k) => i >= 0 || !w.v.startsWith('-') || k > 0);
    if (!inner.length) { acc.raise('ask', `${line} opens a Linux shell`, true); return; }
    acc.merge(child(run, inner.map((w) => (/\s/.test(w.v) ? `'${w.v}'` : w.v)).join(' '), 'posix', run.cwd));
    return;
  }
  if (cmd) {
    const i = rest.findIndex((w) => /^\/[ck]$/i.test(w.v));
    if (i < 0) { acc.raise('ask', `${line} opens a command prompt`, true); return; }
    acc.merge(child(run, rest.slice(i + 1).map((w) => w.v).join(' '), 'auto', run.cwd));
    return;
  }
  if (ps) {
    for (let i = 0; i < rest.length; i++) {
      const f = rest[i].v.toLowerCase();
      if (/^-(e|ec|enc|encodedcommand|encodedc\w*)$/.test(f)) {
        const enc = rest[i + 1];
        if (!enc || enc.dyn) { acc.raise('ask', `${line} runs an encoded command`, true); return; }
        let text = '';
        try { text = Buffer.from(enc.v, 'base64').toString('utf16le'); } catch { text = ''; }
        if (!text.trim()) { acc.raise('ask', `${line} runs an encoded command AtlasOS cannot decode`, true); return; }
        const sub = child(run, text, 'powershell', run.cwd);
        for (const r of sub.reasons) r.text = `encoded command: ${r.text}`;
        acc.merge(sub);
        return;
      }
      if (/^-(c|command)$/.test(f)) {
        const body = rest.slice(i + 1);
        if (!body.length) { acc.raise('ask', `${line} reads commands from input`, true); return; }
        if (body.length === 1 && body[0].dyn) { acc.raise('ask', `${line} runs a command built at run time`, true); return; }
        acc.merge(child(run, body.map((w) => (body.length > 1 && /\s/.test(w.v) ? `'${w.v}'` : w.v)).join(' '), 'powershell', run.cwd));
        return;
      }
      if (/^-(f|file)$/.test(f)) { const file = rest[i + 1]; if (!file) break; script(run, file, rest.slice(i + 2)); return; }
      if (/^-(executionpolicy|ex|ep|workingdirectory|wd|configurationname|outputformat|of|inputformat|if|windowstyle|w|version|v|psconsolefile|settingsfile)$/.test(f)) { i++; continue; }
      if (f.startsWith('-')) continue;
      script(run, rest[i], rest.slice(i + 1));
      return;
    }
    if (heredocs.length) { acc.merge(child(run, heredocs.join('\n'), 'powershell', run.cwd)); return; }
    acc.raise('ask', `${line} opens an interactive PowerShell`, true);
    return;
  }
  // bash, sh, zsh …
  for (let i = 0; i < rest.length; i++) {
    const f = rest[i].v;
    if (/^-[a-z]*c[a-z]*$/i.test(f) && !f.startsWith('--')) {
      const body = rest[i + 1];
      if (!body) { acc.raise('ask', `${line} has no command after -c`, true); return; }
      if (body.dyn && !body.v.replace(/\u0000/g, '').trim()) { acc.raise('ask', `${line} runs a command built at run time`, true); return; }
      acc.merge(child(run, body.v, name === 'fish' ? 'posix' : 'posix', run.cwd));
      return;
    }
    if (f === '-s' || f === '-') break;
    if (f.startsWith('-') || f.startsWith('+')) { if (f === '-o' || f === '+o' || f === '-O') i++; continue; }
    script(run, rest[i], rest.slice(i + 1));
    return;
  }
  if (heredocs.length) { acc.merge(child(run, heredocs.join('\n'), 'posix', run.cwd, false)); return; }
  acc.raise('ask', `${line} starts a shell that reads commands from input`, true);
}

// ───────────────────────── git ─────────────────────────

const GIT_READ = lowerSet(`
  status log diff show blame annotate rev-parse rev-list ls-files ls-tree cat-file describe shortlog show-ref for-each-ref
  merge-base name-rev grep check-ignore check-attr count-objects fsck var help version whatchanged range-diff diff-tree diff-index
  diff-files show-branch cherry verify-commit verify-tag ls-remote archive bugreport difftool
`);
const GIT_WORK = lowerSet('add commit init fetch pull merge cherry-pick revert apply am format-patch bisect notes mergetool rerere citool gui sparse-checkout maintenance');

function git(c: Call) {
  const { run } = c;
  const { acc } = run;
  // global options before the subcommand
  let i = 0;
  let cwd = run.cwd;
  const r = c.rest;
  while (i < r.length && r[i].v.startsWith('-')) {
    const f = r[i].v;
    if (f === '-C') { const p = r[i + 1]; cwd = p && !p.dyn && cwd !== null ? resolveFrom(cwd, p.v) : null; i += 2; continue; }
    if (f === '-c' || f.startsWith('--config-env')) { acc.raise('owner', `${c.line} overrides git configuration for the call`, false, 'fixed'); return; }
    if (/^--(git-dir|work-tree|namespace|exec-path|super-prefix)/.test(f)) { acc.raise('ask', `${c.line} points git at another repository`, true, 'fixed'); if (!f.includes('=')) i++; i++; continue; }
    i++;
  }
  const subWord = r[i];
  if (!subWord) return;
  if (subWord.dyn) { acc.raise('ask', `${c.line} runs a git command only known at run time`, true); return; }
  const sub = subWord.v.toLowerCase();
  const rest = r.slice(i + 1);
  const a = args(rest, ['-m', '--message', '-F', '--file', '-b', '-B', '-c', '-C', '--author', '--date', '-u', '--set-upstream-to', '--format', '--pretty', '-n']);
  const pos = a.pos.map((w) => w.v);
  const say = (level: Level, why: string, action?: string) => acc.raise(level, `${c.line} ${why}`, false, action);
  if (cwd !== null && cwd !== run.cwd) acc.reads.add(cwd);
  const at = { ...run, cwd };
  const dashes = rest.findIndex((w) => w.v === '--');
  const options = dashes < 0 ? rest : rest.slice(0, dashes);
  // git takes long options shortened: --outp=x
  const saved = sub === 'archive' ? undefined : options.find((w) => /^--outpu?t?(=|$)/.test(w.v));
  if (saved) {
    const to = saved.v.includes('=') ? { ...saved, v: saved.v.slice(saved.v.indexOf('=') + 1) } : rest[rest.indexOf(saved) + 1];
    if (!to || !addPaths(at, [to], 'writes')) acc.raise('ask', `${c.line} writes to a path only known at run time`, true);
    say('work', 'writes its output to a file', 'edit');
  }
  if (sub === 'format-patch') for (const to of unixArgs(options, 'o', 'output-directory').get('o', 'output-directory')) if (!addPaths(at, [to], 'writes')) acc.raise('ask', `${c.line} writes to a path only known at run time`, true);
  if (/^(ls-remote|archive|fetch|pull|clone)$/.test(sub) && options.some((w) => /^--(uplo?a?d?|exec)/.test(w.v) || (sub === 'clone' && /^-u/.test(w.v)))) acc.raise('ask', `${c.line} names the program that serves the other side`, true);
  const inRepo = (level: Level, why: string, action = 'commit') => { say(level, why, action); if (cwd !== null) acc.writes.add(cwd); else acc.raise('ask', `${c.line} works in a folder AtlasOS cannot work out`, true, 'fixed'); };

  switch (sub) {
    case 'push': {
      inRepo('owner', 'pushes to a remote; pushing stays with the owner', 'push');
      for (const w of rest) {
        if (/^(--force.*|-[a-z]*f[a-z]*|--delete|-d|--mirror|--prune)$/.test(w.v) || /^[+:]/.test(w.v)) inRepo('owner', 'overwrites or deletes something on the remote', 'discard');
        else if (w.dyn) say('ask', 'pushes something only known at run time', 'fixed');
        else if (w.v.startsWith('-') && !/^(-u|--set-upstream|--tags|--follow-tags|-n|--dry-run|-v|--verbose|-q|--quiet|--progress|--no-progress|--atomic|--porcelain|--all|--branches|--no-force-with-lease)$/.test(w.v)) say('ask', `pushes with ${w.v}`, 'fixed');
      }
      // a remote by its name; an address or a folder is somewhere the owner did not set up
      if (pos[0] && !/^[\w][\w.-]*$/.test(pos[0].replace(/^[+:]/, ''))) say('ask', 'pushes to an address instead of a remote of the project', 'fixed');
      return;
    }
    case 'send-email': case 'request-pull': return say('owner', 'sends changes out', 'send');
    case 'filter-branch': case 'filter-repo': case 'replace': case 'update-ref': case 'prune': case 'gc':
      if (sub === 'gc' && !a.has('--prune') && !a.has('--aggressive')) return inRepo('work', 'tidies the repository');
      return inRepo('owner', 'rewrites or prunes git history', 'discard');
    case 'rebase':
      if (a.has('-x', '--exec')) say('ask', 'runs commands while rebasing');
      return inRepo('owner', 'rewrites git history (rebase)', 'discard');
    case 'clean':
      if (a.has('-n', '--dry-run') && !a.has('-f', '--force')) return;
      return inRepo('owner', 'deletes untracked files', 'discard');
    case 'rm': return a.has('--cached') ? inRepo('work', 'unstages files') : inRepo('owner', 'deletes files', 'delete');
    case 'mv': return inRepo('owner', 'moves files', 'move');
    case 'remote': {
      const s = (pos[0] ?? '').toLowerCase();
      if (!s || s === 'show' || s === 'get-url' || s === '-v' || a.has('-v', '--verbose') && !s) return;
      if (s === 'update') return inRepo('work', 'fetches from remotes');
      return say('owner', 'changes git remotes', 'fixed');
    }
    case 'config': {
      const changes = a.has('--unset', '--unset-all', '--add', '--replace-all', '--rename-section', '--remove-section', '-e', '--edit') || /^(set|unset|rename-section|remove-section|edit)$/.test(pos[0] ?? '');
      const reads = a.has('--get', '--get-all', '--get-regexp', '--list', '-l', '--get-urlmatch', '--get-color', '--get-colorbool') || /^(get|list)$/.test(pos[0] ?? '') || pos.length <= 1;
      if (!changes && reads) return;
      return say('owner', 'changes git configuration', 'fixed');
    }
    case 'commit':
      if (a.has('--amend')) return inRepo('owner', 'rewrites the last commit (--amend)', 'discard');
      return inRepo('work', 'commits to the current branch');
    case 'reset': {
      if (a.has('--hard', '--merge', '--keep')) return inRepo('owner', 'discards work or moves the branch (reset --hard)', 'discard');
      const dash = rest.findIndex((w) => w.v === '--');
      const before = (dash < 0 ? rest : rest.slice(0, dash)).filter((w) => !w.v.startsWith('-'));
      // a revision moves the branch; only paths (or HEAD itself) just unstage
      const moves = a.has('--soft') || before.some((w) => w.v !== 'HEAD' && (/[~^@]/.test(w.v) || /^[0-9a-f]{7,40}$/i.test(w.v) || !/[\\/.]/.test(w.v)));
      if (moves) return inRepo('owner', 'moves the branch to another commit', 'discard');
      return inRepo('work', 'unstages changes');
    }
    case 'restore':
      if (a.has('--staged', '-S') && !a.has('--worktree', '-W')) return inRepo('work', 'unstages changes');
      return inRepo('owner', 'discards uncommitted changes', 'discard');
    case 'checkout': {
      if (rest.some((w) => w.v === '--') || pos.includes('.') || a.has('-f', '--force', '--ours', '--theirs', '-p', '--patch')) return inRepo('owner', 'discards uncommitted changes', 'discard');
      if (a.has('-B')) return inRepo('owner', 'resets an existing branch (-B)', 'discard');
      if (a.has('-b', '--orphan')) return inRepo('work', 'creates a branch');
      if (pos.length > 1) return inRepo('owner', 'overwrites files from another revision', 'discard');
      return inRepo('ask', 'switches the checked-out branch or discards changes to a file', 'discard');
    }
    case 'switch':
      if (a.has('-C', '--force-create', '--discard-changes', '-f', '--force')) return inRepo('owner', 'resets a branch or discards changes', 'discard');
      if (a.has('-c', '--create', '--orphan')) return inRepo('work', 'creates a branch');
      return inRepo('ask', 'switches the checked-out branch');
    case 'branch': {
      if (a.has('-d', '-D', '--delete', '-m', '-M', '--move', '-c', '-C', '--copy', '-f', '--force', '--edit-description', '-u', '--set-upstream-to', '--unset-upstream')) {
        if (a.has('-u', '--set-upstream-to', '--unset-upstream')) return inRepo('owner', 'changes the upstream of a branch', 'push');
        return inRepo('owner', 'deletes, renames or overwrites a branch', 'discard');
      }
      if (pos.length && !a.has('-l', '--list', '-a', '-r', '--all', '--remotes', '--contains', '--merged', '--no-merged', '--points-at', '--show-current')) return inRepo('work', 'creates a branch');
      return;
    }
    case 'tag': {
      if (a.has('-d', '--delete', '-f', '--force')) return inRepo('owner', 'deletes or moves a tag', 'discard');
      if (pos.length && !a.has('-l', '--list', '--contains', '--points-at', '--merged', '-n', '--verify', '-v')) return inRepo('work', 'creates a tag', 'tag');
      return;
    }
    case 'stash': {
      const s = (pos[0] ?? 'push').toLowerCase();
      if (s === 'list' || s === 'show') return;
      if (s === 'drop' || s === 'clear') return inRepo('owner', 'deletes stashed work', 'discard');
      return inRepo('work', 'stashes or restores uncommitted changes');
    }
    case 'reflog': {
      const s = (pos[0] ?? 'show').toLowerCase();
      if (s === 'expire' || s === 'delete') return inRepo('owner', 'deletes history entries', 'discard');
      return;
    }
    case 'worktree': {
      const s = (pos[0] ?? '').toLowerCase();
      if (s === 'list' || !s) return;
      if (s === 'add') { const p = a.pos[1]; if (p && !addPaths(run, [p], 'writes')) acc.raise('ask', `${c.line} creates a worktree in a folder only known at run time`, true); return say('work', 'creates a worktree'); }
      if (s === 'lock' || s === 'unlock') return inRepo('work', 'locks a worktree');
      return say('owner', 'removes, moves or prunes worktrees');
    }
    case 'submodule': {
      const s = (pos[0] ?? 'status').toLowerCase();
      if (s === 'status' || s === 'summary') return;
      if (s === 'foreach') { const body = a.pos.slice(1).map((w) => w.v).join(' '); acc.merge(child(run, body, 'posix', cwd, false)); return; }
      if (s === 'deinit' || s === 'set-url' || s === 'sync') return say('owner', 'changes submodule remotes or removes a submodule', 'fixed');
      return inRepo('work', 'updates submodules');
    }
    case 'clone': {
      acc.network = true;
      const target = a.pos[1];
      if (target) { if (!addPaths(run, [target], 'writes')) acc.raise('ask', `${c.line} clones into a folder only known at run time`, true); }
      else if (cwd !== null) acc.writes.add(cwd);
      return say('work', 'clones a repository');
    }
    case 'fetch': case 'pull': acc.network = true; return inRepo('work', sub === 'pull' ? 'fetches and merges into the current branch' : 'fetches from a remote');
    case 'update-index': return inRepo('work', 'changes the index');
    case 'hook': return say('ask', 'runs a git hook');
  }
  if (GIT_READ.has(sub)) {
    if (sub === 'difftool' && !a.has('--tool-help')) {
      const u = unixArgs(options, 'xt', 'extcmd tool');
      for (const w of [...u.get('x', 'extcmd'), ...u.opts.flatMap((o) => (/^extc/.test(o.name) && o.name !== 'extcmd' && o.value ? [o.value] : []))]) if (!w.dyn) acc.merge(child(at, w.v, 'posix', cwd));
      acc.raise('ask', `${c.line} starts a program for every changed file`, true);
    }
    if (sub === 'grep') {
      if (options.some((w) => /^-[abcdghHiIlLnopqrvwWzEGPF]*O/.test(w.v) || /^--open/.test(w.v))) acc.raise('ask', `${c.line} starts a program with the files it finds`, true);
      const u = unixArgs(rest, 'ABCmef', GREP_LONG);
      readArgs(at, u.get('f', 'file'), c.line);
      if (options.some((w) => /^--no-ind/.test(w.v))) readArgs(at, u.pos.slice(u.has('e', 'f', 'regexp', 'file') ? 0 : 1), c.line);
    }
    if (sub === 'diff' || sub === 'difftool') {
      const files = rest.filter((w) => w.v !== '--' && !/^-./.test(w.v));
      // two files anywhere on the disk; git does the same without the option when one of them lies outside the repository
      if (options.some((w) => /^--no-ind/.test(w.v))) readArgs(at, files, c.line);
      else addPaths(at, files.filter((w) => !w.dyn && /^([A-Za-z]:|[\\/~]|\.\.([\\/]|$))/.test(w.v)), 'reads');
    }
    if (sub === 'blame' || sub === 'annotate') readArgs(at, unixArgs(options, 'LSCM', 'contents ignore-revs-file').get('contents'), c.line);
    if (sub === 'archive' && a.has('-o', '--output')) { const o = a.value('-o', '--output'); if (o) addPaths(run, [o], 'writes'); return say('work', 'writes an archive'); }
    if (sub === 'ls-remote') acc.network = true;
    return;
  }
  if (GIT_WORK.has(sub)) return inRepo('work', sub === 'merge' ? 'merges into the current branch' : 'changes the repository');
  acc.raise('ask', `${c.line}: AtlasOS does not know the git command "${sub}" (it may be an alias)`, true);
}

function gh(c: Call) {
  const { acc } = c.run;
  acc.network = true;
  const pos = c.a.pos.map((w) => w.v.toLowerCase());
  const [group, verb] = pos;
  if (group === 'api') {
    const method = c.a.value('-x', '--method')?.v.toUpperCase();
    if ((method && method !== 'GET') || c.a.has('-f', '-F', '--field', '--raw-field', '--input')) return acc.raise('owner', `${c.line} changes something on GitHub`);
    return;
  }
  if (group === 'auth' && verb === 'status') return;
  if (group === 'repo' && verb === 'clone') { acc.raise('work', `${c.line} clones a repository`); return; }
  if (/^(list|view|status|diff|checks|watch|ls|search|browse)$/.test(verb ?? '') || group === 'search' || group === 'status' || group === 'browse' || !group) return;
  if (group === 'pr' && verb === 'checkout') { acc.raise('ask', `${c.line} switches the checked-out branch`); return; }
  if ((group === 'release' || group === 'run') && verb === 'download') { acc.raise('work', `${c.line} downloads files`); return; }
  acc.raise('owner', `${c.line} changes something on GitHub (${[group, verb].filter(Boolean).join(' ')})`, false, /^(pr|issue|release|run|workflow|label)$/.test(group) ? 'github' : undefined);
}

function docker(c: Call) {
  const { acc } = c.run;
  const pos = c.a.pos.map((w) => w.v.toLowerCase());
  let [sub, verb] = pos;
  if (sub === 'compose' || c.name === 'docker-compose') { if (c.name === 'docker-compose') { verb = sub; } sub = 'compose'; }
  if (sub === 'compose') {
    if (/^(ps|logs|config|images|ls|top|version)$/.test(verb ?? '')) return;
    if (verb === 'build') return acc.raise('work', `${c.line} builds images`);
    if (verb === 'push') return acc.raise('owner', `${c.line} publishes images`, false, 'publish');
    if (verb === 'down' || verb === 'rm') return acc.raise('owner', `${c.line} removes containers`, false, 'containers');
    return acc.raise('ask', `${c.line} starts or changes containers, which can reach outside the project`, false, 'containers');
  }
  if (/^(ps|images|logs|inspect|version|info|top|stats|history|search|diff|port|events)$/.test(sub ?? '')) return;
  if (sub === 'build' || sub === 'buildx' && verb === 'build') return acc.raise('work', `${c.line} builds an image`);
  if (sub === 'push' || sub === 'login') return acc.raise('owner', `${c.line} publishes images or signs in`, false, sub === 'push' ? 'publish' : undefined);
  if (/^(rm|rmi|prune|system|volume|network|image|container|kill|stop)$/.test(sub ?? '')) return acc.raise('owner', `${c.line} removes or stops containers, images or volumes`, false, 'containers');
  acc.raise('ask', `${c.line} runs or changes containers, which can reach outside the project`, false, 'containers');
}

function cargo(c: Call) {
  const { acc } = c.run;
  const sub = c.a.pos[0]?.v.toLowerCase() ?? '';
  if (/^(install|uninstall)$/.test(sub)) return acc.raise('owner', `${c.line} installs into the user's tool folder`, false, 'install');
  if (/^(publish|yank|login|logout|owner)$/.test(sub)) return acc.raise('owner', `${c.line} publishes`, false, sub === 'publish' ? 'publish' : undefined);
  if (/^(metadata|tree|search|version|locate-project|pkgid|verify-project|read-manifest)$/.test(sub)) return;
  if (/^(build|b|check|c|test|t|run|r|bench|clippy|fmt|doc|d|clean|update|add|remove|rm|fetch|new|init|fix|vendor|generate-lockfile|package)$/.test(sub)) return acc.raise('work', `${c.line} builds, tests or changes the project`);
  acc.raise('ask', `${c.line}: AtlasOS does not know the cargo command "${sub}"`, true);
}

function goTool(c: Call) {
  const { acc } = c.run;
  const sub = c.a.pos[0]?.v.toLowerCase() ?? '';
  if (sub === 'install') return acc.raise('owner', `${c.line} installs into the user's tool folder`, false, 'install');
  if (sub === 'env' && c.a.has('-w', '-u')) return acc.raise('owner', `${c.line} changes the user's Go configuration`, false, 'fixed');
  if (/^(list|version|env|doc|help)$/.test(sub)) return;
  if (/^(build|test|vet|fmt|run|generate|mod|get|work|clean|fix|tool)$/.test(sub)) return acc.raise('work', `${c.line} builds, tests or changes the project`);
  acc.raise('ask', `${c.line}: AtlasOS does not know the go command "${sub}"`, true);
}

function dotnet(c: Call) {
  const { acc } = c.run;
  const pos = c.a.pos.map((w) => w.v.toLowerCase());
  if (pos[0] === 'tool' && pos[1] === 'install' && c.a.has('-g', '--global')) return acc.raise('owner', `${c.line} installs a tool system-wide`, false, 'install');
  if (pos[0] === 'nuget' && pos[1] === 'push') return acc.raise('owner', `${c.line} publishes a package`, false, 'publish');
  if (/^(--info|--list-sdks|--list-runtimes|list|help|--version)$/.test(pos[0] ?? c.rest[0]?.v ?? '')) return;
  acc.raise('work', `${c.line} builds, tests or changes the project`);
}

function make(c: Call) {
  const { run } = c;
  const targets = c.a.pos.filter((w) => !w.v.includes('=')).map((w) => w.v.toLowerCase());
  if (targets.some((t) => /^(install|uninstall|deploy|publish|release|push|upload)$/.test(t))) return run.acc.raise('owner', `${c.line} runs a target that by its name installs or publishes`);
  const file = c.a.value('-f', '--file', '--makefile')?.v;
  const dir = run.cwd;
  const path = dir ? (file ? resolveFrom(dir, file) : ['GNUmakefile', 'makefile', 'Makefile'].map((n) => join(dir, n)).find((p) => run.wrote.files.has(fold(p)) || run.o.readFile?.(p) !== undefined)) : undefined;
  const text = path ? textOf(run, path) : undefined;
  if (text === undefined) return run.acc.raise('work', `${c.line} builds the project (no Makefile to read)`);
  textScan(run, text, 'the Makefile', c.line);
}

function find(c: Call) {
  const { run } = c;
  const w = c.rest;
  const roots: Word[] = [];
  let i = 0;
  while (i < w.length && !/^[-(!]/.test(w[i].v)) roots.push(w[i++]);
  readArgs(run, roots.length ? roots : [{ k: 'w', v: '.', dyn: false, quoted: false, subs: [] }], c.line);
  for (; i < w.length; i++) {
    const v = w[i].v;
    if (v === '-delete') { run.acc.raise('owner', `${c.line} deletes what it finds`); continue; }
    if (/^-(fprint|fprint0|fprintf|fls)$/.test(v)) { addPaths(run, [w[i + 1]].filter(Boolean), 'writes'); run.acc.raise('work', `${c.line} writes a file`, false, 'edit'); continue; }
    if (/^-(exec|execdir|ok|okdir)$/.test(v)) {
      const end = w.findIndex((x, k) => k > i && (x.v === ';' || x.v === '+'));
      const inner = w.slice(i + 1, end < 0 ? w.length : end).map((x) => (x.v === '{}' ? { ...x, v: DYN, dyn: true } : x));
      const sub = new Acc();
      command({ ...run, acc: sub }, inner, [], false);
      run.acc.merge(sub);
      i = end < 0 ? w.length : end;
    }
  }
}

/** Programs that only read whatever names they are given. Not here: what an argument can make write or run (rg --pre, sort -o, git, find). */
const XARGS_READ = lowerSet(`cat head tail wc ls dir grep egrep fgrep stat file basename dirname realpath readlink md5sum sha1sum sha256sum sha512sum shasum
  du df diff cmp comm nl od hexdump strings cut echo printf jq test type gc get-content`);

function xargs(c: Call) {
  const { run } = c;
  const u = unixArgs(c.rest, 'aEILnPsdJRS', 'arg-file delimiter max-args max-procs max-chars', true);
  // -e, -i and -l take a value only when it is attached
  readArgs(run, u.get('a', 'arg-file'), c.line);
  if (!u.pos.length) return;
  const marks = [...u.get('I', 'J', 'replace'), ...(u.has('i', 'replace') ? [{ v: '{}' }] : [])].map((w) => w.v).filter(Boolean);
  const inner = (name: Word) => [...u.pos.map((w) => (marks.some((m) => w.v.includes(m)) ? { ...w, v: marks.reduce((v, m) => v.split(m).join(name.v), w.v), dyn: name.dyn || w.dyn } : w)), ...(marks.length ? [] : [name])];
  const as = (words: Word[]) => { const sub = new Acc(); command({ ...run, acc: sub }, words, [], false); return sub; };
  const program = u.pos[0];
  const name = progName(program.v);
  // the names cannot be known. A command that only reads counts as reading below the folder it runs in; everything else is judged with an unknown path.
  if (!program.dyn && !marks.some((m) => program.v.includes(m)) && XARGS_READ.has(name)) {
    const sub = as(inner({ k: 'w', v: '.', dyn: false, quoted: false, subs: [] }));
    if (sub.level === 'read' && !sub.writes.size) {
      run.acc.merge(sub);
      // names the line itself says: echo /etc/passwd | xargs cat
      const told = [...c.heredocs, ...(run.said ?? []).map((w) => w.v)].flatMap((t) => t.split(/\s+|\\[n0t]/)).filter(Boolean).map((v): Word => ({ k: 'w', v, dyn: v.includes(DYN), quoted: true, subs: [] }));
      readArgs(run, told, c.line);
      return;
    }
  }
  if (marks.length) run.acc.raise('ask', `${c.line} puts names it reads from its input into a command that does more than read`, true);
  if (SHELLS.has(name) || INTERP.has(name)) run.acc.raise('ask', `${c.line} hands names it reads from its input to ${name}`, true);
  run.acc.merge(as(inner({ k: 'w', v: DYN, dyn: true, quoted: false, subs: [] })));
}

/** the texts of program files given with -f; undefined when one cannot be read */
function programTexts(run: Run, files: Word[]): string[] | undefined {
  const out: string[] = [];
  for (const f of files) {
    const p = f.dyn ? null : resolvePath(run, f);
    const t = p ? textsOf(run, p) : undefined;
    if (!t) return undefined;
    out.push(...t);
  }
  return out;
}

function sed(c: Call) {
  const { run } = c;
  const u = unixArgs(c.rest, 'efl', 'expression file line-length');
  const files = u.get('f', 'file');
  const given = u.get('e', 'expression');
  const operands = given.length || files.length ? u.pos : u.pos.slice(1);
  const inPlace = c.rest.some((w) => /^-[nrszuE]*i/.test(w.v) || /^--in-/.test(w.v));
  if (inPlace) {
    if (!addPaths(run, operands, 'writes')) run.acc.raise('ask', `${c.line} edits a file only known at run time`, true);
    run.acc.raise('work', `${c.line} edits files in place`, false, 'edit');
  }
  const texts = programTexts(run, files);
  const program = [...(given.length || files.length ? given : u.pos.slice(0, 1)).map((w) => w.v), ...(texts ?? [])].join('\n');
  if (!texts || /(^|;|\s)[0-9,$]*\s*[we]\s|\/[gpI0-9]*[we]\b/.test(program) || /(^|[;{}\n]|\/I?|\$|\d)\s*!?\s*[rRwWe](\s|$)|(^|[;{}\n]|\$|\d)[rRwW][\/.~]/.test(program) || /(^|[;{}\s\d$,\/!])s([^\w\s\\])(?:\\.|(?!\2)[^\\])*\2(?:\\.|(?!\2)[^\\])*\2[gpiIm\d]*[we]/.test(program)) {
    run.acc.raise('ask', `${c.line} has a sed program that opens other files or runs commands`, true);
  }
  readArgs(run, inPlace ? files : [...files, ...operands], c.line);
}

/** Does an awk program only compute and print? False as soon as something writes, runs, reads another file, or cannot be followed. */
function awkOnlyPrints(src: string): boolean {
  let prints = -1; // bracket depth of the print statement being read
  let depth = 0;
  let value = false; // the last thing read was a value: then / divides, otherwise it begins a pattern
  for (let i = 0; i < src.length;) {
    const rest = src.slice(i);
    const c = src[i];
    let m: RegExpExecArray | null;
    if (c === '\n') { if (value || !/(,|&&|\|\||\\)\s*$/.test(src.slice(0, i))) prints = -1; i++; value = false; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '#') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
    if (c === '\\' && /^\\\r?\n/.test(rest)) { i += rest.indexOf('\n') + 1; continue; }
    if (c === '"') { m = /^"(?:\\[\s\S]|[^"\\\n])*"/.exec(rest); if (!m) return false; i += m[0].length; value = true; continue; }
    if (c === '/' && !value) { m = /^\/(?:\\.|[^/\\\n])*\//.exec(rest); if (!m || /\[[^\]]*\/$/.test(m[0])) return false; i += m[0].length; value = true; continue; }
    // behind a bracket either could be meant
    if (c === '/' && src.slice(0, i).trimEnd().endsWith(')') && /^\/[^\n]*\//.test(rest)) return false;
    m = /^[A-Za-z_]\w*/.exec(rest);
    if (m) {
      if (/^(getline|system|ARGV|ARGC|PROCINFO|SYMTAB|FUNCTAB)$/.test(m[0])) return false;
      if (/^printf?$/.test(m[0])) prints = depth;
      value = !/^(printf?|return|if|else|while|do|in|case|delete|exit|BEGIN|END)$/.test(m[0]);
      i += m[0].length;
      continue;
    }
    m = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(rest);
    if (m) { i += m[0].length; value = true; continue; }
    if (rest.startsWith('||')) { i += 2; value = false; continue; }
    if (c === '|' || c === '@') return false;
    if (c === '>') { if (rest[1] === '=' ) { i += 2; value = false; continue; } if (prints >= 0 && depth <= prints) return false; i++; value = false; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    if (c === ')' || c === ']' || c === '}') depth--;
    if (c === ';' || c === '}') prints = -1;
    value = c === ')' || c === ']';
    i++;
  }
  return true;
}

function awk(c: Call) {
  const u = unixArgs(c.rest, 'FvfieEl', 'field-separator assign file include source exec load', true);
  const program = u.pos[0];
  // everything but separators, variables and plain switches can load, run or write something (-f, -i inplace, -o, -d, -l)
  const odd = u.opts.some((o) => !/^([FvbcMnrsSt]|field-separator|assign|characters-as-bytes|traditional|posix|re-interval|sandbox|version|help|csv)$/.test(o.name));
  if (odd || program?.dyn || !awkOnlyPrints(program?.v ?? '')) c.run.acc.raise('ask', `${c.line} has an awk program that can run commands or write files`, true);
  readArgs(c.run, u.pos.slice(1), c.line);
}

function sortCmd(c: Call) {
  const out = c.a.value('-o', '--output');
  if (out) { addPaths(c.run, [out], 'writes'); c.run.acc.raise('work', `${c.line} writes a file`, false, 'edit'); }
  readArgs(c.run, c.a.pos, c.line);
}

function cd(c: Call) {
  const { run } = c;
  if (run.wrote.trap) run.acc.raise('ask', `${c.line} changes the folder in which ${run.wrote.trap} will run`, true);
  if (c.name === 'popd' || c.name === 'pop-location') { run.cwd = null; return; }
  const target = c.a.value('-path', '-literalpath') ?? c.a.pos[0];
  if (!target) { run.cwd = run.o.home; return; }
  if (target.dyn || target.v === '-') { run.cwd = null; return; }
  if (run.cwd === null && !/^([a-zA-Z]:|[\\/]|~)/.test(target.v)) return;
  run.cwd = resolveFrom(run.cwd ?? run.o.cwd, target.v);
}

function env(c: Call) {
  for (const w of c.rest) if (/^[A-Za-z_]\w*=/.test(w.v)) programVar(c.run, w, c.words);
  const rest = c.rest.filter((w, i) => !(w.v.startsWith('-') && i === 0)).filter((w) => !/^[A-Za-z_]\w*=/.test(w.v));
  if (!rest.length) return;
  command(c.run, rest, c.heredocs, false);
}

function evalLike(c: Call) {
  const body = c.rest;
  if (!body.length) return;
  if (body.some((w) => w.dyn)) { c.run.acc.raise('ask', `${c.line} runs a command built at run time`, true); return; }
  c.run.acc.merge(child(c.run, body.map((w) => w.v).join(' '), c.run.flavor, c.run.cwd));
}

/** trap '…' EXIT: the text is a command that runs later */
function trap(c: Call) {
  const { run } = c;
  const pos = c.rest[0]?.v === '--' ? c.rest.slice(1) : c.rest;
  const body = pos[0];
  // -p and -l list, - and '' take the command away, a signal alone resets it
  if (!body || pos.length < 2 || body.v === '' || /^(-|-p|-l|\d+)$/.test(body.v)) return;
  if (body.dyn) { run.acc.raise('ask', `${c.line} sets a command built at run time`, true); return; }
  const here = child(run, body.v, 'posix', run.cwd);
  run.acc.merge(here);
  // it runs in the folder the line is in by then
  const later = child(run, body.v, 'posix', null);
  if (later.level !== here.level || later.reasons.length !== here.reasons.length) run.wrote.trap = c.line;
}

/** Import-Module: a file is run like a script; an installed module by its name is one the owner put there. */
function importModule(c: Call) {
  const { run } = c;
  const a = args(c.rest, ['-prefix', '-function', '-cmdlet', '-variable', '-alias', '-argumentlist', '-args', '-minimumversion', '-requiredversion', '-maximumversion', '-version', '-scope']);
  const named = c.a.value('-name', '-assembly', '-moduleinfo');
  for (const w of [...(named ? [named] : []), ...a.pos.filter((p) => p !== named)]) {
    for (const v of w.v.split(',').map((x) => x.trim()).filter(Boolean)) {
      const one = { ...w, v };
      if (one.dyn) run.acc.raise('ask', `${c.line} loads a module only known at run time`, true);
      else if (/\.(psm1|ps1)$/i.test(v)) script(run, one, []);
      else if (/[\\/]|^\.|\.(psd1|dll|cdxml|xaml)$/i.test(v)) { readArgs(run, [one], c.line); run.acc.raise('ask', `${c.line} loads code from ${v}, which AtlasOS cannot judge`, true); }
    }
  }
}

/** what a pipeline item is asked for by name, without being changed: % FullName */
const PLAIN_PROPERTY = /^(name|fullname|basename|extension|length|directory|directoryname|parent|root|mode|attributes|exists|isreadonly|linktype|target|versioninfo|lastwritetime\w*|creationtime\w*|lastaccesstime\w*|ps\w+|id|processname|path|line|linenumber|filename|matches|groups|value|key|keys|values|count|status|displayname|version|source|definition|cpu|ws|workingset\w*|handles|starttime|commandline|company|description|title|text|message|date|day|month|year|hour|minute|second|url|uri|type|state|size|sum|average|minimum|maximum|property|group|node|innertext)$/i;

/** gci | % Delete, ForEach-Object -MemberName MoveTo x. Script blocks have been read as groups. */
function forEach(c: Call) {
  const { run } = c;
  const a = args(c.rest, ['-membername', '-argumentlist', '-args', '-inputobject', '-throttlelimit', '-timeoutseconds', '-begin', '-process', '-end', '-remainingscripts', '-parallel']);
  const given = c.rest.find((w) => /^-m\w*(:.+)?$/i.test(w.v));
  const member = given ? (given.v.includes(':') ? { ...given, v: given.v.slice(given.v.indexOf(':') + 1) } : c.rest[c.rest.indexOf(given) + 1]) : a.pos[0];
  if (!member || (!given && /^\d+$/.test(member.v))) return;
  if (member.dyn) { run.acc.raise('ask', `${c.line} calls a method only known at run time`, true); return; }
  const withArgs = a.pos.length > (given ? 0 : 1) || c.rest.some((w) => /^-ar\w*/i.test(w.v));
  if (!withArgs && PLAIN_PROPERTY.test(member.v)) return;
  methodCalls(run, `${DYN}.${member.v}()`, c.line);
}

/** uniq in out, xxd in out: the second name is written */
function secondWritten(c: Call) {
  const pos = c.name === 'uniq' ? unixArgs(c.rest, 'fsw', 'skip-fields skip-chars check-chars').pos : args(c.rest, ['-c', '-g', '-l', '-o', '-s', '-n', '-R', '-cols', '-len', '-seek', '-name']).pos;
  readArgs(c.run, pos.slice(0, 1), c.line);
  if (!pos[1] || pos[1].v === '-') return;
  if (!addPaths(c.run, [pos[1]], 'writes')) c.run.acc.raise('ask', `${c.line} writes to a path only known at run time`, true);
  c.run.acc.raise('work', `${c.line} writes a file`, false, 'edit');
}

function source(c: Call) {
  const file = c.a.pos[0];
  if (!file) return;
  script(c.run, file, c.a.pos.slice(1));
}

function startProcess(c: Call) {
  const { run } = c;
  if (c.a.value('-verb')?.v.toLowerCase() === 'runas') { run.acc.raise('owner', `${c.line} runs a program with administrator rights`, false, 'fixed'); return; }
  const file = c.a.value('-filepath') ?? c.a.pos[0];
  const argList = c.a.value('-argumentlist', '-args') ?? c.a.pos[1];
  if (!file || file.dyn || argList?.dyn) { run.acc.raise('ask', `${c.line} starts a program AtlasOS cannot work out`, true); return; }
  const text = [file.v, ...(argList ? argList.v.split(/\s*,\s*|\s+/) : [])].map((v) => (/\s/.test(v) ? `'${v}'` : v)).join(' ');
  const sub = child(run, text, 'powershell', run.cwd);
  run.acc.merge(sub);
  run.acc.raise('work', `${c.line} starts a separate process`);
}

function invokeCommand(c: Call) {
  if (c.a.value('-computername', '-cn', '-session', '-hostname', '-vmname')) { c.run.acc.raise('owner', `${c.line} runs commands on another machine`, false, 'remote'); return; }
  // the script block was already read as a group; a -FilePath script is read here
  const f = c.a.value('-filepath');
  if (f) script(c.run, f, []);
}

function invokeExpression(c: Call) {
  const body = c.a.value('-command') ?? c.a.pos[0];
  if (!body || body.dyn) { c.run.acc.raise('ask', `${c.line} runs a command built at run time`, true); return; }
  c.run.acc.merge(child(c.run, body.v, 'powershell', c.run.cwd));
}

/** PowerShell cmdlets not named above, by verb. */
function cmdlet(run: Run, name: string, a: Args, line: string) {
  const [verb, noun] = name.split('-');
  const pathWords = [a.value('-path', '-literalpath', '-filepath', '-destination'), ...a.pos].filter((w): w is Word => !!w);
  const registry = a.all.some((w) => /^(hklm|hkcu|hkcr|hku|hkcc|registry)::?/i.test(w.v));
  if (registry && verb !== 'get' && verb !== 'test') { run.acc.raise('owner', `${line} changes the Windows registry`, false, 'fixed'); return; }
  // Get-NetTCPConnection lists this computer's own connections
  if (noun && NET_NOUN.test(noun) && !(verb === 'get' && /^nettcp\w*$/.test(noun) && !a.all.some((w) => /^-(cimsession|computername)/i.test(w.v)))) {
    run.acc.network = true;
    run.acc.raise('ask', `${line} contacts the network (a host name or address can carry data out)`, false, 'send');
    return;
  }
  if (/^(get|test|find|measure|compare|format|select|where|sort|group|convertto|convertfrom|show|search|trace|resolve|split|join|read|wait|debug|out)$/.test(verb)) {
    if (verb === 'out' && noun !== 'string' && noun !== 'null' && noun !== 'host' && noun !== 'default') { run.acc.raise('ask', `${line} sends output somewhere AtlasOS does not know`, true); return; }
    readArgs(run, pathWords.filter((w) => !/^(name|property)$/i.test(w.v)), line);
    return;
  }
  if (verb === 'write') { return; }
  if (/^(remove|clear|uninstall|unregister)$/.test(verb)) { run.acc.raise('owner', `${line} removes something`); addPaths(run, pathWords, 'writes'); return; }
  if (/^(move|rename)$/.test(verb)) { run.acc.raise('owner', `${line} moves or renames`); addPaths(run, pathWords, 'writes'); return; }
  if (/^(install|register|publish|send|push|grant|revoke|enable|disable|block|protect|unprotect|lock|unlock|suspend|resume|restart|stop|connect|disconnect|enter|exit|approve|deny|update|set)$/.test(verb)) {
    if (verb === 'set' && /^(content|location|variable|strictmode|psdebug|alias|item)$/.test(noun ?? '')) {
      if (noun === 'item' && a.all.some((w) => /^(env|variable|alias|function):/i.test(w.v))) {
        const [target, value] = a.pos;
        const m = /^env:[\\/]?(\w+)$/i.exec((a.value('-path', '-literalpath') ?? target)?.v ?? '');
        const to = a.value('-value') ?? value;
        if (m) programVar(run, { k: 'w', v: `${m[1]}=${to?.v ?? DYN}`, dyn: !to || to.dyn, quoted: false, subs: [] }, a.all);
        return;
      }
      if (noun === 'content' || noun === 'item') { if (!addPaths(run, pathWords.slice(0, 1), 'writes')) run.acc.raise('ask', `${line} writes to a path only known at run time`, true); run.acc.raise('work', `${line} writes files`, false, 'edit'); }
      return;
    }
    if (verb === 'update' && /^(help|formatdata|typedata|list)$/.test(noun ?? '')) return;
    run.acc.raise('owner', `${line} changes the system or publishes (${verb})`, false, 'fixed');
    return;
  }
  if (/^(new|add|copy|export|expand|compress|import|edit|save|set|out|unblock|initialize|merge|checkpoint|backup|restore|sync|convert|mount|dismount|use)$/.test(verb)) {
    if (verb === 'import' && (noun === 'csv' || noun === 'clixml' || noun === 'localizeddata' || noun === 'powershelldatafile')) { readArgs(run, pathWords, line); return; }
    if (verb === 'new' && /^(object|guid|timespan|variable|alias|psdrive)$/.test(noun ?? '')) return;
    if (verb === 'add' && noun === 'type') { run.acc.raise('ask', `${line} compiles and loads code`, true); return; }
    if (verb === 'add' && noun === 'member') return;
    if (/^(mount|dismount|restore|backup|checkpoint|initialize|sync|use)$/.test(verb)) { run.acc.raise('owner', `${line} changes the system (${verb})`, false, 'fixed'); return; }
    if (!addPaths(run, pathWords.slice(0, verb === 'copy' ? undefined : 1), 'writes')) run.acc.raise('ask', `${line} writes to a path only known at run time`, true);
    run.acc.raise('work', `${line} creates or changes files`, false, 'edit');
    return;
  }
  run.acc.raise('ask', `${line}: AtlasOS does not know what "${name}" does`, true);
}

/** PowerShell expression statements: $x = …, $f.Delete(), [IO.File]::WriteAllText(…) */
function expression(run: Run, words: Word[]) {
  const line = show(words);
  // assignment: classify what is assigned. Written without blanks, $x=git push, it is one word with what follows
  if (/^\u0000(\.\w+)*[-+*/%]?=[^=]/.test(words[0].v)) {
    const at = words[0].v.indexOf('=');
    words = [{ ...words[0], v: words[0].v.slice(0, at).replace(/[-+*/%]$/, ''), quoted: false }, { k: 'w', v: '=', dyn: false, quoted: false, subs: [] }, { ...words[0], v: words[0].v.slice(at + 1), dyn: words[0].v.slice(at + 1).includes(DYN), subs: [], env: undefined }, ...words.slice(1)];
  }
  const eq = words.findIndex((w) => /^[-+*/%]?=$/.test(w.v));
  if (eq > 0) {
    const target = words[0];
    const value = words[eq + 1];
    if (target.env && target.v === DYN) programVar(run, { ...target, v: `${target.env}=${words.length === eq + 2 ? value.v : DYN}`, dyn: words.length !== eq + 2 || value.dyn }, words);
    if (/\.(isreadonly|attributes|creationtime\w*|lastwritetime\w*|lastaccesstime\w*)$/i.test(target.v)) run.acc.raise('ask', `${line} changes a file AtlasOS cannot work out`, true);
  }
  if (eq > 0 && eq < words.length - 1) {
    const rhs = words.slice(eq + 1);
    if (/^[a-z][\w-]*$/i.test(rhs[0].v) && !rhs[0].quoted) { command(run, rhs, [], false); return; }
    expression(run, rhs);
    return;
  }
  for (const w of words) for (const s of w.subs) run.acc.merge(child(run, s, 'powershell', run.cwd));
  methodCalls(run, words.map((w) => w.v).join(' '), line);
}

/** The arguments of a call that opens at `at`, as written, split at the commas between them; undefined when the bracket never closes. */
function callArgs(text: string, at: number): string[] | undefined {
  let end: number;
  try { end = closeOf(text, at, 'powershell') - 1; } catch { return undefined; }
  const out: string[] = [];
  let from = at + 1;
  for (let i = from; i < end; i++) {
    const c = text[i];
    if (c === '`') i++;
    else if (c === "'" || c === '"') { const q = text.indexOf(c, i + 1); if (q < 0 || q >= end) return undefined; i = q; }
    else if (c === '(' || c === '{' || c === '[') { try { i = closeOf(text, i, 'powershell') - 1; } catch { return undefined; } }
    else if (c === ',') { out.push(text.slice(from, i)); from = i + 1; }
  }
  if (text.slice(from, end).trim() || out.length) out.push(text.slice(from, end));
  return out;
}

/** [IO.File]::WriteAllText(…), $f.Delete(), $list.ForEach({ … }): what the methods do, and the commands among their arguments */
function methodCalls(run: Run, text: string, line: string) {
  // $x.$name(…): the method has no name here
  if (/(\.|::)\u0000\s*\(/.test(text)) run.acc.raise('ask', `${line} calls a method only known at run time`, true);
  for (const call of text.matchAll(/(\[[\w.]+\]::|\.|::)(\w+)\s*\(/g)) {
    const [, type, method] = call;
    const m = method.toLowerCase();
    const t = type.toLowerCase();
    const given = callArgs(text, call.index + call[0].length - 1);
    if (!given) { run.acc.raise('ask', `${line} has a call AtlasOS cannot follow`, true); continue; }
    const lexed = given.map((g): Tok[] => { try { return lexPowerShell(g, { home: run.o.home, cwd: run.cwd ?? run.o.cwd }); } catch { return []; } });
    for (const tok of lexed.flat()) {
      if (tok.k === 'group') run.acc.merge(child(run, tok.text, 'powershell', run.cwd));
      else if (tok.k === 'w') for (const s of tok.subs) run.acc.merge(child(run, s, 'powershell', run.cwd));
    }
    /** the path in the n-th argument; one that is computed cannot be known */
    const place = (n: number, into: 'reads' | 'writes') => {
      const w = lexed[n];
      // 'a' + $b is one word when written without blanks
      if (w?.length !== 1 || /['")]\s*\+|\+\s*['"($]/.test(given[n]) || w[0].k !== 'w' || (w[0].expr && !w[0].quoted && w[0].v.includes('(')) || !addPaths(run, [w[0]], into)) run.acc.raise('ask', `${line} ${into === 'reads' ? 'reads' : 'writes to'} a path AtlasOS cannot work out`, true);
    };
    // $list.ForEach('Delete')
    const named = lexed[0]?.[0];
    if (m === 'foreach' && named?.k === 'w' && !PLAIN_PROPERTY.test(named.v)) {
      if (named.dyn || !/^\w+$/.test(named.v)) run.acc.raise('ask', `${line} calls a method only known at run time`, true);
      else methodCalls(run, `${DYN}.${named.v}()`, line);
    }
    const fileType = /\[(system\.)?io\.(file|directory|fileinfo|directoryinfo|path)\]::/.test(t);
    if (/\[(system\.)?environment\]::/.test(t) && m === 'setenvironmentvariable') { run.acc.raise('owner', `${line} changes environment variables of the user or the machine`, false, 'fixed'); continue; }
    if (/^(delete|deletefile|deletedirectory)$/.test(m) || fileType && m === 'replace') { run.acc.raise('owner', `${line} deletes files`); continue; }
    if (/^(move|moveto)$/.test(m)) { run.acc.raise('owner', `${line} moves files`); continue; }
    if (/^(kill|start)$/.test(m)) { run.acc.raise('ask', `${line} starts or stops a process`, true); continue; }
    if (/^(upload\w*|send\w*|post\w*|put\w*)$/.test(m)) { run.acc.raise('owner', `${line} sends data out`); continue; }
    if (/^(download\w*)$/.test(m)) { run.acc.network = true; run.acc.raise('ask', `${line} downloads to a place AtlasOS cannot check`, true); continue; }
    if (fileType && /^(write\w*|append\w*|create\w*|copy|copyto|open|openwrite|setattributes|setlastwritetime|encrypt|decrypt)$/.test(m)) {
      if (m === 'copy') { place(0, 'reads'); place(1, 'writes'); } else place(0, 'writes');
      run.acc.raise('work', `${line} writes files`, false, 'edit');
      continue;
    }
    if (fileType && /^(readall\w+|get(files|directories|filesystementries)|enumerate(files|directories))$/.test(m)) { place(0, 'reads'); continue; }
    if (/^(tostring|trim|trimstart|trimend|split|substring|tolower|toupper|tolowerinvariant|toupperinvariant|contains|startswith|endswith|indexof|lastindexof|replace|join|format|equals|gettype|gethashcode|padleft|padright|insert|remove|add|containskey|containsvalue|getenumerator|toarray|tolist|where|foreach|sort|reverse|clone|parse|tryparse|readalltext|readalllines|readallbytes|exists|getfiles|getdirectories|getfilesystementries|enumeratefiles|enumeratedirectories|getfilename|getfilenamewithoutextension|getextension|getdirectoryname|combine|getfullpath|gettemppath|getrandomfilename|now|today|tostring|frombase64string|tobase64string|getbytes|getstring|matches|match|ismatch|escape|unescape|round|floor|ceiling|abs|sqrt|pow|max|min|sum|count|getvalue|item|keys|values|normalize|compareto|isnullorempty|isnullorwhitespace|concat|getcurrentdirectory|getenvironmentvariable|getenvironmentvariables|getfolderpath|newguid|tochararray|getlength|getupperbound|getlowerbound|exp|log|log10|getcurrentprocess|getprocesses|getprocessesbyname|getattributes|getlastwritetime|getcreationtime|add(days|hours|minutes|seconds|months|years)|touniversaltime|tolocaltime|to(short|long)datestring)$/.test(m)) continue;
    run.acc.raise('ask', `${line} calls the method ${method}, which AtlasOS does not know`, true);
  }
}

const HANDLERS: Record<string, (c: Call) => void> = {
  git, 'git.exe': git,
  gh,
  docker, podman: docker, 'docker-compose': docker,
  cargo,
  go: goTool,
  dotnet,
  make, gmake: make, nmake: make, mingw32make: make,
  find, xargs, sed, awk, gawk: awk, sort: sortCmd,
  cd: cd, chdir: cd, pushd: cd, popd: cd, 'set-location': cd, sl: cd, 'push-location': cd, 'pop-location': cd,
  env, command: (c) => { if (c.a.has('-v', '-V')) return; command(c.run, c.rest, c.heredocs, false); }, builtin: (c) => command(c.run, c.rest, c.heredocs, false),
  exec: (c) => command(c.run, c.rest, c.heredocs, false),
  eval: evalLike, 'invoke-expression': invokeExpression, iex: invokeExpression,
  source, '.': source,
  'start-process': startProcess, saps: startProcess,
  'invoke-command': invokeCommand, icm: invokeCommand, 'start-job': invokeCommand, 'start-threadjob': invokeCommand, 'foreach-object': forEach, '%': forEach,
  trap, 'import-module': importModule, ipmo: importModule, uniq: secondWritten, xxd: secondWritten,
  // tr only reads its input: its arguments are sets of characters
  tr: () => {},
  cut: (c) => readArgs(c.run, unixArgs(c.rest, 'bcdf', 'bytes characters delimiter fields output-delimiter').pos, c.line),
  ipconfig: (c) => {
    if (c.rest.every((w) => /^[/-]{1,2}(all|allcompartments|displaydns|showclassid6?|\?)$/i.test(w.v) || !/^[/-]/.test(w.v))) return;
    c.run.acc.raise('owner', `${c.line} changes the network settings`, false, 'fixed');
  },
  timeout: (c) => { if (c.rest.some((w) => /^\/t$/i.test(w.v))) return; const r = c.rest.filter((w) => !w.v.startsWith('-')); if (/^\d/.test(r[0]?.v ?? '') && r.length > 1) command(c.run, r.slice(1), c.heredocs, false); else if (r.length && !/^\d/.test(r[0].v)) c.run.acc.raise('ask', `${c.line}: AtlasOS cannot read this timeout command`, true); },
  watch: (c) => { const r = c.rest.filter((w) => !w.v.startsWith('-')); if (r.length) command(c.run, r, [], false); },
  npm: (c) => jsPackage(c.run, 'npm', c.rest, c.line), pnpm: (c) => jsPackage(c.run, 'pnpm', c.rest, c.line), yarn: (c) => jsPackage(c.run, 'yarn', c.rest, c.line),
  npx: (c) => npx(c.run, c.rest, c.line), pnpx: (c) => npx(c.run, c.rest, c.line), bunx: (c) => npx(c.run, c.rest, c.line),
  pip: (c) => pip(c.run, c.rest, c.line), pip3: (c) => pip(c.run, c.rest, c.line),
  uv: (c) => {
    const pos = c.a.pos.map((w) => w.v.toLowerCase());
    if (pos[0] === 'tool' && /^(install|uninstall|upgrade)$/.test(pos[1] ?? '')) return c.run.acc.raise('owner', `${c.line} installs a tool for the user`, false, 'install');
    if (pos[0] === 'publish') return c.run.acc.raise('owner', `${c.line} publishes`, false, 'publish');
    if (pos[0] === 'pip' && c.a.has('--system')) return c.run.acc.raise('owner', `${c.line} installs into the system Python`, false, 'install');
    if (pos[0] === 'run') { const i = c.rest.findIndex((w) => w.v.toLowerCase() === 'run'); const inner = wrapped(c.rest.slice(i + 1), 'uv'); if (inner.length) { command(c.run, inner, [], false); return; } }
    c.run.acc.raise('work', `${c.line} manages the project's Python environment`);
  },
  poetry: (c) => { const s = c.a.pos[0]?.v.toLowerCase(); if (s === 'publish' || s === 'self' || s === 'config') return c.run.acc.raise('owner', `${c.line} publishes or changes the user's setup`, false, s === 'publish' ? 'publish' : 'fixed'); if (s === 'show' || s === 'check' || s === 'env' && c.a.pos[1]?.v === 'info') return; c.run.acc.raise('work', `${c.line} manages the project's dependencies`); },
  twine: (c) => c.run.acc.raise(c.a.pos[0]?.v === 'check' ? 'read' : 'owner', `${c.line} uploads a package`, false, 'publish'),
  vsce: (c) => c.run.acc.raise(c.a.pos[0]?.v === 'package' ? 'work' : 'owner', `${c.line} publishes an extension`, false, 'publish'),
  ovsx: (c) => c.run.acc.raise('owner', `${c.line} publishes an extension`, false, 'publish'),
  rsync: (c) => {
    if (c.a.pos.some((w) => /^[^/\\:]+@?[^/\\:]*:/.test(w.v) && !/^[a-zA-Z]:[\\/]/.test(w.v))) { c.run.acc.raise('owner', `${c.line} copies to or from another machine`, false, 'remote'); localArgs(c.run, c.a, c.line); return; }
    if (c.a.has('--delete', '--delete-after', '--delete-before', '--delete-during', '--remove-source-files')) return c.run.acc.raise('owner', `${c.line} deletes files`);
    write(c.run, 'cp', c.a, c.line);
  },
  pio: (c) => { const t = c.a.value('-t', '--target')?.v.toLowerCase(); if (t && /upload|program|uploadfs/.test(t)) return c.run.acc.raise('ask', `${c.line} writes to a connected device`); c.run.acc.raise('work', `${c.line} builds the project`); },
  platformio: (c) => HANDLERS.pio(c),
  'idf.py': (c) => { if (c.a.pos.some((w) => /flash|monitor|erase/.test(w.v))) return c.run.acc.raise('ask', `${c.line} talks to a connected device`); c.run.acc.raise('work', `${c.line} builds the project`); },
  west: (c) => { if (c.a.pos.some((w) => /flash|debug/.test(w.v))) return c.run.acc.raise('ask', `${c.line} talks to a connected device`); c.run.acc.raise('work', `${c.line} builds the project`); },
  tee: (c) => { if (!addPaths(c.run, c.a.pos, 'writes')) c.run.acc.raise('ask', `${c.line} writes to a path only known at run time`, true); if (c.a.pos.length) c.run.acc.raise('work', `${c.line} writes files`, false, 'edit'); },
  'tee-object': (c) => { const f = c.a.value('-filepath', '-literalpath') ?? c.a.pos[0]; if (f) { addPaths(c.run, [f], 'writes'); c.run.acc.raise('work', `${c.line} writes files`, false, 'edit'); } },
  'out-file': (c) => { const f = c.a.value('-filepath', '-literalpath', '-path') ?? c.a.pos[0]; if (!f || !addPaths(c.run, [f], 'writes')) c.run.acc.raise('ask', `${c.line} writes to a path only known at run time`, true); c.run.acc.raise('work', `${c.line} writes files`, false, 'edit'); },
  'set-content': (c) => { const f = c.a.value('-path', '-literalpath') ?? c.a.pos[0]; if (!f || !addPaths(c.run, [f], 'writes')) c.run.acc.raise('ask', `${c.line} writes to a path only known at run time`, true); c.run.acc.raise('work', `${c.line} writes files`, false, 'edit'); },
  'add-content': (c) => HANDLERS['set-content'](c), sc: (c) => HANDLERS['set-content'](c), ac: (c) => HANDLERS['set-content'](c),
  'new-item': (c) => {
    const type = c.a.value('-itemtype', '-type')?.v.toLowerCase() ?? '';
    const path = c.a.value('-path') ?? c.a.pos[0];
    const name = c.a.value('-name');
    const target = c.a.value('-target', '-value');
    if (/^(symboliclink|junction|hardlink)$/.test(type) && target) addPaths(c.run, [target], 'reads');
    const full = path && name ? { ...path, v: join(path.v, name.v) } : path ?? name;
    if (!full || !addPaths(c.run, [full], 'writes')) c.run.acc.raise('ask', `${c.line} creates something at a path only known at run time`, true);
    c.run.acc.raise('work', `${c.line} creates files or folders`, false, 'edit');
  },
  ni: (c) => HANDLERS['new-item'](c), md: (c) => HANDLERS['new-item'](c), mkdir: (c) => {
    if (!addPaths(c.run, c.a.pos.filter((w) => !/^-/.test(w.v)), 'writes')) c.run.acc.raise('ask', `${c.line} creates a folder only known at run time`, true);
    c.run.acc.raise('work', `${c.line} creates folders`, false, 'edit');
  },
  // every name counts: Get-Content a, b
  'get-childitem': (c) => readArgs(c.run, [c.a.value('-path', '-literalpath'), ...args(c.rest, ['-filter', '-include', '-exclude', '-depth', '-attributes']).pos].filter((w): w is Word => !!w), c.line),
  'get-content': (c) => readArgs(c.run, [c.a.value('-path', '-literalpath'), ...args(c.rest, ['-totalcount', '-head', '-first', '-tail', '-last', '-readcount', '-encoding', '-delimiter', '-filter', '-include', '-exclude', '-stream']).pos].filter((w): w is Word => !!w), c.line),
  echo: () => {}, 'write-output': () => {}, 'write-host': () => {}, printf: () => {},
  // turns the spelling of a path into another; it opens nothing
  cygpath: () => {},
  // a test only says whether something is there: what it names at run time is not read
  test: (c) => { addPaths(c.run, c.a.pos.filter((w) => !w.dyn), 'reads'); },
  // a new file or folder with a name of its own, in the temporary folder unless the line names another place
  mktemp: (c) => {
    const named = c.rest.filter((w) => !/^(-d|-q|-u|--directory|--quiet|--dry-run)$/.test(w.v));
    if (named.length ? !addPaths(c.run, named.filter((w) => !/^-/.test(w.v)), 'writes') : !!c.run.o.noTemp) c.run.acc.raise('ask', `${c.line} creates a file at a path only known at run time`, true);
    else if (!named.length) c.run.acc.writes.add(tmpdir());
    c.run.acc.raise('work', `${c.line} creates a temporary file or folder`, false, 'edit');
  },
  // showing the settings of the network changes nothing; stored keys in clear text stay the owner's
  netsh: (c) => {
    const w = c.a.all.map((x) => x.v.toLowerCase());
    if (!c.a.all.some((x) => x.dyn) && w.some((x) => x === 'show' || x === 'dump') && !w.some((x) => /^(add|set|delete|reset|import|export|exec|install|start|stop|-[a-z]|key=.*)$/.test(x))) return;
    c.run.acc.raise('owner', `${c.line} changes the system (netsh)`, false, 'fixed');
  },
  export: (c) => { for (const w of c.rest) programVar(c.run, w, c.words); }, set: (c) => { for (const w of c.rest) if (w.v.includes('=')) programVar(c.run, w, c.words); },
};
HANDLERS.gci = HANDLERS.ls = HANDLERS.dir = (c) => readArgs(c.run, c.a.pos.filter((w) => !(c.name === 'dir' && WIN_SWITCH.dir.test(w.v))), c.line);
HANDLERS.gc = HANDLERS.cat = HANDLERS.type = (c) => readArgs(c.run, c.a.pos, c.line);
HANDLERS['['] = HANDLERS['[['] = HANDLERS.test;
// in PowerShell these take the names of properties and blocks of code, not files: Select-Object Id, @{ n = 'GB'; e = { … } }
for (const n of ['select-object', 'select', 'where-object', 'where', '?', 'sort-object', 'group-object', 'measure-object', 'measure', 'format-table', 'ft', 'format-list', 'fl', 'format-wide', 'out-string']) {
  HANDLERS[n] = (c) => { if (c.run.flavor !== 'powershell') readArgs(c.run, WIN_SWITCH[c.name] ? c.a.pos.filter((w) => !WIN_SWITCH[c.name].test(w.v)) : c.a.pos, c.line); };
}

// ───────────────────────── entry ─────────────────────────

/** Classify a shell command line. */
export function classify(commandLine: string, o: ShellOptions): ShellVerdict {
  const text = commandLine.replace(/\r\n/g, '\n');
  if (!text.trim()) return { level: 'read', reasons: [], reads: [], writes: [], network: false, openNetwork: false, needs: [] };
  const acc = analyze(text, o, o.flavor ?? 'auto', 0);
  return acc.verdict();
}

/** Which way to read a command, from the provider's tool name and the platform. */
export function flavorFor(toolName: string, platform = process.platform): Flavor {
  const n = toolName.toLowerCase();
  if (n === 'bash' || n.includes('bash') || n === 'sh') return 'posix';
  if (n.includes('powershell') || n === 'pwsh') return 'powershell';
  return platform === 'win32' ? 'auto' : 'posix';
}
