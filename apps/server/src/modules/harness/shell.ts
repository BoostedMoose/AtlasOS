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
 *  vars: what the variables hold for the commands in `subs` */
interface Word { k: 'w'; v: string; dyn: boolean; quoted: boolean; subs: string[]; sets?: string; whole?: boolean; vars?: Values }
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
interface LexCtx { home: string; cwd: string; vars?: Vars }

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

function lexPosix(src: string, x: LexCtx): Tok[] {
  const toks: Tok[] = [];
  const { vars } = x;
  const heredocs: { delim: string; strip: boolean; to: Heredoc }[] = [];
  let first = 0; // of the command being read
  const op = (v: string) => { vars?.command(toks.slice(first), v); toks.push({ k: 'op', v }); first = toks.length; };
  /** commands inside a word see what the variables hold here */
  const sees = <T extends Word | Heredoc>(w: T): T => { const v = w.subs.length ? vars?.values() : undefined; if (v) w.vars = v; return w; };
  let i = 0;
  const wordStop = (c: string) => /[\s;&|()<>]/.test(c);

  const variable = (w: Word, name: string, quoted: boolean) => {
    const n = name.toLowerCase();
    const known = vars?.get(name, quoted);
    if (known !== undefined) w.v += known;
    else if (vars?.isSet(name)) { w.v += DYN; w.dyn = true; }
    else if (VAR_HOME.has(n)) w.v += x.home;
    else if (n === 'pwd') w.v += x.cwd;
    else { w.v += DYN; w.dyn = true; }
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
    toks.push(readWord());
  }
  if (heredocs.length) throw new LexError('unfinished here-document');
  vars?.command(toks.slice(first), '');
  return toks;
}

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
    else if (n === 'null' || n === 'true' || n === 'false') w.v += `$${n}`;
    else { w.v += DYN; w.dyn = true; }
    i += 1 + m[0].length;
  };

  const readWord = (): Word => {
    const w: Word = { k: 'w', v: '', dyn: false, quoted: false, subs: [] };
    const expression = src[i] === '$' || src[i] === '[';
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
        w.v += DYN; w.dyn = true; i = end;
      } else { w.v += c; i++; }
    }
    return w;
  };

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
    if (c === '<') { i++; toks.push({ k: 'redir', v: '<' }); continue; }
    toks.push(readWord());
  }
  return toks;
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

/** variables whose value other programs run, or load code from */
const STARTS_PROGRAMS = /^(PATH|IFS|ENV|SHELL|BROWSER|PS4|PROMPT_COMMAND|BASH_.*|LD_.*|DYLD_.*|GIT_.*|SSH_.*|NODE_.*|PYTHON.*|PERL.*|RUBY.*|JAVA_.*|npm_.*|.*(PAGER|EDITOR|VISUAL|ASKPASS|LESSOPEN|_CMD|_COMMAND|_OPTS|_OPTIONS))$/i;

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
}

/** Files this very command line writes before it runs them: every text they can hold by then. `unsure`: something else changed them. */
interface Wrote { files: Map<string, { texts: string[]; unsure: boolean }>; /** the line defines functions, so the order of its commands is not the written one */ functions: boolean }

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
  if (flavor === 'auto') {
    // a shell that cannot even parse the text will not run it: then only the other reading counts
    const a = analyze(src, o, 'posix', depth, cwdUnknown, wrote);
    const b = analyze(src, o, 'powershell', depth, cwdUnknown, wrote);
    if (a.unreadable && !b.unreadable) return b;
    if (b.unreadable && !a.unreadable) return a;
    a.merge(b);
    return a;
  }
  const acc = new Acc();
  const at = { home: o.home, cwd: o.cwd };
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
    const flush = (op = '') => { if (seg.length) { const out = segment(run, seg, piped); piped = op === '|' ? out : undefined; } seg = []; };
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
    const parts = run.flavor === 'powershell' && !w.quoted && w.v.includes(',') ? w.v.split(',').map((v) => ({ ...w, v })) : [w];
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
  for (let i = 0; i < seg.length; i++) {
    const t = seg[i];
    if (t.k === 'op') { callOp = true; continue; }
    if (t.k === 'heredoc') { heredocs.push(t.body); for (const s of t.subs) acc.merge(child(run, s, run.flavor, run.cwd, false, t.vars)); continue; }
    if (t.k === 'group') {
      // a group runs its own commands; a subshell does not move the caller's folder
      acc.merge(child(run, t.text, run.flavor, run.cwd, false, t.vars));
      if (words.length === 0 && run.flavor === 'powershell' && t.kind === 'paren') words.push({ k: 'w', v: DYN, dyn: true, quoted: false, subs: [] });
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
    words.push(t);
  }
  if (words.length) command(run, words, heredocs.length ? heredocs : piped ?? [], callOp);
  return cat && !cat.to ? [cat.text] : undefined;
}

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

