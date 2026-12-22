// A proposal is one Markdown file, `proposals/<id>.md`: a small header between `---` lines, then sections.
// The file is the truth; the module only keeps an index in memory. Hand edits survive a round trip.
import { randomUUID } from 'node:crypto';

export const STATUSES = ['suggested', 'building', 'ready', 'accepted', 'dismissed', 'failed'] as const;
export type Status = (typeof STATUSES)[number];
export const KINDS = ['module', 'panel', 'improvement'] as const;
export type Kind = (typeof KINDS)[number];
export const SIZES = ['small', 'medium', 'large', 'unknown'] as const;
export type Size = (typeof SIZES)[number];
export type Source = 'owner' | 'core' | 'model';

/** what the owner sees for each status */
export const STATUS_LABEL: Record<Status, string> = {
  suggested: 'suggested', building: 'building', ready: 'ready for review', accepted: 'accepted', dismissed: 'dismissed', failed: 'failed',
};

/** Allowed moves. `ready → ready` is a new check run; `failed → building` is a new attempt. */
const MOVES: Record<Status, Status[]> = {
  suggested: ['building', 'dismissed'],
  building: ['ready', 'failed', 'dismissed'],
  ready: ['ready', 'accepted', 'dismissed'],
  failed: ['building', 'dismissed'],
  accepted: [],
  dismissed: [],
};

export interface CheckResult {
  /** short name, e.g. "types: server", "tests" */
  name: string;
  /** what ran, for the owner to repeat it */
  command: string;
  /** ok: passed. warn: worth a look, does not block. fail: blocks a plain accept. skip: did not apply. */
  level: 'ok' | 'warn' | 'fail' | 'skip';
  summary: string;
  /** end of the output */
  output?: string;
  seconds: number;
}

export interface FileChange { file: string; status: string; added: number; deleted: number }

export interface Review {
  at: number;
  branch: string;
  base: string;
  head: string;
  commits: string[];
  files: FileChange[];
  checks: CheckResult[];
  /** no check failed */
  passed: boolean;
  agent: { session: string; state: string; summary: string };
  /** the mandate's review sheet from the harness, if it published one */
  sheet?: string;
  note?: string;
}

export interface Proposal {
  id: string;
  title: string;
  status: Status;
  kind: Kind;
  size: Size;
  source: Source;
  created: number;
  updated: number;
  why: string;
  change: string;
  /** sections nobody here owns (hand-written notes), kept verbatim */
  notes: string;
  provider?: string;
  session?: string;
  mandate?: string;
  branch?: string;
  worktree?: string;
  base?: string;
  /** number of build attempts so far */
  attempt?: number;
  /** commit the branch was merged as */
  merged?: string;
  /** why it failed or was dismissed, or what accepting did */
  outcome?: string;
  review?: Review;
  history: { ts: number; status: Status; by: string; note?: string }[];
  /** header keys this version does not know, kept for the round trip */
  extra: Record<string, string>;
}

export const newProposalId = () => `p-${randomUUID().slice(0, 8)}`;
export const isProposalId = (id: string) => /^p-[0-9a-z-]{4,40}$/i.test(id);

export class TransitionError extends Error {}

export function canMove(from: Status, to: Status): boolean {
  return MOVES[from].includes(to);
}

/** Move a proposal to another status, or throw a plain explanation. Returns the same object. */
export function move(p: Proposal, to: Status, by: string, note?: string, now = Date.now()): Proposal {
  if (!canMove(p.status, to)) {
    const allowed = MOVES[p.status];
    throw new TransitionError(
      `"${p.title}" is ${STATUS_LABEL[p.status]}; it cannot become ${STATUS_LABEL[to]}` +
      (allowed.length ? ` (from here: ${allowed.filter((s) => s !== p.status).map((s) => STATUS_LABEL[s]).join(', ')}).` : ' any more.'),
    );
  }
  p.status = to;
  p.updated = now;
  p.history.push({ ts: now, status: to, by, ...(note ? { note: oneLine(note).slice(0, 300) } : {}) });
  return p;
}

