// Projects: machines, projects and their areas, relations between projects and apps, briefings and sheets.
// Everything is read from the places on disk; `.atlas/` inside a project is optional and overrides what is found.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Json, Relation, Sheet } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { slug } from '../../kernel/store.ts';
import {
  atlasFilePath, briefingFile, checkSheet, LimitError, readBriefing, SECTION_RE, SHEET_ID_RE, sheetJson, sheetsDir,
  updateAtlasFile, writeAtomic, writeBriefing,
} from './atlasdir.ts';
import type { AtlasLink } from './atlasdir.ts';
import { createProject } from './create.ts';
import { Engine } from './engine.ts';
import type { ProjectState } from './engine.ts';
import { plain, withTimeout } from './util.ts';

const REMOTE_IO_MS = 10_000;
const engines = new WeakMap<ModuleContext, Engine>();

function authorOf(ctx: ModuleContext, caller: Caller, given: Json | undefined): string {
  if (typeof given === 'string' && given.trim()) return given.trim().slice(0, 80);
  if (caller.kind === 'agent' && caller.session) {
    const s = ctx.store.sessions.get(caller.session);
    return s ? `${s.provider} (${s.id})` : `agent (${caller.session})`;
  }
  return caller.kind === 'system' ? 'atlas' : caller.kind;
}

