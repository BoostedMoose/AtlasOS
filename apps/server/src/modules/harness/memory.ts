// Atlas memory: one short Markdown page of claims with an origin, confirmed by the owner.
// memory/atlas.md holds the confirmed entries, memory/suggested.md what background jobs propose.
// Each entry is one list line with its origin in a trailing HTML comment, so the file stays readable
// and can be edited by hand.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join, parse as parsePath, resolve } from 'node:path';
import { ActionError } from '../../kernel/actions.ts';

export type Section = 'owner' | 'machine' | 'projects';
export const SECTIONS: { id: Section; title: string }[] = [
  { id: 'owner', title: 'Owner' },
  { id: 'machine', title: 'Machine' },
  { id: 'projects', title: 'Projects' },
];

export interface Entry {
  id: string;
  section: Section;
  text: string;
  /** when the claim was made (ms) */
  date: number;
  /** session the claim came from */
  task?: string;
  /** project thing id the entry is about */
  project?: string;
  /** files the claim refers to: relative to the project, or absolute */
  files: string[];
  /** for suggestions: id of the entry it would replace */
  replaces?: string;
}

export interface EntryView extends Entry {
  status: 'active' | 'suggested' | 'check';
  /** files changed since the entry was written */
  changed?: string[];
  /** status check: why, in a few words */
  why?: string;
}

const HEADER = `# Atlas memory

<!-- Orientation for agents, kept small and confirmed by the owner. One claim per line; the comment after
     each line records its origin (date, task, files). Edit by hand or through AtlasOS. -->
`;
const SUGGESTED_HEADER = `# Suggested memory entries

<!-- Proposed by AtlasOS after tasks. They become part of Atlas memory only when the owner confirms them. -->
`;

const enc = (s: string) => s.replace(/%/g, '%25').replace(/ /g, '%20').replace(/,/g, '%2C').replace(/-->/g, '--%3E');
const dec = (s: string) => decodeURIComponent(s);

function serialize(e: Entry): string {
  const meta = [
    `id=${e.id}`,
    `date=${new Date(e.date).toISOString()}`,
    e.task ? `task=${enc(e.task)}` : '',
    e.project ? `project=${enc(e.project)}` : '',
    e.files.length ? `files=${e.files.map(enc).join(',')}` : '',
    e.replaces ? `replaces=${e.replaces}` : '',
  ].filter(Boolean).join(' ');
  return `- ${e.text.replace(/\s*\n\s*/g, ' ').trim()} <!-- ${meta} -->`;
}

export function parse(text: string, fallbackDate: number): Entry[] {
  const out: Entry[] = [];
  let section: Section = 'owner';
  for (const raw of text.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(raw);
    if (h) {
      const t = h[1].toLowerCase();
      section = t.startsWith('machine') ? 'machine' : t.startsWith('project') ? 'projects' : 'owner';
      continue;
    }
    const m = /^\s*[-*]\s+(.*?)\s*(?:<!--\s*(.*?)\s*-->)?\s*$/.exec(raw);
    if (!m || !m[1]) continue;
    const meta: Record<string, string> = {};
    for (const kv of (m[2] ?? '').split(/\s+/)) {
      const i = kv.indexOf('=');
      if (i > 0) meta[kv.slice(0, i)] = kv.slice(i + 1);
    }
    const date = meta.date ? Date.parse(meta.date) : NaN;
    out.push({
      id: meta.id || 'h-' + createHash('sha1').update(section + m[1]).digest('hex').slice(0, 8),
      section, text: m[1],
      date: Number.isFinite(date) ? date : fallbackDate,
      task: meta.task ? dec(meta.task) : undefined,
      project: meta.project ? dec(meta.project) : undefined,
      files: meta.files ? meta.files.split(',').filter(Boolean).map(dec) : [],
      replaces: meta.replaces || undefined,
    });
  }
  return out;
}

export function render(entries: Entry[], header = HEADER): string {
  const parts = [header];
  for (const s of SECTIONS) {
    const list = entries.filter((e) => e.section === s.id);
    parts.push(`## ${s.title}\n`);
    if (list.length) parts.push(list.map(serialize).join('\n') + '\n');
  }
  return parts.join('\n');
}

/** Folders and files a claim names in its text that are not there (any more). Only paths on the drive of the home folder
 *  count: another drive may be a share that is off right now, and asking it could take long. */