export function create(input: { title: string; text?: string; why?: string; kind?: string; size?: string; source: Source; by?: string }, now = Date.now()): Proposal {
  const title = oneLine(input.title).slice(0, 120);
  if (!title) throw new TransitionError('A proposal needs a title.');
  return {
    id: newProposalId(), title, status: 'suggested',
    kind: pick(KINDS, input.kind, guessKind(`${title} ${input.text ?? ''}`)),
    size: pick(SIZES, input.size, 'unknown'),
    source: input.source, created: now, updated: now,
    why: demote(input.why ?? ''), change: demote(input.text ?? ''), notes: '',
    history: [{ ts: now, status: 'suggested', by: input.by ?? input.source }],
    extra: {},
  };
}

function pick<T extends string>(list: readonly T[], value: string | undefined, fallback: T): T {
  const v = (value ?? '').trim().toLowerCase();
  return (list as readonly string[]).includes(v) ? (v as T) : fallback;
}

function guessKind(text: string): Kind {
  if (/\bpanel\b|\bview\b|\bscreen\b|\bui\b/i.test(text)) return 'panel';
  if (/\bmodule\b|\baction\b/i.test(text)) return 'module';
  return 'improvement';
}

export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** headings in free text become level 3, so they stay inside their section of the file */
const demote = (s: string) => s.trim().replace(/^#{1,2} /gm, '### ');

/** normalised title, to recognise the same idea again */
export const titleKey = (s: string) => s.toLowerCase().replace(/[`'"“”]/g, '').replace(/[^a-z0-9äöüß]+/g, ' ').trim();

// ───────── file format ─────────

const HEADER_KEYS = ['id', 'title', 'status', 'kind', 'size', 'source', 'created', 'updated', 'provider', 'session', 'mandate', 'branch', 'worktree', 'base', 'attempt', 'merged', 'outcome'] as const;
const REVIEW_FENCE = 'json atlas-review';

const iso = (ms: number) => new Date(ms).toISOString();
const fromIso = (s: string | undefined, fallback: number) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : fallback;
};

export function serialize(p: Proposal): string {
  const head: string[] = ['---'];
  const put = (k: string, v: string | number | undefined) => { if (v !== undefined && v !== '') head.push(`${k}: ${oneLine(String(v))}`); };
  put('id', p.id);
  put('title', p.title);
  put('status', p.status);
  put('kind', p.kind);
  put('size', p.size);
  put('source', p.source);
  put('created', iso(p.created));
  put('updated', iso(p.updated));
  put('provider', p.provider);
  put('session', p.session);
  put('mandate', p.mandate);
  put('branch', p.branch);
  put('worktree', p.worktree);
  put('base', p.base);
  put('attempt', p.attempt);
  put('merged', p.merged);
  put('outcome', p.outcome);
  for (const [k, v] of Object.entries(p.extra)) put(k, v);
  head.push('---', '');

  const body: string[] = [`# ${p.title}`, '', '## Why', '', p.why || '_Not given._', '', '## What it changes', '', p.change || '_Not given._', ''];
  if (p.notes.trim()) body.push(p.notes.trim(), '');
  if (p.review) body.push('## Review', '', reviewText(p.review), '', '```' + REVIEW_FENCE, JSON.stringify(p.review, null, 1), '```', '');
  body.push('## History', '');
  for (const h of p.history) body.push(`- ${iso(h.ts)} ${h.status} (${h.by})${h.note ? `: ${h.note}` : ''}`);
  return head.join('\n') + '\n' + body.join('\n') + '\n';
}

/** Parse a proposal file. Throws with a plain message when the header is missing or has no id/title. */
export function parse(text: string, fallbackId?: string): Proposal {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  if (!m) throw new TransitionError('the file does not start with a header between --- lines');
  const header: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    header[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  const id = header.id || fallbackId || '';
  if (!id) throw new TransitionError('the header has no id');
  const sections = splitSections(src.slice(m[0].length));
  const title = header.title || sections.title || '';
  if (!title) throw new TransitionError('the header has no title');
  const now = Date.now();
  const created = fromIso(header.created, now);
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(header)) if (!(HEADER_KEYS as readonly string[]).includes(k)) extra[k] = v;
  const status = (STATUSES as readonly string[]).includes(header.status) ? (header.status as Status) : 'suggested';
  const p: Proposal = {
    id, title, status,
    kind: pick(KINDS, header.kind, 'improvement'),
    size: pick(SIZES, header.size, 'unknown'),
    source: header.source === 'core' || header.source === 'model' ? header.source : 'owner',
    created, updated: fromIso(header.updated, created),
    why: clean(sections.why), change: clean(sections.change), notes: sections.notes.trim(),
    provider: header.provider || undefined, session: header.session || undefined, mandate: header.mandate || undefined,
    branch: header.branch || undefined, worktree: header.worktree || undefined, base: header.base || undefined,
    attempt: header.attempt ? Number(header.attempt) || undefined : undefined,
    merged: header.merged || undefined, outcome: header.outcome || undefined,
    review: sections.review, history: sections.history, extra,
  };
  if (!p.history.length) p.history.push({ ts: created, status: p.status, by: p.source });
  return p;
}

const clean = (s: string) => (s.trim() === '_Not given._' ? '' : s.trim());

function splitSections(body: string): { title?: string; why: string; change: string; notes: string; review?: Review; history: Proposal['history'] } {
  const out: ReturnType<typeof splitSections> = { why: '', change: '', notes: '', history: [] };
  const lines = body.split('\n');
  let current: string | null = null;
  const buf = new Map<string, string[]>();
  const notes: string[] = [];
  for (const line of lines) {
    const h1 = /^# (.+)$/.exec(line);
    if (h1 && !current && !out.title) { out.title = h1[1].trim(); continue; }
    const h2 = /^## (.+)$/.exec(line);
    if (h2) {
      const name = h2[1].trim().toLowerCase();
      current = name === 'why' ? 'why' : name === 'what it changes' || name === 'change' ? 'change' : name === 'review' ? 'review' : name === 'history' ? 'history' : 'notes';
      if (current === 'notes') notes.push(line);
      continue;
    }
    if (current === 'notes') notes.push(line);
    else if (current) { if (!buf.has(current)) buf.set(current, []); buf.get(current)!.push(line); }
  }
  out.why = (buf.get('why') ?? []).join('\n');
  out.change = (buf.get('change') ?? []).join('\n');
  out.notes = notes.join('\n');
  const review = (buf.get('review') ?? []).join('\n');
  const fence = new RegExp('```' + REVIEW_FENCE.replace(' ', '\\s+') + '\\n([\\s\\S]*?)\\n```').exec(review);
  if (fence) { try { out.review = JSON.parse(fence[1]) as Review; } catch { /* a broken block is dropped; the next check run writes it again */ } }
  for (const line of buf.get('history') ?? []) {
    const h = /^- (\S+) (\w+) \(([^)]*)\)(?:: (.*))?$/.exec(line.trim());
    if (!h || !(STATUSES as readonly string[]).includes(h[2])) continue;
    out.history.push({ ts: fromIso(h[1], 0), status: h[2] as Status, by: h[3], ...(h[4] ? { note: h[4] } : {}) });
  }
  return out;
}

/** The review as plain Markdown, above its data block, for people reading the file. */
export function reviewText(r: Review): string {
  const lines: string[] = [];
  lines.push(`Branch \`${r.branch}\` (${r.base.slice(0, 10)}..${r.head.slice(0, 10)}), checked ${iso(r.at)}: ${r.passed ? 'all checks passed' : 'checks failed'}.`);
  if (r.note) lines.push('', r.note);
  lines.push('', '| Check | Result |', '|---|---|');
  for (const c of r.checks) lines.push(`| ${c.name} | ${c.level}: ${c.summary.replace(/\|/g, '/')} |`);
  lines.push('', '| File | Change | + | − |', '|---|---|---:|---:|');
  for (const f of r.files) lines.push(`| ${f.file} | ${f.status} | ${f.added} | ${f.deleted} |`);
  if (!r.files.length) lines.push('| (no changes) | | | |');
  if (r.agent.summary) lines.push('', `Agent (${r.agent.state}): ${oneLine(r.agent.summary).slice(0, 600)}`);
  return lines.join('\n');
}

/** what the panel and Atlas get */
export function toPublic(p: Proposal) {
  return {
    id: p.id, title: p.title, status: p.status, statusLabel: STATUS_LABEL[p.status], kind: p.kind, size: p.size, source: p.source,
    created: p.created, updated: p.updated, why: p.why, change: p.change, notes: p.notes || null,
    provider: p.provider ?? null, session: p.session ?? null, mandate: p.mandate ?? null, branch: p.branch ?? null,
    worktree: p.worktree ?? null, base: p.base ?? null, attempt: p.attempt ?? 0, merged: p.merged ?? null, outcome: p.outcome ?? null,
    review: p.review ?? null, history: p.history,
  };
}
