// Suggestions by the local model, in the background: a one-line summary per project, a better split into areas
// where the folder names say little, and likely relations a file scan cannot see. One request at a time, only
// while the model is idle, a few projects per hour, and a project again only when what the model sees of it changed.
// Everything waits for the owner: relations as `suggested`/`pending`, summary and areas in one attention item per batch.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { AtlasEvent, Json, Thing } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import { newId } from '../../kernel/store.ts';
import { areasNeeded, blurbOf, buildPrompt, fingerprint, SYSTEM } from './prompt.ts';
import type { CatalogueEntry, ProjectInput, TopDir } from './prompt.ts';
import { parseAnswer } from './parse.ts';
import type { Answer, AreaSuggestion } from './parse.ts';
import { localProjects } from './observed.ts';

const SOURCE = 'insight';
const MINUTE = 60_000;
/** Nothing else used the model for this long: it counts as idle. */
export const IDLE_MS = 5 * MINUTE;
/** At most this many projects per hour: each takes a minute of the GPU, and the owner's own work comes first. */
export const MAX_PER_HOUR = 3;
/** A project whose files changed is looked at again at most this often, so busy projects do not take every slot. */
export const REANALYSE_MIN_MS = 12 * 60 * MINUTE;
/** After the model gave no answer, leave it alone this long (it may have crashed or be loading). */
export const MODEL_BACKOFF_MS = 15 * MINUTE;
/** The background loop looks for work this often. */
export const TICK_MS = MINUTE;
/** The answer: summary, a few areas and relations fit easily; more would be rambling. */
const MAX_TOKENS = 900;
/** How long `insight.run` waits for the model server to finish other work before giving up. */
const BUSY_WAIT_MS = 90_000;
const FS_TIMEOUT_MS = 5000;
const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'target', '__pycache__', 'venv', '.venv', 'env', 'bin', 'obj', 'coverage', '.git', '.next', '.cache']);

const KIND_LABEL: Record<string, string> = {
  tests: 'tests', uses: 'uses', depends: 'depends on', hardware: 'same hardware as', protocol: 'same protocol as', related: 'related to',
};
const SYMMETRIC = new Set(['hardware', 'protocol', 'related']);

const timeout = <T>(p: Promise<T>, ms = FS_TIMEOUT_MS): Promise<T> =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timed out')), ms).unref())]);

async function readText(file: string, max: number): Promise<string> {
  try {
    const text = await timeout(readFile(file, 'utf8'));
    return text.slice(0, max);
  } catch {
    return '';
  }
}