function plainCommand(run: Run, input: Word[], heredocs: string[], callOp: boolean) {
  const { acc } = run;
  let words = input;
  // reserved words, and leading assignments: FOO=1 cmd
  const reserved = run.flavor === 'posix' ? RESERVED_POSIX : RESERVED_PS;
  for (;;) {
    if (words.length && !words[0].quoted && (reserved.has(words[0].v.toLowerCase()) || (run.flavor === 'posix' && /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.test(words[0].v)))) words = words.slice(1);
    else break;
  }
  if (!words.length) return;
  // S="a b" on its own; one that names a program others start (GIT_PAGER="…") stays a question
  if (words.every((w) => w.sets && !STARTS_PROGRAMS.test(w.sets))) return;
  const head = words[0];
  if (!head.quoted && RESERVED_HEADER.has(head.v.toLowerCase()) && run.flavor === 'posix') return;
  // posix function definition: name() { … } – the body is read as commands anyway
  if (run.flavor === 'posix' && /^[A-Za-z_][\w-]*\(\)$/.test(head.v)) return;

  if (run.flavor === 'powershell' && !callOp && (head.v.startsWith('$') || head.v.startsWith('[') || head.dyn && head.v.startsWith(DYN) && !head.subs.length || /^[\d'"]/.test(head.v) || head.quoted && !callOp)) {
    if (head.quoted && words.length === 1) return; // a bare string is just output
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

  if (READ.has(name) || extraRead) { readArgs(run, a.pos, line); return; }
  if (SEARCH.has(name)) { readArgs(run, a.pos.slice(a.value('-e', '--regexp', '-pattern', '-f') ? 0 : 1), line); return; }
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
  if (!ok || targets.some((w) => w.dyn)) run.acc.raise('ask', `${line} deletes a path only known at run time`, true, 'fixed');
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

function inlineCode(run: Run, code: string, line: string) {
  for (const [re, what] of OWNER_TEXT) if (re.test(code)) { run.acc.raise('owner', `${line}: the code ${what}`); return; }
  if (CODE_RISK.test(code)) run.acc.raise('ask', `${line} runs inline code that can reach files, processes or the network`, true, 'run');
}

function interpreter(run: Run, name: string, rest: Word[], heredocs: string[], line: string) {
  const { acc } = run;
  const a = args(rest, ['-m', '-c', '-e', '--eval', '-p', '--print', '-r', '--require', '-W', '-X', '--import', '--loader']);
  const code = a.value('-c', '-e', '--eval', '-p', '--print');
  if (a.has('--test') || a.has('--run')) { acc.raise('work', `${line} runs the project's tests or scripts`); return; }
  if (code && name !== 'deno') { if (code.dyn) acc.raise('ask', `${line} runs code built at run time`, true); else inlineCode(run, code.v, line); return; }
  const mod = a.value('-m');
  if (mod && /^py/.test(name)) {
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
  const file = a.pos[0];
  // `-` is no file: the code comes from the input
  if (!file || (file.v === '-' && !file.quoted)) {
    if (heredocs.length) { inlineCode(run, heredocs.join('\n'), line); return; }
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
      if (n === 'cross-env') { command(run, restArgs.filter((w) => !/^[A-Za-z_]\w*=/.test(w.v)), [], false); return; }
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
    if (sub === 'diff' && a.has('--output')) return say('work', 'writes a diff to a file');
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

function xargs(c: Call) {
  const rest = wrapped(c.rest, 'xargs').map((w) => w);
  if (!rest.length) return;
  const sub = new Acc();
  command({ ...c.run, acc: sub }, [...rest, { k: 'w', v: DYN, dyn: true, quoted: false, subs: [] }], [], false);
  c.run.acc.merge(sub);
}

function sed(c: Call) {
  const a = args(c.rest, ['-e', '--expression', '-f', '--file']);
  if (c.a.has('-i', '--in-place') || c.rest.some((w) => /^-[a-z]*i/.test(w.v) && !w.v.startsWith('--'))) {
    const files = a.value('-e', '--expression') ? a.pos : a.pos.slice(1);
    if (!addPaths(c.run, files, 'writes')) c.run.acc.raise('ask', `${c.line} edits a file only known at run time`, true);
    c.run.acc.raise('work', `${c.line} edits files in place`, false, 'edit');
    return;
  }
  const program = a.value('-e', '--expression')?.v ?? a.pos[0]?.v ?? '';
  if (/(^|;|\s)[0-9,$]*\s*[we]\s|\/[gpI0-9]*[we]\b/.test(program)) { c.run.acc.raise('ask', `${c.line} has a sed program that writes files or runs commands`, true); return; }
  readArgs(c.run, a.value('-e', '--expression') ? a.pos : a.pos.slice(1), c.line);
}

function awk(c: Call) {
  const a = args(c.rest, ['-f', '-v', '-F']);
  const program = a.pos[0]?.v ?? '';
  if (a.value('-f') || /system\s*\(|\|\s*"|>\s*"|getline|\|&/.test(program)) { c.run.acc.raise('ask', `${c.line} has an awk program that can run commands or write files`, true); return; }
  readArgs(c.run, a.pos.slice(1), c.line);
}

function sortCmd(c: Call) {
  const out = c.a.value('-o', '--output');
  if (out) { addPaths(c.run, [out], 'writes'); c.run.acc.raise('work', `${c.line} writes a file`, false, 'edit'); }
  readArgs(c.run, c.a.pos, c.line);
}

function cd(c: Call) {
  const { run } = c;
  if (c.name === 'popd' || c.name === 'pop-location') { run.cwd = null; return; }
  const target = c.a.value('-path', '-literalpath') ?? c.a.pos[0];
  if (!target) { run.cwd = run.o.home; return; }
  if (target.dyn || target.v === '-') { run.cwd = null; return; }
  if (run.cwd === null && !/^([a-zA-Z]:|[\\/]|~)/.test(target.v)) return;
  run.cwd = resolveFrom(run.cwd ?? run.o.cwd, target.v);
}

function env(c: Call) {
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
  if (noun && NET_NOUN.test(noun)) {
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
      if (noun === 'item' && a.all.some((w) => /^(env|variable|alias|function):/i.test(w.v))) return;
      if (noun === 'content' || noun === 'item') { if (!addPaths(run, pathWords.slice(0, 1), 'writes')) run.acc.raise('ask', `${line} writes to a path only known at run time`, true); run.acc.raise('work', `${line} writes files`, false, 'edit'); }
      return;
    }
    if (verb === 'update' && /^(help|formatdata|typedata|list)$/.test(noun ?? '')) return;
    run.acc.raise('owner', `${line} changes the system or publishes (${verb})`, false, 'fixed');
    return;
  }
  if (/^(new|add|copy|export|expand|compress|import|edit|save|set|out|unblock|initialize|merge|checkpoint|backup|restore|sync|convert|mount|dismount|use)$/.test(verb)) {
    if (verb === 'import' && (noun === 'module' || noun === 'csv' || noun === 'clixml' || noun === 'localizeddata' || noun === 'powershelldatafile')) { readArgs(run, pathWords, line); return; }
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
  const text = words.map((w) => w.v).join(' ');
  const line = show(words);
  // assignment: classify what is assigned
  const eq = words.findIndex((w) => /^[-+*/%]?=$/.test(w.v));
  if (eq > 0 && eq < words.length - 1) {
    const rhs = words.slice(eq + 1);
    if (/^[a-z][\w-]*$/i.test(rhs[0].v) && !rhs[0].quoted) { command(run, rhs, [], false); return; }
    expression(run, rhs);
    return;
  }
  for (const w of words) for (const s of w.subs) run.acc.merge(child(run, s, 'powershell', run.cwd));
  const calls = [...text.matchAll(/(\[[\w.]+\]::|\.)(\w+)\s*\(/g)].map((m) => ({ type: m[1], method: m[2] }));
  for (const { type, method } of calls) {
    const m = method.toLowerCase();
    const t = type.toLowerCase();
    const fileType = /\[(system\.)?io\.(file|directory|fileinfo|directoryinfo|path)\]::/.test(t);
    if (/\[(system\.)?environment\]::/.test(t) && m === 'setenvironmentvariable') { run.acc.raise('owner', `${line} changes environment variables of the user or the machine`, false, 'fixed'); continue; }
    if (/^(delete|deletefile|deletedirectory)$/.test(m) || fileType && m === 'replace') { run.acc.raise('owner', `${line} deletes files`); continue; }
    if (/^(move|moveto)$/.test(m)) { run.acc.raise('owner', `${line} moves files`); continue; }
    if (/^(kill|start)$/.test(m)) { run.acc.raise('ask', `${line} starts or stops a process`, true); continue; }
    if (/^(upload\w*|send\w*|post\w*|put\w*)$/.test(m)) { run.acc.raise('owner', `${line} sends data out`); continue; }
    if (/^(download\w*)$/.test(m)) { run.acc.network = true; run.acc.raise('ask', `${line} downloads to a place AtlasOS cannot check`, true); continue; }
    if (fileType && /^(write\w*|append\w*|create\w*|copy|copyto|open|openwrite|setattributes|setlastwritetime|encrypt|decrypt)$/.test(m)) {
      const lit = /\(\s*(['"])(.*?)\1/.exec(text.slice(text.toLowerCase().indexOf(m)));
      if (lit) addPaths(run, [{ k: 'w', v: lit[2], dyn: false, quoted: true, subs: [] }], 'writes');
      else run.acc.raise('ask', `${line} writes to a path AtlasOS cannot work out`, true);
      run.acc.raise('work', `${line} writes files`, false, 'edit');
      continue;
    }
    if (/^(tostring|trim|trimstart|trimend|split|substring|tolower|toupper|tolowerinvariant|toupperinvariant|contains|startswith|endswith|indexof|lastindexof|replace|join|format|equals|gettype|gethashcode|padleft|padright|insert|remove|add|containskey|containsvalue|getenumerator|toarray|tolist|where|foreach|sort|reverse|clone|parse|tryparse|readalltext|readalllines|readallbytes|exists|getfiles|getdirectories|getfilesystementries|enumeratefiles|enumeratedirectories|getfilename|getfilenamewithoutextension|getextension|getdirectoryname|combine|getfullpath|gettemppath|getrandomfilename|now|today|tostring|frombase64string|tobase64string|getbytes|getstring|matches|match|ismatch|escape|unescape|round|floor|ceiling|abs|sqrt|pow|max|min|sum|count|getvalue|item|keys|values|normalize|compareto|isnullorempty|isnullorwhitespace|concat|getcurrentdirectory|getenvironmentvariable|getenvironmentvariables|getfolderpath|newguid|tochararray|getlength|getupperbound|getlowerbound|exp|log|log10|getcurrentprocess|getprocesses|getprocessesbyname|getattributes|getlastwritetime|getcreationtime)$/.test(m)) continue;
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
  'invoke-command': invokeCommand, icm: invokeCommand, 'start-job': invokeCommand, 'start-threadjob': invokeCommand, 'foreach-object': () => {}, '%': () => {},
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
  'select-string': (c) => readArgs(c.run, [c.a.value('-path', '-literalpath')].filter((w): w is Word => !!w), c.line),
  'get-childitem': (c) => readArgs(c.run, [c.a.value('-path', '-literalpath'), ...c.a.pos.slice(0, 1)].filter((w): w is Word => !!w), c.line),
  'get-content': (c) => readArgs(c.run, [c.a.value('-path', '-literalpath'), ...c.a.pos.slice(0, 1)].filter((w): w is Word => !!w), c.line),
  echo: () => {}, 'write-output': () => {}, 'write-host': () => {}, printf: () => {}, export: () => {}, set: () => {},
};
HANDLERS.gci = HANDLERS.ls = HANDLERS.dir = (c) => readArgs(c.run, c.a.pos.filter((w) => !/^\/[a-z]$/i.test(w.v)), c.line);
HANDLERS.gc = HANDLERS.cat = HANDLERS.type = (c) => readArgs(c.run, c.a.pos, c.line);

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
