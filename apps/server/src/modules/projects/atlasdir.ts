// The optional `.atlas/` folder of a project: atlas.json (areas, links, decisions), briefing sections and sheets.
// Files are the truth; everything here reads and writes them directly.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { Json, Sheet } from '@atlas/protocol';
import { withTimeout } from './util.ts';

export const ATLAS_DIR = '.atlas';

export interface AtlasArea {
  id?: string;
  name: string;
  path?: string;
  paths?: string[];
  summary?: string;
}

export interface AtlasLink {
  /** thing id inside this project; default: the project itself */
  from?: string;
  /** project name or slug, or a thing id such as app:comfyui */
  to: string;
  kind?: string;
  note?: string;
}

/** how agents start in this project when whoever starts them does not say */
export interface AtlasAgent {
  provider?: 'claude' | 'codex' | 'local';
  model?: string;
  effort?: string;
  /** the owner's standing instructions for every agent in this project; go into the start context */
  instructions?: string;
}

const PROVIDERS = ['claude', 'codex', 'local'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** `.atlas/atlas.json`. Keys this module does not use (metrics, apps, commands) are kept as they are. */
export interface AtlasFile {
  name?: string;
  /** further names the project goes by, e.g. "AtlasOS" for the folder spatialos */
  aliases?: string[];
  agent?: AtlasAgent;
  summary?: string;
  areas?: AtlasArea[];
  links?: AtlasLink[];
  /** relations the owner dismissed; found and suggested ones matching these are not shown */
  dismissed?: AtlasLink[];
  [key: string]: unknown;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

async function readMaybe(file: string, timeoutMs?: number): Promise<string | null> {
  try {
    const p = readFile(file, 'utf8');
    return await (timeoutMs ? withTimeout(p, timeoutMs, `reading ${file}`) : p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** Write through a temporary file so a reader never sees half a file. */
export async function writeAtomic(file: string, text: string) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, text, 'utf8');
  try {
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

// ── atlas.json ──

export function atlasFilePath(project: string) {
  return join(project, ATLAS_DIR, 'atlas.json');
}

export function cleanAtlasFile(raw: unknown): { data: AtlasFile; problems: string[] } {
  const problems: string[] = [];
  if (!isObj(raw)) return { data: {}, problems: ['atlas.json must contain one JSON object'] };
  const data: AtlasFile = { ...raw };
  const list = <T>(key: string, check: (v: Record<string, unknown>) => T | null): T[] | undefined => {
    const v = raw[key];
    if (v === undefined) return undefined;
    if (!Array.isArray(v)) { problems.push(`"${key}" must be a list`); return undefined; }
    const out: T[] = [];
    v.forEach((item, i) => {
      const ok = isObj(item) ? check(item) : null;
      if (ok) out.push(ok);
      else problems.push(`"${key}" entry ${i + 1} is not understood`);
    });
    return out;
  };
  data.areas = list<AtlasArea>('areas', (a) => {
    const paths = Array.isArray(a.paths) ? a.paths.filter((p): p is string => typeof p === 'string') : [];
    if (typeof a.path === 'string') paths.unshift(a.path);
    const name = typeof a.name === 'string' && a.name ? a.name : paths[0];
    if (!name) return null;
    return { name, paths: paths.length ? paths : [name], ...(typeof a.id === 'string' ? { id: a.id } : {}), ...(typeof a.summary === 'string' ? { summary: a.summary } : {}) };
  });
  const link = (l: Record<string, unknown>): AtlasLink | null =>
    typeof l.to === 'string' && l.to
      ? { to: l.to, ...(typeof l.from === 'string' ? { from: l.from } : {}), ...(typeof l.kind === 'string' ? { kind: l.kind } : {}), ...(typeof l.note === 'string' ? { note: l.note } : {}) }
      : null;
  data.links = list('links', link);
  data.dismissed = list('dismissed', link);
  if (raw.aliases !== undefined) {
    const v = raw.aliases;
    const ok = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : [];
    if (!Array.isArray(v) || ok.length !== v.length) problems.push('"aliases" must be a list of names');
    data.aliases = ok.length ? [...new Set(ok)] : undefined;
  }
  if (raw.agent !== undefined) data.agent = cleanAgent(raw.agent, problems);
  for (const k of ['areas', 'links', 'dismissed', 'aliases', 'agent'] as const) if (data[k] === undefined) delete data[k];
  return { data, problems };
}

function cleanAgent(v: unknown, problems: string[]): AtlasAgent | undefined {
  if (!isObj(v)) { problems.push('"agent" must be an object: { provider?, model?, effort?, instructions? }'); return undefined; }
  const out: AtlasAgent = {};
  const text = (k: 'model' | 'instructions') => {
    const x = v[k];
    if (x === undefined) return;
    if (typeof x === 'string' && x.trim()) out[k] = x.trim();
    else problems.push(`"agent.${k}" must be text`);
  };
  if (v.provider !== undefined && v.provider !== 'auto') {
    if (PROVIDERS.includes(String(v.provider))) out.provider = v.provider as AtlasAgent['provider'];
    else problems.push(`"agent.provider" must be one of: ${PROVIDERS.join(', ')}`);
  }
  text('model');
  if (v.effort !== undefined) {
    if (EFFORTS.includes(String(v.effort))) out.effort = String(v.effort);
    else problems.push(`"agent.effort" must be one of: ${EFFORTS.join(', ')}`);
  }
  text('instructions');
  return Object.keys(out).length ? out : undefined;
}

export async function readAtlasFile(project: string, timeoutMs?: number): Promise<{ exists: boolean; data: AtlasFile; problems: string[] }> {
  const text = await readMaybe(atlasFilePath(project), timeoutMs).catch(() => null);
  if (text === null) return { exists: false, data: {}, problems: [] };
  try {
    return { exists: true, ...cleanAtlasFile(JSON.parse(text.replace(/^\uFEFF/, ''))) };
  } catch (e) {
    return { exists: true, data: {}, problems: [`atlas.json is not valid JSON (${(e as Error).message})`] };
  }
}

/** Read, change and write atlas.json, keeping every key this module does not know. */
export async function updateAtlasFile(project: string, change: (data: Record<string, unknown>) => void) {
  const file = atlasFilePath(project);
  const text = await readMaybe(file);
  let data: Record<string, unknown> = {};
  if (text !== null) {
    try {
      const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
      if (isObj(parsed)) data = parsed;
      else throw new Error('not an object');
    } catch {
      throw new Error(`${file} is not valid JSON; fix or remove it first, so nothing in it is lost.`);
    }
  }
  change(data);
  await writeAtomic(file, JSON.stringify(data, null, 2) + '\n');
}

// ── front matter ──

export function parseFrontMatter(text: string): { meta: Record<string, string>; body: string } {
  const t = text.replace(/^\uFEFF/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(t);
  if (!m) return { meta: {}, body: t };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (kv) meta[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, '');
  }
  return { meta, body: t.slice(m[0].length).replace(/^\r?\n/, '') };
}

const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

export function formatWithHeader(body: string, meta: Record<string, string>): string {
  const head = Object.entries(meta).filter(([, v]) => v).map(([k, v]) => `${k}: ${oneLine(v)}`).join('\n');
  return `---\n${head}\n---\n\n${body.replace(/\s+$/, '')}\n`;
}

function timeOf(meta: Record<string, string>, fallback: number): number {
  const v = meta.updated ?? meta.time ?? meta.date;
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : fallback;
}

// ── briefing ──

export const SECTION_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/;

export interface BriefingSectionData {
  text: string;
  author: string | null;
  updatedAt: number;
}

export const briefingDir = (project: string) => join(project, ATLAS_DIR, 'briefing');
export const briefingFile = (project: string, section: string) => join(briefingDir(project), `${section}.md`);

export function parseBriefing(text: string, mtime: number): BriefingSectionData {
  const { meta, body } = parseFrontMatter(text);
  return { text: body.replace(/\s+$/, ''), author: meta.author || null, updatedAt: timeOf(meta, mtime) };
}

export async function readBriefing(project: string, section?: string, timeoutMs?: number): Promise<Record<string, BriefingSectionData>> {
  const dir = briefingDir(project);
  let names: string[];
  try {
    names = section ? [`${section}.md`] : (await (timeoutMs ? withTimeout(readdir(dir), timeoutMs, 'listing briefing') : readdir(dir))).filter((n) => n.endsWith('.md'));
  } catch {
    return {};
  }
  const out: Record<string, BriefingSectionData> = {};
  for (const name of names.sort()) {
    const file = join(dir, name);
    try {
      const [text, s] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
      out[basename(name, '.md')] = parseBriefing(text, Math.round(s.mtimeMs));
    } catch { /* gone meanwhile or not readable */ }
  }
  return out;
}

export class LimitError extends Error {}

/** Write one section with its header; an empty text removes the section. Returns the file written (or removed). */
export async function writeBriefing(project: string, section: string, text: string, author: string, limit: number, now = Date.now()): Promise<string> {
  if (!SECTION_RE.test(section)) throw new LimitError(`"${section}" is not a section name. Use lower-case letters, digits and dashes, e.g. state, todos, decisions.`);
  const body = text.replace(/\s+$/, '');
  if (body.length > limit) {
    throw new LimitError(`The section "${section}" is ${body.length} characters long; the limit is ${limit}. Shorten it (keep what is current, drop what is done) and write it again.`);
  }
  const file = briefingFile(project, section);
  if (!body.trim()) {
    await rm(file, { force: true });
    return file;
  }
  await writeAtomic(file, formatWithHeader(body, { author, updated: new Date(now).toISOString() }));
  return file;
}

// ── sheets ──

export const BASE_TEMPLATES = ['notes', 'table', 'timeline', 'flowchart', 'block', 'structure', 'chart', 'decision'];
export const SHEET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const MAX_SHEET_BYTES = 1024 * 1024;

export const sheetsDir = (project: string) => join(project, ATLAS_DIR, 'sheets');

/** Templates: the built-in ones plus every `harness/sheets/<name>.schema.json`. */
export async function templates(harnessSheets: string): Promise<string[]> {
  try {
    const extra = (await readdir(harnessSheets)).filter((n) => n.endsWith('.schema.json')).map((n) => n.slice(0, -'.schema.json'.length));
    return [...new Set([...BASE_TEMPLATES, ...extra])];
  } catch {
    return BASE_TEMPLATES;
  }
}

/** Check the envelope only; content belongs to the template's schema. Returns the sheet or a plain problem. */
export function checkSheet(raw: unknown, opts: { id: string; thing: string; templates: string[]; mtime: number }): { sheet?: Sheet; problem?: string } {
  if (!isObj(raw)) return { problem: 'a sheet must be one JSON object' };
  if (!SHEET_ID_RE.test(opts.id)) return { problem: `"${opts.id}" is not a sheet id; use letters, digits, dots and dashes` };
  const template = raw.template;
  if (typeof template !== 'string' || !opts.templates.includes(template)) {
    return { problem: `"template" must be one of: ${opts.templates.join(', ')}` };
  }
  if (typeof raw.title !== 'string' || !raw.title.trim()) return { problem: '"title" is missing' };
  if (raw.title.length > 200) return { problem: '"title" is longer than 200 characters' };
  if (raw.content === undefined) return { problem: '"content" is missing' };
  if (raw.thing !== undefined && typeof raw.thing !== 'string') return { problem: '"thing" must be a thing id such as project:vinet-arm' };
  if (raw.author !== undefined && typeof raw.author !== 'string') return { problem: '"author" must be text' };
  const sheet: Sheet = {
    id: opts.id,
    template: template as Sheet['template'],
    title: raw.title.trim(),
    thing: (raw.thing as string) || opts.thing,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : opts.mtime,
    content: raw.content as Json,
  };
  if (raw.author) sheet.author = raw.author as string;
  const d = raw.decision;
  if (isObj(d) && typeof d.option === 'string') sheet.decision = { option: d.option, at: typeof d.at === 'number' ? d.at : opts.mtime, ...(typeof d.by === 'string' ? { by: d.by } : {}) };
  return { sheet };
}

/** A Markdown file under sheets/ is a notes sheet; its header may carry title, thing and author. */
export function markdownSheet(text: string, opts: { id: string; thing: string; mtime: number }): Sheet {
  const { meta, body } = parseFrontMatter(text);
  const heading = /^#\s+(.+)$/m.exec(body);
  return {
    id: opts.id,
    template: 'notes',
    title: meta.title || heading?.[1].trim() || opts.id,
    thing: meta.thing || opts.thing,
    ...(meta.author ? { author: meta.author } : {}),
    updatedAt: timeOf(meta, opts.mtime),
    content: body,
  };
}

export interface SheetFile {
  sheet?: Sheet;
  problem?: string;
  file: string;
}

export async function readSheetFile(file: string, opts: { thing: string; templates: string[]; timeoutMs?: number }): Promise<SheetFile> {
  const ext = extname(file).toLowerCase();
  const id = basename(file, ext);
  try {
    const t = opts.timeoutMs;
    const s = await (t ? withTimeout(stat(file), t, 'reading sheet') : stat(file));
    if (s.size > MAX_SHEET_BYTES) return { file, problem: `the file is larger than ${MAX_SHEET_BYTES / 1024} KB` };
    const text = await (t ? withTimeout(readFile(file, 'utf8'), t, 'reading sheet') : readFile(file, 'utf8'));
    const mtime = Math.round(s.mtimeMs);
    if (ext === '.md') return { file, sheet: markdownSheet(text, { id, thing: opts.thing, mtime }) };
    let raw: unknown;
    try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { return { file, problem: `not valid JSON (${(e as Error).message})` }; }
    return { file, ...checkSheet(raw, { id, thing: opts.thing, templates: opts.templates, mtime }) };
  } catch (e) {
    return { file, problem: (e as Error).message };
  }
}

export const isSheetFile = (name: string) => /\.(json|md)$/i.test(name) && !name.endsWith('.tmp');

export async function readSheets(project: string, opts: { thing: string; templates: string[]; timeoutMs?: number }): Promise<SheetFile[]> {
  let names: string[];
  try {
    const p = readdir(sheetsDir(project));
    names = (await (opts.timeoutMs ? withTimeout(p, opts.timeoutMs, 'listing sheets') : p)).filter(isSheetFile);
  } catch {
    return [];
  }
  return Promise.all(names.sort().map((n) => readSheetFile(join(sheetsDir(project), n), opts)));
}

/** The JSON written for a sheet: the envelope fields first, then content. */
export function sheetJson(sheet: Sheet): string {
  const { id, template, title, thing, author, updatedAt, decision, content } = sheet;
  return JSON.stringify({ id, template, title, thing, ...(author ? { author } : {}), updatedAt, ...(decision ? { decision } : {}), content }, null, 2) + '\n';
}