async function listDir(dir: string): Promise<{ name: string; dir: boolean }[]> {
  try {
    const entries = await timeout(readdir(dir, { withFileTypes: true }));
    return entries.filter((e) => !e.name.startsWith('.') && !SKIP.has(e.name)).map((e) => ({ name: e.name, dir: e.isDirectory() })).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** Files below a folder, counted up to a limit (for projects whose areas are declared, so no found counts exist). */
async function countFiles(dir: string, limit = 3000, depth = 6): Promise<number> {
  let n = 0;
  const walk = async (d: string, level: number) => {
    if (n >= limit || level > depth) return;
    for (const e of await listDir(d)) {
      if (n >= limit) return;
      if (e.dir) await walk(join(d, e.name), level + 1);
      else n++;
    }
  };
  await walk(dir, 0);
  return n;
}

const stripFrontMatter = (t: string) => t.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/, '').trim();

interface Gathered extends ProjectInput {
  paths: Set<string>;
  atlas: { summary?: string; areas: boolean };
}

export interface RunResult {
  project: string;
  name: string;
  ok: boolean;
  seconds?: number;
  promptChars?: number;
  summary?: string | null;
  areas?: AreaSuggestion[] | null;
  relations?: { to: string; kind: string; why: string; status: string }[];
  dropped?: string[];
  batch?: string | null;
  unchanged?: boolean;
  error?: string;
}

interface SuggestionRow {
  id: string;
  batch: string;
  project: string;
  type: 'summary' | 'areas' | 'relation';
  payload: string;
  status: 'pending' | 'accepted' | 'dismissed' | 'superseded';
  rel_from: string | null;
  rel_to: string | null;
  rel_kind: string | null;
  created: number;
}

export class Suggester {
  private ctx: ModuleContext;
  private lastActivity = 0;
  private backoffUntil = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private inFlight = 0;
  running: { project: string; since: number; by: string } | null = null;
  private blurbs = new Map<string, { mtime: number; blurb: string }>();

  constructor(ctx: ModuleContext) {
    this.ctx = ctx;
  }

  /** Something used the local model (Atlas, a local agent): the background waits until it has been quiet a while. */
  noteActivity(ts = Date.now()) {
    if (ts > this.lastActivity) this.lastActivity = ts;
  }

  // ── is the model free? ──

  /** The model server's own view: llama.cpp lists its slots, so work from other programs counts too. null: it does not say. */
  private async slotsBusy(): Promise<boolean | null> {
    const base = this.ctx.use('localModel')?.info?.().baseUrl;
    if (!base) return null;
    try {
      const res = await fetch(`${base.replace(/\/+$/, '')}/slots`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return null;
      const slots = (await res.json()) as { is_processing?: boolean; state?: number }[];
      if (!Array.isArray(slots)) return null;
      return slots.some((s) => s.is_processing === true || s.state === 1);
    } catch {
      return null;
    }
  }

  private async modelBusy(): Promise<boolean> {
    if (this.ctx.store.things.get('model:local')?.state === 'running') return true;
    return (await this.slotsBusy()) === true;
  }

  private modelReady(): { ok: boolean; reason?: string } {
    const lm = this.ctx.use('localModel');
    if (!lm) return { ok: false, reason: 'The local model module is not loaded.' };
    if (!lm.available()) return { ok: false, reason: lm.info?.().reason ?? 'The local model is not available.' };
    return { ok: true };
  }

  // ── what to look at ──

  private analysis(project: string) {
    return this.ctx.db.get<{ project: string; fingerprint: string | null; at: number | null; checked: number | null; attempt: number | null; seconds: number | null; summary: string | null; error: string | null; result: string | null }>(
      'SELECT * FROM insight_analysis WHERE project = ?', project);
  }

  /** Projects worth a look now, best first: never analysed, then the most recently active. */
  queue(now = Date.now()): { id: string; name: string; reason: string }[] {
    const out: { id: string; name: string; reason: string; rank: number }[] = [];
    for (const p of localProjects(this.ctx)) {
      const row = this.analysis(p.id);
      const activity = Number(p.attrs.lastActivity ?? 0) || 0;
      if (!row?.at) {
        if (row?.attempt && row.error && now - row.attempt < MODEL_BACKOFF_MS * 2) continue;
        out.push({ id: p.id, name: p.name, reason: 'not analysed yet', rank: 2e13 + activity });
        continue;
      }
      if (now - row.at < REANALYSE_MIN_MS) continue;
      if (activity <= Math.max(row.at, row.checked ?? 0)) continue;
      out.push({ id: p.id, name: p.name, reason: 'files changed since the last analysis', rank: activity });
    }
    return out.sort((a, b) => b.rank - a.rank).map(({ rank: _r, ...x }) => x);
  }

  private perHour(now = Date.now()) {
    return this.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM insight_analysis WHERE attempt > ?', now - 60 * MINUTE)?.n ?? 0;
  }

  // ── reading a project ──

  private async gather(project: Thing): Promise<Gathered> {
    const { store } = this.ctx;
    const path = this.ctx.use('projects')?.pathOf(project.id) ?? (typeof project.attrs.path === 'string' ? project.attrs.path : '');
    if (!path) throw new ActionError(`The folder of ${project.name} is not known.`);
    const top = await listDir(path);
    const areas = store.children(project.id).filter((t) => t.kind === 'area');
    const declared = areas.some((a) => a.origin === 'declared');
    const found = new Map(areas.filter((a) => a.origin === 'found').map((a) => [a.name, Number(a.attrs.files ?? 0)]));
    const dirs: TopDir[] = [];
    for (const e of top.filter((x) => x.dir)) {
      if (declared) dirs.push({ name: e.name, files: await countFiles(join(path, e.name)) });
      // without declared areas, the found ones are the top folders the scan walked (not ignored, not empty)
      else if (found.has(e.name)) dirs.push({ name: e.name, files: found.get(e.name)! });
    }
    dirs.sort((a, b) => b.files - a.files || a.name.localeCompare(b.name));
    const files = top.filter((x) => !x.dir).map((x) => x.name);
    const total = dirs.reduce((s, d) => s + d.files, 0);
    const inside: Record<string, string[]> = {};
    const paths = new Set<string>([...dirs.map((d) => d.name), ...files]);
    for (const d of dirs.slice(0, 3)) {
      if (!total || d.files / total < 0.25) continue;
      const list = await listDir(join(path, d.name));
      inside[d.name] = list.map((e) => (e.dir ? `${e.name}/` : e.name)).sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')) || a.localeCompare(b)).slice(0, 20);
      for (const e of list) paths.add(`${d.name}/${e.name}`);
    }
    const readmeName = files.find((f) => /^readme(\.(md|markdown|txt|rst))?$/i.test(f));
    let readme = readmeName ? await readText(join(path, readmeName), 8000) : '';
    if (!readme) {
      const pkg = await readText(join(path, 'package.json'), 20_000);
      try { readme = String(JSON.parse(pkg).description ?? ''); } catch { /* none */ }
      if (!readme) readme = /^\s*description\s*=\s*["'](.+?)["']/m.exec(await readText(join(path, 'pyproject.toml'), 20_000))?.[1] ?? '';
      // no README: the plan or the agents' instructions usually open with what the project is
      const other = files.find((f) => /^(plan|claude|agents)\.md$/i.test(f));
      if (!readme && other) readme = await readText(join(path, other), 8000);
    }
    const briefing = stripFrontMatter(await readText(join(path, '.atlas', 'briefing', 'state.md'), 4000));
    let atlas: Gathered['atlas'] = { areas: false };
    try {
      const data = JSON.parse((await readText(join(path, '.atlas', 'atlas.json'), 200_000)).replace(/^\uFEFF/, '') || '{}');
      atlas = { summary: typeof data.summary === 'string' ? data.summary : undefined, areas: Array.isArray(data.areas) && data.areas.length > 0 };
    } catch { /* no or broken atlas.json: the projects module reports it */ }

    const name = (id: string) => store.things.get(id)?.name ?? id.replace(/^[a-z]+:/, '');
    const known: string[] = [];
    for (const r of store.relations.values()) {
      if (r.status === 'dismissed' || r.origin === 'suggested' || r.kind === 'works_on') continue;
      if (r.from === project.id) known.push(`${KIND_LABEL[r.kind] ?? r.kind} ${name(r.to)}`);
      else if (r.to === project.id) known.push(`${name(r.from)} ${KIND_LABEL[r.kind] ?? r.kind} it`);
    }
    return {
      id: project.id, name: project.name, languages: Array.isArray(project.attrs.languages) ? project.attrs.languages.map(String) : [],
      remote: typeof project.attrs.remote === 'string' ? project.attrs.remote : undefined,
      dirs, files, inside, readme, briefing, known: [...new Set(known)], declaredAreas: declared || atlas.areas, paths, atlas,
    };
  }

  /** One line per other project: the model's summary if there is one, else the first sentence of its README. */
  private async catalogue(self: string): Promise<CatalogueEntry[]> {
    const out: CatalogueEntry[] = [];
    for (const p of this.ctx.store.byKind('project').sort((a, b) => a.name.localeCompare(b.name))) {
      if (p.id === self) continue;
      const row = this.analysis(p.id);
      let blurb = row?.summary ?? '';
      if (!blurb && typeof p.attrs.path === 'string' && p.state !== 'offline') {
        const cached = this.blurbs.get(p.id);
        try {
          const names = await listDir(p.attrs.path);
          const readme = names.find((e) => !e.dir && /^readme(\.(md|markdown|txt|rst))?$/i.test(e.name));
          if (readme) {
            const file = join(p.attrs.path, readme.name);
            const mtime = (await timeout(stat(file))).mtimeMs;
            if (cached?.mtime === mtime) blurb = cached.blurb;
            else {
              blurb = blurbOf(await readText(file, 4000));
              this.blurbs.set(p.id, { mtime, blurb });
            }
          }
        } catch { /* unreadable: name only */ }
      }
      if (!blurb && Array.isArray(p.attrs.languages) && p.attrs.languages.length) blurb = `(${p.attrs.languages.slice(0, 3).join(', ')})`;
      out.push({ name: p.name, blurb });
    }
    return out;
  }

  // ── running ──

  /** The background loop: one project if the model is idle and the hour's budget allows. */
  async tick(): Promise<RunResult | null> {
    if (this.running || this.inFlight) return null;
    const now = Date.now();
    if (now < this.backoffUntil) return null;
    if (!this.modelReady().ok) return null;
    if (this.perHour(now) >= MAX_PER_HOUR) return null;
    if (now - this.lastActivity < IDLE_MS) return null;
    if (await this.modelBusy()) { this.noteActivity(); return null; }
    for (const c of this.queue(now).slice(0, 5)) {
      const res = await this.enqueue(() => this.analyse(c.id, 'background', false));
      if (!res.unchanged) return res;
    }
    return null;
  }

  /** `insight.run`: now, past the idle wait and the hourly budget, but still one request at a time and never into a busy model. */
  async runNow(ref?: string): Promise<RunResult> {
    const ready = this.modelReady();
    if (!ready.ok) throw new ActionError(`${ready.reason} Suggestions need the local model; AtlasOS tries again by itself later.`);
    let id: string | undefined;
    if (ref) {
      id = this.ctx.use('projects')?.resolve(ref)?.id;
      if (!id) throw new ActionError(`Project "${ref}" was not found.`);
    } else {
      id = this.queue()[0]?.id ?? localProjects(this.ctx)[0]?.id;
      if (!id) throw new ActionError('There is no project to analyse.');
    }
    return this.enqueue(() => this.analyse(id!, 'owner', true));
  }

  private enqueue(job: () => Promise<RunResult>): Promise<RunResult> {
    this.inFlight++;
    const next = this.chain.then(job, job).finally(() => { this.inFlight--; });
    this.chain = next.catch(() => {});
    return next;
  }

  private async waitUntilFree(): Promise<boolean> {
    const until = Date.now() + BUSY_WAIT_MS;
    while (await this.modelBusy()) {
      if (Date.now() > until) return false;
      await new Promise((r) => setTimeout(r, 3000));
    }
    return true;
  }

  private async analyse(id: string, by: string, force: boolean): Promise<RunResult> {
    const { store, db } = this.ctx;
    const project = store.things.get(id);
    if (!project) return { project: id, name: id, ok: false, error: 'The project is gone.' };
    const result: RunResult = { project: id, name: project.name, ok: false };
    const input = await this.gather(project);
    const reason = areasNeeded(input);
    const fp = fingerprint(input, reason);
    const row = this.analysis(id);
    const now = Date.now();
    if (!force && row?.fingerprint === fp) {
      db.run('UPDATE insight_analysis SET checked = ? WHERE project = ?', now, id);
      return { ...result, ok: true, unchanged: true };
    }
    if (!(await this.waitUntilFree())) {
      if (force) throw new ActionError('The local model is busy with other work and did not finish within 90 seconds. Try again in a moment.');
      return { ...result, error: 'model busy' };
    }
    const lm = this.ctx.use('localModel');
    if (!lm?.available()) return { ...result, error: 'The local model is not available.' };

    let catalogue = await this.catalogue(id);
    let prompt = buildPrompt(input, catalogue, reason);
    const ctxTokens = lm.info?.().contextTokens ?? 8192;
    while (prompt.length / 3.5 > ctxTokens / 3 && catalogue.length > 10) {
      catalogue = catalogue.slice(0, Math.floor(catalogue.length / 2));
      prompt = buildPrompt(input, catalogue, reason);
    }
    this.running = { project: id, since: Date.now(), by };
    const t0 = Date.now();
    db.run(`INSERT INTO insight_analysis (project, attempt) VALUES (?, ?) ON CONFLICT (project) DO UPDATE SET attempt = excluded.attempt`, id, t0);
    let answer: string | null = null;
    try {
      answer = await lm.utility(prompt, { purpose: `Suggest areas and links for a project (${id})`, system: SYSTEM, maxTokens: MAX_TOKENS, json: true });
    } finally {
      this.running = null;
      this.noteActivity();
    }
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    result.seconds = seconds;
    result.promptChars = prompt.length + SYSTEM.length;
    if (answer === null) {
      this.backoffUntil = Date.now() + MODEL_BACKOFF_MS;
      db.run('UPDATE insight_analysis SET error = ? WHERE project = ?', 'the local model gave no answer', id);
      this.ctx.log.warn(`no answer from the local model for ${project.name} after ${seconds} s; trying again in ${MODEL_BACKOFF_MS / MINUTE} min`);
      return { ...result, error: 'The local model gave no answer (it may be down or overloaded). AtlasOS leaves it alone for 15 minutes.' };
    }
    const nameToId = new Map<string, string>();
    for (const p of store.byKind('project')) {
      nameToId.set(p.name.toLowerCase(), p.id);
      if (typeof p.attrs.slug === 'string') nameToId.set(p.attrs.slug.toLowerCase(), p.id);
    }
    const parsed = parseAnswer(answer, {
      self: id, name: project.name, wantAreas: !!reason,
      resolve: (n) => nameToId.get(n.toLowerCase()) ?? nameToId.get(n.toLowerCase().replace(/^project:/, '')) ?? (store.things.get(n)?.kind === 'project' ? n : undefined),
      pathExists: (p) => input.paths.has(p),
    });
    const batch = this.apply(project, parsed, input);
    db.run(`UPDATE insight_analysis SET fingerprint = ?, at = ?, checked = ?, seconds = ?, summary = ?, error = NULL, result = ? WHERE project = ?`,
      fp, Date.now(), Date.now(), seconds, parsed.summary, JSON.stringify({ raw: answer.slice(0, 4000), parsed, areasReason: reason, promptChars: result.promptChars }), id);
    this.ctx.log.info(`analysed ${project.name} in ${seconds} s (${by}): ${parsed.relations.length} relation(s), summary ${parsed.summary ? 'yes' : 'no'}, areas ${parsed.areas ? parsed.areas.length : 'no'}`);
    const rels = db.all<SuggestionRow>("SELECT * FROM insight_suggestion WHERE batch = ? AND type = 'relation'", batch ?? '');
    return {
      ...result, ok: true, summary: parsed.summary, areas: parsed.areas, dropped: parsed.dropped, batch,
      relations: parsed.relations.map((r) => {
        const [from, to] = r.reverse ? [r.to, id] : [id, r.to];
        const s = rels.find((x) => x.rel_kind === r.kind && ((x.rel_from === from && x.rel_to === to) || (x.rel_from === to && x.rel_to === from)));
        const skipped = this.hasKnownRelation(from, to) ? 'skipped: already found or declared' : this.decided(from, to, r.kind) ? 'skipped: the owner decided on it before' : 'skipped';
        return { to: store.things.get(r.to)?.name ?? r.to, kind: r.kind, why: r.why, status: s ? s.status : skipped };
      }),
    };
  }

  // ── turning an answer into suggestions ──

  private relationId(kind: string, from: string, to: string) {
    return `${kind}:${from}>${to}:suggested`;
  }

  private hasKnownRelation(a: string, b: string) {
    for (const r of this.ctx.store.relations.values()) {
      if (r.origin !== 'found' && r.origin !== 'declared') continue;
      if ((r.from === a && r.to === b) || (r.from === b && r.to === a)) return true;
    }
    return false;
  }

  private decided(from: string, to: string, kind: string) {
    const projects = this.ctx.use('projects');
    if (projects?.relationDecision(from, to, kind)) return true;
    if (SYMMETRIC.has(kind) && projects?.relationDecision(to, from, kind)) return true;
    return !!this.ctx.db.get(
      "SELECT 1 AS x FROM insight_suggestion WHERE type = 'relation' AND rel_kind = ? AND status IN ('dismissed', 'accepted') AND ((rel_from = ? AND rel_to = ?) OR (rel_from = ? AND rel_to = ?))",
      kind, from, to, to, from);
  }

  private showRelation(row: SuggestionRow, announce: boolean) {
    const p = JSON.parse(row.payload) as { why: string };
    const rel = this.ctx.store.relate({
      id: row.id, from: row.rel_from!, to: row.rel_to!, kind: row.rel_kind!, origin: 'suggested', status: 'pending', source: SOURCE,
      evidence: `local model: ${p.why}`, attrs: { label: KIND_LABEL[row.rel_kind!] ?? row.rel_kind!, batch: row.batch },
    });
    if (announce) {
      this.ctx.store.emit('relation.found', {
        thing: rel.from, to: rel.to, text: `${rel.kind} (suggested): ${p.why}`, data: { relation: rel.id, kind: rel.kind, origin: 'suggested' },
      });
    }
  }

  /** Record the suggestions of one analysis and put one attention item in front of the owner. Returns the batch id, or null if nothing is new. */
  private apply(project: Thing, a: Answer, input: Gathered): string | null {
    const { db, store } = this.ctx;
    const batch = newId('ib');
    const now = Date.now();
    const prior = db.all<SuggestionRow>("SELECT * FROM insight_suggestion WHERE project = ? AND status = 'pending'", project.id);
    const fresh: SuggestionRow[] = [];
    const keep = new Set<string>();

    const previously = (type: string, payload: string) =>
      db.get<{ status: string }>('SELECT status FROM insight_suggestion WHERE project = ? AND type = ? AND payload = ? ORDER BY created DESC LIMIT 1', project.id, type, payload)?.status;

    if (a.summary && a.summary !== input.atlas.summary) {
      const payload = JSON.stringify({ text: a.summary });
      if (previously('summary', payload) !== 'dismissed') fresh.push(this.row(batch, project.id, 'summary', payload, now));
    }
    if (a.areas && !input.declaredAreas) {
      const payload = JSON.stringify({ areas: a.areas });
      if (previously('areas', payload) !== 'dismissed') fresh.push(this.row(batch, project.id, 'areas', payload, now));
    }
    for (const r of a.relations) {
      let [from, to] = r.reverse ? [r.to, project.id] : [project.id, r.to];
      if (SYMMETRIC.has(r.kind) && to < from) [from, to] = [to, from];
      if (this.decided(from, to, r.kind) || this.hasKnownRelation(from, to)) continue;
      const id = this.relationId(r.kind, from, to);
      const pending = prior.find((x) => x.id === id) ?? db.get<SuggestionRow>("SELECT * FROM insight_suggestion WHERE id = ? AND status = 'pending'", id);
      if (pending) {
        keep.add(id);
        db.run('UPDATE insight_suggestion SET batch = ?, payload = ? WHERE id = ?', batch, JSON.stringify({ why: r.why }), id);
        this.showRelation({ ...pending, batch, payload: JSON.stringify({ why: r.why }) }, false);
        continue;
      }
      const row: SuggestionRow = { ...this.row(batch, project.id, 'relation', JSON.stringify({ why: r.why }), now), id, rel_from: from, rel_to: to, rel_kind: r.kind };
      fresh.push(row);
    }

    // the new analysis replaces what the last one proposed for this project
    for (const old of prior) {
      if (keep.has(old.id)) continue;
      db.run("UPDATE insight_suggestion SET status = 'superseded', decided = ? WHERE id = ?", now, old.id);
      if (old.type === 'relation' && store.relations.get(old.id)?.status === 'pending') store.unrelate(old.id);
    }
    for (const b of db.all<{ id: string; attention: string | null }>("SELECT id, attention FROM insight_batch WHERE project = ? AND state = 'open'", project.id)) {
      db.run("UPDATE insight_batch SET state = 'superseded' WHERE id = ?", b.id);
      if (b.attention) store.withdrawAttention(b.attention);
    }

    if (!fresh.length && !keep.size) return null;
    db.tx(() => {
      for (const r of fresh) {
        db.run(`INSERT OR REPLACE INTO insight_suggestion (id, batch, project, type, payload, status, rel_from, rel_to, rel_kind, created) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
          r.id, r.batch, r.project, r.type, r.payload, r.rel_from, r.rel_to, r.rel_kind, r.created);
      }
    });
    for (const r of fresh) if (r.type === 'relation') this.showRelation(r, true);

    const all = db.all<SuggestionRow>("SELECT * FROM insight_suggestion WHERE batch = ? AND status = 'pending'", batch);
    const name = (id: string) => store.things.get(id)?.name ?? id;
    const lines: string[] = [];
    const summary = all.find((r) => r.type === 'summary');
    const areas = all.find((r) => r.type === 'areas');
    const rels = all.filter((r) => r.type === 'relation');
    if (summary) lines.push(`Summary: ${JSON.parse(summary.payload).text}`);
    if (areas) {
      lines.push('Areas:');
      for (const ar of JSON.parse(areas.payload).areas as AreaSuggestion[]) lines.push(`- ${ar.name}: ${ar.paths.join(', ')}${ar.summary ? ` (${ar.summary})` : ''}`);
    }
    if (rels.length) {
      lines.push('Relations (each can also be confirmed or dismissed on the map):');
      for (const r of rels) lines.push(`- ${name(r.rel_from!)} ${KIND_LABEL[r.rel_kind!] ?? r.rel_kind} ${name(r.rel_to!)}: ${JSON.parse(r.payload).why}`);
    }
    const describes = !!(summary || areas);
    const options: { id: string; label: string; style?: 'primary' | 'danger' | 'plain' }[] = [{ id: 'accept', label: 'Accept all', style: 'primary' }];
    if (describes && rels.length) options.push({ id: 'describe', label: areas ? 'Accept summary and areas only' : 'Accept the summary only', style: 'plain' });
    options.push({ id: 'dismiss', label: 'Dismiss', style: 'plain' });
    const what = [summary && 'a summary', areas && 'areas', rels.length && `${rels.length} relation${rels.length === 1 ? '' : 's'}`].filter(Boolean).join(', ');
    const { item } = store.ask({
      kind: 'suggestion', title: `${project.name}: suggested ${what}`,
      detail: `${lines.join('\n')}\n\nSuggested by the local model from the README, the folder names and the briefing. Accepted summaries and areas go into .atlas/atlas.json.`,
      thing: project.id, options, data: { insight: batch },
    });
    db.run("INSERT INTO insight_batch (id, project, attention, created, state) VALUES (?, ?, ?, ?, 'open')", batch, project.id, item.id, now);
    return batch;
  }

  private row(batch: string, project: string, type: SuggestionRow['type'], payload: string, created: number): SuggestionRow {
    return { id: newId(`sg-${type}`), batch, project, type, payload, status: 'pending', rel_from: null, rel_to: null, rel_kind: null, created };
  }

  // ── the owner's decisions ──

  /** Pending suggested relations come back after a restart (the store keeps relations in memory only). */
  restore() {
    for (const r of this.ctx.db.all<SuggestionRow>("SELECT * FROM insight_suggestion WHERE type = 'relation' AND status = 'pending'")) this.showRelation(r, false);
  }

  private async describe(project: string, rows: SuggestionRow[]) {
    const summary = rows.find((r) => r.type === 'summary');
    const areas = rows.find((r) => r.type === 'areas');
    if (!summary && !areas) return;
    const params: Record<string, Json> = { project };
    if (summary) params.summary = JSON.parse(summary.payload).text;
    if (areas) params.areas = JSON.parse(areas.payload).areas;
    await this.ctx.call('project.annotate', params, { kind: 'system' });
    for (const r of [summary, areas]) if (r) this.mark(r.id, 'accepted');
  }

  private mark(id: string, status: SuggestionRow['status']) {
    this.ctx.db.run('UPDATE insight_suggestion SET status = ?, decided = ? WHERE id = ?', status, Date.now(), id);
  }

  /** The owner answered a batch's attention item. */
  async resolved(e: AtlasEvent) {
    const att = typeof e.data?.id === 'string' ? e.data.id : '';
    const choice = String(e.data?.resolution ?? '');
    const b = this.ctx.db.get<{ id: string; project: string; state: string }>('SELECT id, project, state FROM insight_batch WHERE attention = ?', att);
    if (!b || b.state !== 'open') return;
    this.ctx.db.run('UPDATE insight_batch SET state = ? WHERE id = ?', choice === 'withdrawn' ? 'withdrawn' : 'decided', b.id);
    if (choice === 'withdrawn') return;
    const rows = this.ctx.db.all<SuggestionRow>("SELECT * FROM insight_suggestion WHERE batch = ? AND status = 'pending'", b.id);
    const rels = rows.filter((r) => r.type === 'relation');
    const problems: string[] = [];
    try {
      if (choice === 'accept' || choice === 'describe') await this.describe(b.project, rows);
      else if (choice === 'dismiss') for (const r of rows) if (r.type !== 'relation') this.mark(r.id, 'dismissed');
    } catch (err) {
      problems.push((err as Error).message);
    }
    if (choice === 'accept' || choice === 'dismiss') {
      for (const r of rels) {
        try {
          await this.ctx.call(choice === 'accept' ? 'relation.confirm' : 'relation.dismiss', { id: r.id }, { kind: 'system' });
          this.mark(r.id, choice === 'accept' ? 'accepted' : 'dismissed');
        } catch (err) {
          problems.push((err as Error).message);
        }
      }
    }
    const name = this.ctx.store.things.get(b.project)?.name ?? b.project;
    if (problems.length) this.ctx.store.notice(`Suggestions for ${name} were not all saved`, problems.join('\n'), b.project);
  }

  /** A suggested relation was confirmed or dismissed on its own (on the map). */
  relationDecided(e: AtlasEvent, status: 'accepted' | 'dismissed') {
    const id = typeof e.data?.relation === 'string' ? e.data.relation : '';
    const row = this.ctx.db.get<SuggestionRow>("SELECT * FROM insight_suggestion WHERE id = ? AND status = 'pending'", id);
    if (!row) return;
    this.mark(id, status);
    this.settle(row.batch);
  }

  /** Close a batch's attention item once nothing in it is left to decide. */
  private settle(batch: string) {
    const left = this.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM insight_suggestion WHERE batch = ? AND status = 'pending'", batch)?.n ?? 0;
    if (left) return;
    const b = this.ctx.db.get<{ attention: string | null; state: string }>('SELECT attention, state FROM insight_batch WHERE id = ?', batch);
    if (b?.state !== 'open') return;
    this.ctx.db.run("UPDATE insight_batch SET state = 'decided' WHERE id = ?", batch);
    if (b.attention) this.ctx.store.withdrawAttention(b.attention);
  }

  /** `insight.decide`: accept or dismiss one suggestion (summary, areas, or a relation). */
  async decide(id: string, choice: 'accept' | 'dismiss') {
    const row = this.ctx.db.get<SuggestionRow>('SELECT * FROM insight_suggestion WHERE id = ?', id);
    if (!row) throw new ActionError(`Suggestion "${id}" does not exist.`);
    if (row.status !== 'pending') throw new ActionError(`This suggestion was already ${row.status}.`);
    if (row.type === 'relation') {
      await this.ctx.call(choice === 'accept' ? 'relation.confirm' : 'relation.dismiss', { id }, { kind: 'system' });
      this.mark(id, choice === 'accept' ? 'accepted' : 'dismissed');
    } else if (choice === 'accept') {
      await this.describe(row.project, [row]);
    } else {
      this.mark(id, 'dismissed');
    }
    this.settle(row.batch);
    return { id, status: choice === 'accept' ? 'accepted' : 'dismissed' };
  }

  pending(project?: string) {
    const rows = project
      ? this.ctx.db.all<SuggestionRow>("SELECT * FROM insight_suggestion WHERE status = 'pending' AND project = ? ORDER BY created DESC", project)
      : this.ctx.db.all<SuggestionRow>("SELECT * FROM insight_suggestion WHERE status = 'pending' ORDER BY created DESC");
    return rows.map((r) => ({
      id: r.id, project: r.project, type: r.type, batch: r.batch, created: r.created, ...JSON.parse(r.payload),
      ...(r.type === 'relation' ? { from: r.rel_from, to: r.rel_to, kind: r.rel_kind } : {}),
    }));
  }

  status(now = Date.now()) {
    const lm = this.ctx.use('localModel');
    const ready = this.modelReady();
    const name = (id: string) => this.ctx.store.things.get(id)?.name ?? id;
    const analysed = this.ctx.db.all<{ project: string; at: number | null; attempt: number | null; seconds: number | null; summary: string | null; error: string | null }>(
      'SELECT project, at, attempt, seconds, summary, error FROM insight_analysis ORDER BY COALESCE(at, attempt) DESC LIMIT 100');
    const pending = this.ctx.db.all<{ type: string; n: number }>("SELECT type, COUNT(*) AS n FROM insight_suggestion WHERE status = 'pending' GROUP BY type");
    return {
      model: {
        available: ready.ok, ...(ready.reason ? { reason: ready.reason } : {}), model: lm?.info?.().model ?? null,
        quietForSeconds: this.lastActivity ? Math.round((now - this.lastActivity) / 1000) : null,
        idleAfterSeconds: IDLE_MS / 1000, perHour: this.perHour(now), maxPerHour: MAX_PER_HOUR,
        ...(now < this.backoffUntil ? { pausedUntil: new Date(this.backoffUntil).toISOString() } : {}),
      },
      running: this.running ? { project: name(this.running.project), since: new Date(this.running.since).toISOString(), by: this.running.by } : null,
      queue: this.queue(now).map((q) => ({ project: q.name, reason: q.reason })),
      analysed: analysed.map((a) => ({
        project: name(a.project), at: a.at ? new Date(a.at).toISOString() : null, seconds: a.seconds, summary: a.summary,
        ...(a.error ? { error: a.error, triedAt: a.attempt ? new Date(a.attempt).toISOString() : null } : {}),
      })),
      pending: Object.fromEntries(pending.map((p) => [p.type, p.n])),
    };
  }
}