export function lostPaths(text: string): string[] {
  const found = text.match(process.platform === 'win32' ? /\b[A-Za-z]:[\\/][^\s"'`<>|*?;,()]+/g : /(?<![\w.:/~])\/[^\s"'`<>|*?;,()]+/g) ?? [];
  const home = parsePath(homedir()).root.toLowerCase();
  return [...new Set(found.map((p) => p.replace(/[.:]+$/, '')))].filter((p) => {
    // one part is as likely a web path ("/settings") as a folder
    if (parsePath(resolve(p)).root.toLowerCase() !== home || p.split(/[\\/]/).filter(Boolean).length < 3) return false;
    return !existsSync(p);
  });
}

export interface MemoryOptions {
  dir: string;
  limit: () => number;
  /** folder of a project thing, to check an entry's files */
  projectPath: (project: string) => string | undefined;
  /** the project is known to be gone (not just out of reach) */
  projectGone?: (project: string) => boolean;
  now?: () => number;
}

export class MemoryStore {
  private o: MemoryOptions;
  private now: () => number;
  readonly file: string;
  readonly suggestedFile: string;

  constructor(o: MemoryOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.file = join(o.dir, 'atlas.md');
    this.suggestedFile = join(o.dir, 'suggested.md');
    mkdirSync(o.dir, { recursive: true });
    if (!existsSync(this.file)) writeFileSync(this.file, render([]));
  }

  private read(file: string): Entry[] {
    if (!existsSync(file)) return [];
    const st = statSync(file);
    return parse(readFileSync(file, 'utf8'), st.mtimeMs);
  }

  entries() { return this.read(this.file); }
  suggestions() { return this.read(this.suggestedFile); }

  /** size of the memory file as it would be written */
  size(entries = this.entries()) { return render(entries).length; }

  private writeActive(entries: Entry[]) {
    const text = render(entries);
    const limit = this.o.limit();
    if (text.length > limit) {
      throw new ActionError(`Atlas memory would hold ${text.length} characters, over its limit of ${limit} (limits.memoryChars). Something has to leave first: dismiss or shorten an entry.`);
    }
    writeFileSync(this.file, text);
  }

  private writeSuggested(entries: Entry[]) {
    writeFileSync(this.suggestedFile, render(entries, SUGGESTED_HEADER));
  }

  /** files of an entry that changed after it was written */
  changed(e: Entry): string[] {
    const base = e.project ? this.o.projectPath(e.project) : undefined;
    const out: string[] = [];
    for (const f of e.files) {
      const p = isAbsolute(f) ? f : base ? join(base, f) : undefined;
      if (!p) continue;
      try {
        if (statSync(p).mtimeMs > e.date + 1000) out.push(f);
      } catch {
        out.push(f); // gone counts as changed
      }
    }
    return out;
  }

  list(): EntryView[] {
    const active = this.entries().map((e): EntryView => {
      const changed = this.changed(e);
      const lost = lostPaths(e.text);
      const why = [
        ...(e.project && this.o.projectGone?.(e.project) ? ['its project is gone'] : []),
        ...(lost.length ? [`${lost.join(', ')} ${lost.length > 1 ? 'do' : 'does'} not exist`] : []),
        ...(changed.length ? [`${changed.join(', ')} changed since`] : []),
      ].join('; ');
      return { ...e, status: why ? 'check' : 'active', changed: changed.length ? changed : undefined, ...(why ? { why } : {}) };
    });
    const suggested = this.suggestions().map((e): EntryView => ({ ...e, status: 'suggested' }));
    return [...active, ...suggested];
  }

  propose(input: Omit<Entry, 'id' | 'date'>[]): Entry[] {
    const current = this.suggestions();
    const added: Entry[] = [];
    for (const p of input) {
      const text = p.text.replace(/\s+/g, ' ').trim();
      if (!text || current.some((c) => c.text === text) || this.entries().some((c) => c.text === text)) continue;
      const e: Entry = { ...p, text, id: 'm-' + randomUUID().slice(0, 8), date: this.now() };
      current.push(e);
      added.push(e);
    }
    if (added.length) this.writeSuggested(current);
    return added;
  }

  /** A confirmed suggestion joins memory; it replaces the entry it names (a new fact replaces the old one).
   *  An entry marked to check that the owner confirms is a claim of today. */
  confirm(id: string): Entry {
    const sugg = this.suggestions();
    const s = sugg.find((e) => e.id === id);
    const known = s ? undefined : this.entries().find((e) => e.id === id);
    if (known) return this.edit(id, known.text);
    if (!s) throw new ActionError(`There is no suggested memory entry ${id}.`);
    const entries = this.entries();
    const next = entries.filter((e) => e.id !== s.replaces);
    const confirmed: Entry = { ...s, replaces: undefined, date: this.now() };
    next.push(confirmed);
    this.writeActive(next);
    this.writeSuggested(sugg.filter((e) => e.id !== id));
    return confirmed;
  }

  dismiss(id: string): 'suggested' | 'active' {
    const sugg = this.suggestions();
    if (sugg.some((e) => e.id === id)) { this.writeSuggested(sugg.filter((e) => e.id !== id)); return 'suggested'; }
    const entries = this.entries();
    if (!entries.some((e) => e.id === id)) throw new ActionError(`There is no memory entry ${id}.`);
    writeFileSync(this.file, render(entries.filter((e) => e.id !== id)));
    return 'active';
  }

  /** Editing an entry makes it the owner's current claim: its date becomes now. */
  edit(id: string, text: string): Entry {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) throw new ActionError('An entry cannot be empty; dismiss it instead.');
    const sugg = this.suggestions();
    const si = sugg.findIndex((e) => e.id === id);
    if (si >= 0) { sugg[si] = { ...sugg[si], text: clean }; this.writeSuggested(sugg); return sugg[si]; }
    const entries = this.entries();
    const i = entries.findIndex((e) => e.id === id);
    if (i < 0) throw new ActionError(`There is no memory entry ${id}.`);
    entries[i] = { ...entries[i], text: clean, date: this.now() };
    this.writeActive(entries);
    return entries[i];
  }

  /** What agents see in the start context: claims with their age, "to check" where files changed. */
  forAgents(projectName: (id: string) => string | undefined): string {
    const list = this.list().filter((e) => e.status !== 'suggested');
    if (!list.length) return '';
    const parts: string[] = [];
    for (const s of SECTIONS) {
      const l = list.filter((e) => e.section === s.id);
      if (!l.length) continue;
      parts.push(`### ${s.title}`);
      for (const e of l) {
        const proj = e.project ? projectName(e.project) : undefined;
        const note = e.status === 'check' ? `; to check: ${e.why}` : '';
        parts.push(`- ${proj && s.id === 'projects' && !e.text.toLowerCase().includes(proj.toLowerCase()) ? `${proj}: ` : ''}${e.text} (as of ${new Date(e.date).toISOString().slice(0, 10)}${note})`);
      }
    }
    return parts.join('\n');
  }
}