export default defineModule({
  id: 'projects',
  name: 'Projects',
  description: 'Projects in the places, their areas and relations, briefings and sheets from .atlas/.',
  order: 20,
  async setup(ctx) {
    const engine = new Engine(ctx);
    const { store } = ctx;

    ctx.provide('projects', {
      resolve: (ref) => engine.resolve(ref),
      find: (ref) => engine.find(ref),
      agentDefaults: (id) => engine.agentDefaults(id),
      forPath: (path) => engine.forPath(path),
      pathOf: (id) => engine.pathOf(id),
      relationDecision: (from, to, kind) => engine.relationDecision(from, to, kind),
      unwatched: (path, move) => engine.unwatched(path, move),
      missing: (id) => engine.missing(id),
      onScanned: (fn) => { engine.scanned.add(fn); },
    });

    const need = (ref: Json | undefined): ProjectState => {
      const p = engine.stateFor(String(ref ?? ''));
      if (!p) {
        const names = engine.list().map((x) => (x.remote ? x.key : x.folder)).join(', ');
        throw new ActionError(`Project "${ref}" was not found. Known projects: ${names || 'none yet'}.`);
      }
      if (p.offline) throw new ActionError(`${p.folder} is on a machine that is not reachable right now.`);
      return p;
    };
    /** the harness policy can keep AtlasOS out of a project's .atlas/ */
    const mayWrite = (p: ProjectState) => {
      if (ctx.use('policy')?.mayWriteAtlas?.(p.path) === false) {
        throw new ActionError(`The policy does not let AtlasOS write .atlas/ in ${p.folder}. The owner can change this in the harness policy.`);
      }
      return p;
    };
    /** file IO on a share must not hang an action */
    const io = <T>(p: ProjectState, work: Promise<T>, what: string) => (p.remote ? withTimeout(work, REMOTE_IO_MS, what) : work);
    const fsError = (e: unknown, what: string): never => {
      if (e instanceof ActionError) throw e;
      if (e instanceof LimitError) throw new ActionError(e.message);
      throw new ActionError(`${what} failed: ${plain(e)}.`);
    };

    // ── projects ──

    ctx.action({
      name: 'project.list',
      description: 'List all projects with path, machine, last activity, number of agents, git branch and changed files.',
      handler: () => engine.list().map((p) => {
        const t = store.things.get(p.id);
        return {
          id: p.id, name: t?.name ?? p.folder, ...(p.atlas.data.aliases?.length ? { aliases: p.atlas.data.aliases } : {}), path: p.path, machine: p.machine, place: p.place.id,
          lastActivity: (t?.attrs.lastActivity as number) ?? null,
          agents: store.byKind('agent').filter((a) => a.parent === p.id).length,
          git: p.git.git, branch: p.git.branch, dirty: p.git.dirty, languages: p.languages,
          hasAtlas: p.hasAtlasDir, offline: p.offline,
        };
      }),
    });

    ctx.action({
      name: 'project.rescan',
      description: 'Read the projects from disk again (one project, or all): folders, git, areas, relations, .atlas/.',
      params: { type: 'object', properties: { project: { type: 'string', description: 'project name or id; omit for all' } } },
      handler: async (params) => {
        if (params.project) {
          const p = need(params.project);
          await engine.scanProject(p);
          engine.recomputeRelations();
        } else {
          // shares on other machines are read in the background; their projects update when done
          const parts = engine.rescanParts('rescan');
          parts.remote.catch((e) => ctx.log.warn('rescan of remote places failed:', plain(e)));
          await parts.local;
        }
        const rels = [...store.relations.values()].filter((r) => r.source === 'projects');
        return {
          projects: engine.projects.size,
          relations: { found: rels.filter((r) => r.origin === 'found').length, declared: rels.filter((r) => r.origin === 'declared').length },
          places: engine.placeStatus(),
        };
      },
    });

    ctx.action(createProject(ctx, engine));

    // ── briefings ──

    ctx.action({
      name: 'briefing.get',
      description: 'Read the briefing of a project: sections such as state, todos, ideas, requirements, decisions, changes.',
      params: {
        type: 'object',
        properties: { project: { type: 'string', description: 'project name or id' }, section: { type: 'string', description: 'one section; omit for all' } },
        required: ['project'],
      },
      handler: async (params) => {
        const p = need(params.project);
        const section = params.section ? String(params.section) : undefined;
        if (section && !SECTION_RE.test(section)) throw new ActionError(`"${section}" is not a section name.`);
        const sections = await io(p, readBriefing(p.path, section), 'reading the briefing').catch((e) => fsError(e, 'Reading the briefing'));
        return { sections: sections as unknown as Json, limit: ctx.config.value.limits.briefingSectionChars };
      },
    });

    ctx.action({
      name: 'briefing.set',
      asks: true,
      description: 'Write one briefing section of a project (Markdown). An empty text removes the section. Sections have a size limit.',
      params: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'project name or id' },
          section: { type: 'string', description: 'state, todos, ideas, requirements, decisions, changes (or another short name)' },
          text: { type: 'string', description: 'the whole section as Markdown, without header' },
          author: { type: 'string', description: 'who writes it; default: the caller' },
        },
        required: ['project', 'section'],
      },
      handler: async (params, caller) => {
        const p = mayWrite(need(params.project));
        const section = String(params.section).toLowerCase();
        const file = briefingFile(p.path, section);
        const author = authorOf(ctx, caller, params.author);
        engine.markWrite(file);
        await io(p, writeBriefing(p.path, section, String(params.text ?? ''), author, ctx.config.value.limits.briefingSectionChars), 'writing the briefing')
          .catch((e) => fsError(e, 'Writing the briefing'));
        await engine.briefingChanged(p, section, file, !String(params.text ?? '').trim());
        return { project: p.id, section, file };
      },
    });

    // ── sheets ──

    const findSheet = (ref: Json | undefined) => {
      const id = String(ref ?? '');
      const all = engine.sheets();
      const exact = all.find((s) => s.id === id);
      if (exact) return exact;
      const bare = all.filter((s) => s.id.slice(s.id.indexOf('/') + 1) === id);
      if (bare.length === 1) return bare[0];
      if (bare.length > 1) throw new ActionError(`Several sheets are called "${id}": ${bare.map((s) => s.id).join(', ')}. Use the full id.`);
      throw new ActionError(`Sheet "${id}" was not found.`);
    };

    ctx.action({
      name: 'sheet.list',
      description: 'List sheets (structured presentations from .atlas/sheets/), optionally only those of one project or thing.',
      params: { type: 'object', properties: { thing: { type: 'string', description: 'project name, or a thing id the sheets are attached to' } } },
      handler: (params) => {
        let list = engine.sheets();
        if (params.thing) {
          const ref = String(params.thing);
          const project = !ref.includes(':') || ref.startsWith('project:') ? engine.resolve(ref) : undefined;
          list = project ? list.filter((s) => s.project.id === project.id) : list.filter((s) => s.sheet.thing === ref);
        }
        return list.map((s) => s.sheet).sort((a, b) => b.updatedAt - a.updatedAt) as unknown as Json;
      },
    });

    ctx.action({
      name: 'sheet.get',
      description: 'Read one sheet by id (as listed by sheet.list).',
      params: { type: 'object', properties: { id: { type: 'string', description: 'sheet id, e.g. vinet-arm/architecture' } }, required: ['id'] },
      handler: (params) => findSheet(params.id).sheet as unknown as Json,
    });

    ctx.action({
      name: 'sheet.put',
      asks: true,
      description: 'Publish or replace a sheet in a project: { id?, template, title, thing?, content }. Content follows the template schema in harness/sheets/.',
      params: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'project name or id' },
          sheet: { type: 'object', description: '{ id?, template, title, thing?, author?, content }' },
        },
        required: ['project', 'sheet'],
      },
      handler: async (params, caller) => {
        const p = mayWrite(need(params.project));
        const raw = params.sheet;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ActionError('"sheet" must be an object with template, title and content.');
        const given = typeof raw.id === 'string' ? raw.id.slice(raw.id.indexOf('/') + 1) : '';
        const id = given || slug(String(raw.title ?? '')).slice(0, 60);
        if (!SHEET_ID_RE.test(id)) throw new ActionError(`"${id}" is not a sheet id; use letters, digits, dots and dashes.`);
        const checked = checkSheet({ ...raw, author: typeof raw.author === 'string' ? raw.author : authorOf(ctx, caller, undefined) }, {
          id, thing: p.id, templates: engine.sheetTemplates(), mtime: Date.now(),
        });
        if (!checked.sheet) throw new ActionError(`The sheet was not saved: ${checked.problem}.`);
        const sheet: Sheet = { ...checked.sheet, updatedAt: Date.now() };
        delete sheet.decision;
        const file = join(sheetsDir(p.path), `${id}.json`);
        engine.markWrite(file);
        await io(p, writeAtomic(file, sheetJson(sheet)), 'writing the sheet').catch((e) => fsError(e, 'Writing the sheet'));
        const entry = { file, sheet };
        p.sheets.set(id, entry);
        engine.recordSeen(file, sheet.updatedAt);
        engine.announceSheet(p, entry);
        if (!p.hasAtlasDir) { p.hasAtlasDir = true; engine.publish(p); }
        return { id: `${p.key}/${id}`, file };
      },
    });

    ctx.action({
      name: 'sheet.decide',
      description: 'Record the owner\'s choice on a decision sheet; the waiting agent is told through the event sheet.decided.',
      audience: 'owner',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'sheet id' }, option: { type: 'string', description: 'id or label of the chosen option' } },
        required: ['id', 'option'],
      },
      handler: async (params) => {
        const found = findSheet(params.id);
        const { sheet, project: p, file } = found;
        if (p.offline) throw new ActionError(`${p.folder} is on a machine that is not reachable right now.`);
        mayWrite(p);
        if (sheet.template !== 'decision') throw new ActionError(`"${sheet.title}" is a ${sheet.template} sheet, not a decision.`);
        if (!file.toLowerCase().endsWith('.json')) throw new ActionError('Decision sheets must be JSON files.');
        const text = await io(p, readFile(file, 'utf8'), 'reading the sheet').catch((e) => fsError(e, 'Reading the sheet'));
        let raw: Record<string, Json>;
        try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new ActionError('The sheet file is not valid JSON any more; it was changed meanwhile.'); }
        const want = String(params.option).trim();
        const content = raw.content as Record<string, Json> | null;
        const options = content && typeof content === 'object' && !Array.isArray(content) && Array.isArray(content.options) ? content.options : null;
        let option = want;
        let label = want;
        if (options) {
          const norm = want.toLowerCase();
          const match = options.find((o) => {
            if (typeof o === 'string') return o.toLowerCase() === norm;
            if (o && typeof o === 'object' && !Array.isArray(o)) return ['id', 'label', 'title', 'name'].some((k) => typeof o[k] === 'string' && (o[k] as string).toLowerCase() === norm);
            return false;
          });
          if (match === undefined) {
            const names = options.map((o) => (typeof o === 'string' ? o : o && typeof o === 'object' && !Array.isArray(o) ? String(o.id ?? o.label ?? o.title ?? '') : '')).filter(Boolean);
            throw new ActionError(`"${want}" is not one of the options: ${names.join(', ')}.`);
          }
          if (typeof match === 'string') option = label = match;
          else if (match && typeof match === 'object' && !Array.isArray(match)) {
            option = String(match.id ?? match.label ?? match.title ?? match.name ?? want);
            label = String(match.label ?? match.title ?? match.name ?? option);
          }
        }
        const at = Date.now();
        raw.decision = { option, at, by: 'owner' };
        raw.updatedAt = at;
        engine.markWrite(file);
        await io(p, writeAtomic(file, JSON.stringify(raw, null, 2) + '\n'), 'writing the sheet').catch((e) => fsError(e, 'Writing the sheet'));
        const fid = engine.fileId(file);
        const decided: Sheet = { ...sheet, id: fid, decision: { option, at, by: 'owner' }, updatedAt: at };
        p.sheets.set(fid, { file, sheet: decided });
        engine.recordSeen(file, at);
        store.emit('sheet.decided', {
          thing: sheet.thing, text: `${sheet.title}: ${label}`,
          data: { sheet: found.id, project: p.id, option, label, author: sheet.author ?? null },
        });
        return { id: found.id, option };
      },
    });

    // ── relations ──

    const label = (id: string) => engine.projects.get(id)?.key ?? id;
    const owningProject = (id: string): ProjectState | undefined => {
      const direct = engine.projects.get(id);
      if (direct) return direct;
      const t = store.things.get(id);
      if (t?.parent && engine.projects.has(t.parent)) return engine.projects.get(t.parent);
      if (id.startsWith('app:')) {
        const app = ctx.config.value.apps.find((a) => `app:${slug(a.id)}` === id);
        if (app?.project) return engine.stateFor(app.project);
      }
      return undefined;
    };
    const fileFor = (from: string, to: string) => {
      const p = owningProject(from) ?? owningProject(to);
      if (!p) throw new ActionError(`Relations are recorded in a project's .atlas/atlas.json, and neither ${from} nor ${to} belongs to a project.`);
      if (p.offline) throw new ActionError(`${p.folder} is on a machine that is not reachable right now.`);
      return mayWrite(p);
    };
    const sameLink = (p: ProjectState, l: AtlasLink, from: string, to: string, kind?: string) =>
      engine.resolveTarget(l.to) === to && (l.from ? engine.resolveTarget(l.from) : p.id) === from && (!kind || !l.kind || l.kind === kind);
    const writeLinks = async (p: ProjectState, change: (data: Record<string, unknown>) => void) => {
      const file = atlasFilePath(p.path);
      engine.markWrite(file);
      await io(p, updateAtlasFile(p.path, change), 'writing atlas.json').catch((e) => {
        if (e instanceof Error && /not valid JSON/.test(e.message)) throw new ActionError(e.message);
        return fsError(e, 'Writing .atlas/atlas.json');
      });
      await engine.refreshAtlas(p);
    };
    const linkEntry = (p: ProjectState, from: string, to: string, kind: string, note?: string): AtlasLink => ({
      ...(from !== p.id ? { from: label(from) } : {}), to: label(to), kind, ...(note ? { note } : {}),
    });
    const relationOf = (id: Json | undefined): Relation => {
      const r = store.relations.get(String(id ?? ''));
      if (!r) throw new ActionError(`Relation "${id}" does not exist (any more).`);
      return r;
    };

    ctx.action({
      name: 'project.annotate',
      description: 'Write a project\'s one-line summary and/or its areas into .atlas/atlas.json (e.g. an accepted suggestion). An empty summary or an empty areas list removes them.',
      audience: 'owner',
      params: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'project name or id' },
          summary: { type: 'string', description: 'one line' },
          areas: { type: 'array', description: '[{ name, paths: [relative folders or files], summary? }]', items: { type: 'object' } },
        },
        required: ['project'],
      },
      handler: async (params) => {
        const p = mayWrite(need(params.project));
        if (params.summary === undefined && params.areas === undefined) throw new ActionError('Give a summary, areas, or both.');
        let areas: { name: string; paths: string[]; summary?: string }[] | undefined;
        if (params.areas !== undefined) {
          if (!Array.isArray(params.areas)) throw new ActionError('"areas" must be a list of { name, paths }.');
          areas = params.areas.map((a, i) => {
            const o = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
            const name = typeof o.name === 'string' ? o.name.trim() : '';
            const paths = (Array.isArray(o.paths) ? o.paths : typeof o.path === 'string' ? [o.path] : [])
              .filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().replace(/\\/g, '/'));
            if (!name || !paths.length) throw new ActionError(`Area ${i + 1} needs a name and at least one path.`);
            if (paths.some((x) => x.split('/').includes('..') || /^([A-Za-z]:|\/)/.test(x))) throw new ActionError(`Area "${name}": paths must be relative to the project.`);
            return { name, paths, ...(typeof o.summary === 'string' && o.summary.trim() ? { summary: o.summary.trim() } : {}) };
          });
        }
        await writeLinks(p, (data) => {
          if (params.summary !== undefined) {
            const s = String(params.summary ?? '').replace(/\s+/g, ' ').trim();
            if (s) data.summary = s;
            else delete data.summary;
          }
          if (areas) {
            if (areas.length) data.areas = areas;
            else delete data.areas;
          }
        });
        store.emit('project.annotated', { thing: p.id, text: [params.summary !== undefined && 'summary', areas && 'areas'].filter(Boolean).join(' and ') + ' updated' });
        return { project: p.id, file: atlasFilePath(p.path) };
      },
    });

    ctx.action({
      name: 'relation.declare',
      description: 'Pin a relation between two things (projects, areas, apps) in the project\'s .atlas/atlas.json. Declared relations override found ones.',
      audience: 'owner',
      params: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'project name or thing id' },
          to: { type: 'string', description: 'project name or thing id' },
          kind: { type: 'string', description: 'depends, references, uses, serves, submodule, or another short word' },
          note: { type: 'string', description: 'why, in a few words' },
        },
        required: ['from', 'to', 'kind'],
      },
      handler: async (params) => {
        const from = engine.resolveTarget(String(params.from));
        const to = engine.resolveTarget(String(params.to));
        if (!from) throw new ActionError(`"${params.from}" is neither a project nor a known thing.`);
        if (!to) throw new ActionError(`"${params.to}" is neither a project nor a known thing.`);
        if (from === to) throw new ActionError('A relation needs two different things.');
        const kind = String(params.kind).trim().toLowerCase();
        if (!/^[a-z][a-z_-]{1,30}$/.test(kind)) throw new ActionError(`"${kind}" is not a relation kind; use one short word such as depends or references.`);
        const note = params.note ? String(params.note) : undefined;
        const p = fileFor(from, to);
        await writeLinks(p, (data) => {
          const links = (Array.isArray(data.links) ? data.links : []) as AtlasLink[];
          const rest = links.filter((l) => !(l && typeof l === 'object' && sameLink(p, l, from, to, kind)));
          data.links = [...rest, linkEntry(p, from, to, kind, note)];
          if (Array.isArray(data.dismissed)) data.dismissed = (data.dismissed as AtlasLink[]).filter((l) => !(l && typeof l === 'object' && sameLink(p, l, from, to, kind)));
        });
        for (const r of [...store.relations.values()]) if (r.origin === 'suggested' && r.from === from && r.to === to) store.unrelate(r.id);
        store.emit('relation.declared', { thing: from, to, text: `${kind}${note ? `: ${note}` : ''}` });
        return { id: `${kind}:${from}>${to}:declared`, file: atlasFilePath(p.path) };
      },
    });

    ctx.action({
      name: 'relation.confirm',
      description: 'Confirm a suggested (or found) relation: it is pinned as declared in the project\'s .atlas/atlas.json.',
      audience: 'owner',
      params: { type: 'object', properties: { id: { type: 'string', description: 'relation id' } }, required: ['id'] },
      handler: async (params) => {
        const r = relationOf(params.id);
        if (r.origin === 'declared') throw new ActionError('This relation is already declared.');
        const p = fileFor(r.from, r.to);
        await writeLinks(p, (data) => {
          const links = (Array.isArray(data.links) ? data.links : []) as AtlasLink[];
          if (!links.some((l) => l && typeof l === 'object' && sameLink(p, l, r.from, r.to, r.kind))) links.push(linkEntry(p, r.from, r.to, r.kind, r.evidence));
          data.links = links;
          if (Array.isArray(data.dismissed)) data.dismissed = (data.dismissed as AtlasLink[]).filter((l) => !(l && typeof l === 'object' && sameLink(p, l, r.from, r.to, r.kind)));
        });
        if (r.origin === 'suggested') store.unrelate(r.id);
        store.emit('relation.confirmed', { thing: r.from, to: r.to, text: `${r.kind}${r.evidence ? `: ${r.evidence}` : ''}`, data: { relation: r.id } });
        return { id: `${r.kind}:${r.from}>${r.to}:declared` };
      },
    });

    ctx.action({
      name: 'relation.dismiss',
      description: 'Dismiss a suggested or found relation (recorded in .atlas/atlas.json so it does not come back), or remove a declared one.',
      audience: 'owner',
      params: { type: 'object', properties: { id: { type: 'string', description: 'relation id' } }, required: ['id'] },
      handler: async (params) => {
        const r = relationOf(params.id);
        const p = fileFor(r.from, r.to);
        await writeLinks(p, (data) => {
          if (r.origin === 'declared') {
            if (Array.isArray(data.links)) data.links = (data.links as AtlasLink[]).filter((l) => !(l && typeof l === 'object' && sameLink(p, l, r.from, r.to, r.kind)));
            return;
          }
          const dismissed = (Array.isArray(data.dismissed) ? data.dismissed : []) as AtlasLink[];
          if (!dismissed.some((l) => l && typeof l === 'object' && sameLink(p, l, r.from, r.to, r.kind))) dismissed.push(linkEntry(p, r.from, r.to, r.kind));
          data.dismissed = dismissed;
        });
        if (r.origin === 'suggested' && store.relations.has(r.id)) store.relate({ ...r, status: 'dismissed' });
        store.emit('relation.dismissed', { thing: r.from, to: r.to, text: r.kind, data: { relation: r.id } });
        return { id: r.id };
      },
    });

    ctx.onStop(() => engine.stop());
    engines.set(ctx, engine);
    // during setup, so the map is there before any other module (or browser) looks at it;
    // without a saved one the first scan builds it, as on the very first start
    await engine.restore().catch((e) => ctx.log.warn('the map of the last run could not be read:', plain(e)));
  },

  async ready(ctx) {
    await engines.get(ctx)?.start();
  },
});
