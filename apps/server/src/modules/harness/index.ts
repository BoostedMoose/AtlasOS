// Harness: the rules every agent works under (charter + policy), mandates, the start context,
// task reports and Atlas memory. Provides the `policy` and `startContext` services.
import { existsSync, mkdirSync, readFileSync, statSync, watch, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { FreeRules, Json, Session, Sheet, Thing } from '@atlas/protocol';
import { FREE_ACTIONS } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import { CONFIG_FILE, ROOT } from '../../kernel/config.ts';
import { languageRules } from '../../kernel/language.ts';
import { APP_CONVENTION } from '../apps/procfile.ts';
import { slug } from '../../kernel/store.ts';
import type { FreeOffer, Policy, StartContext } from '../../kernel/services.ts';
import { TaskAuthors } from './authors.ts';
import { assemble, fit, readBriefing, readInstructions, reportDigest } from './context.ts';
import { gitOut, setGitPath } from './git.ts';
import { Mandates } from './mandates.ts';
import type { MandateRecord } from './mandates.ts';
import { MemoryStore } from './memory.ts';
import type { Entry, Section } from './memory.ts';
import { claudeMemories, codexMemories } from './native.ts';
import { fold, isInside, norm } from './paths.ts';
import { buildZones, DEFAULT_POLICY, evaluate, freeRulesFor, mayBeFree, normalizePolicy, RULE_CODE, zoneOfIn } from './policy.ts';
import type { Env, PolicyFile } from './policy.ts';
import { installPointers, pointerStatus, pointerTargets, pointerText, removePointers } from './pointers.ts';
import { classify, flavorFor } from './shell.ts';
import { buildReport, readReports, related, reportName, search, withSummary } from './tasks.ts';

/** where the harness and memory live; overridable so tests do not touch the real ones */
const HARNESS_DIR = process.env.ATLAS_HARNESS ?? join(ROOT, 'harness');
const MEMORY_DIR = process.env.ATLAS_MEMORY ?? join(ROOT, 'memory');
/** home folder for user-level instruction files and native memories; overridable for tests */
const USER_HOME = process.env.ATLAS_HOME ?? homedir();

/** the AtlasOS checkout itself, as in modules/selfimprove */
const SELF = resolve(process.env.ATLAS_SELF ?? ROOT);

const LIVE = new Set(['starting', 'running', 'waiting']);

function setup(ctx: ModuleContext) {
  const { store, config, log } = ctx;
  setGitPath(config.value.git);
  config.onChange((c, changed) => { if (changed.includes('git')) setGitPath(c.git); });
  const charterFile = join(HARNESS_DIR, 'charter.md');
  /** policy.json comes with AtlasOS and is in Git; the owner's own rules lie in policy.local.json, which is not, and takes
   *  its place as a whole. Settings writes only there. */
  const ownPolicyFile = join(HARNESS_DIR, 'policy.local.json');
  const policyFileNow = () => (existsSync(ownPolicyFile) ? ownPolicyFile : join(HARNESS_DIR, 'policy.json'));

  // ───────── harness files ─────────
  let charter = '';
  let policy: PolicyFile = structuredClone(DEFAULT_POLICY);
  let policyProblems: string[] = [];
  let lastPolicyText = '';
  let lastCharterText = '';

  const policyNotice = (title: string) => store.notice(title, policyProblems.join('\n'), undefined, { level: 2, key: 'harness:policy' });

  function loadHarness(report: boolean) {
    try {
      const text = readFileSync(charterFile, 'utf8');
      if (text !== lastCharterText) { lastCharterText = text; charter = text; if (report) store.emit('harness.changed', { text: 'charter.md reloaded' }); }
      store.clear('harness:charter');
    } catch {
      if (!charter) { charter = ''; store.notice('Agents start without the charter', `The charter ${charterFile} is missing. Agents start without rules text; the policy is still enforced.`, undefined, { level: 2, key: 'harness:charter' }); }
    }
    let text = '';
    const policyFile = policyFileNow();
    const called = basename(policyFile);
    try { text = readFileSync(policyFile, 'utf8'); } catch {
      if (!lastPolicyText) { policyProblems = [`${policyFile} is missing or cannot be read; the default rules apply.`]; policyNotice(`${called} is missing`); }
      return;
    }
    if (text === lastPolicyText) return;
    lastPolicyText = text;
    try {
      const next = normalizePolicy(JSON.parse(text.replace(/^\uFEFF/, '')));
      policy = next.policy;
      policyProblems = next.problems;
      if (next.problems.length) policyNotice(`${called}: ${next.problems.length === 1 ? 'one rule does' : `${next.problems.length} rules do`} not apply`);
      else store.clear('harness:policy');
      if (report) store.emit('harness.changed', { text: `${called} reloaded` });
    } catch (e) {
      policyProblems = [`${called} could not be read (${(e as Error).message}); the last valid rules stay in force.`];
      policyNotice(`${called} could not be read`);
    }
  }
  loadHarness(false);
  try {
    let timer: NodeJS.Timeout | undefined;
    const watcher = watch(HARNESS_DIR, (_e, name) => {
      if (name && name !== 'charter.md' && name !== 'policy.json' && name !== 'policy.local.json') return;
      clearTimeout(timer);
      timer = setTimeout(() => loadHarness(true), 200);
    });
    ctx.onStop(() => watcher.close());
  } catch { /* watching is a convenience; harness.set reloads anyway */ }

  // ───────── projects ─────────
  function thingOf(ref: string): Thing | undefined {
    const projects = ctx.use('projects');
    return projects?.resolve(ref) ?? store.things.get(ref) ?? store.things.get(`project:${ref}`)
      ?? store.byKind('project').find((p) => p.attrs.slug === ref || p.name.toLowerCase() === ref.toLowerCase());
  }
  function pathOfThing(t: Thing): string | undefined {
    return ctx.use('projects')?.pathOf(t.id) ?? (typeof t.attrs.path === 'string' ? t.attrs.path : undefined);
  }
  function project(ref: string | undefined, session?: Session): { path: string; thing?: string; name: string } | undefined {
    if (ref) {
      const t = thingOf(ref);
      const p = t && pathOfThing(t);
      if (t && p) return { path: norm(p), thing: t.id, name: t.name };
      if (existsSync(ref)) { const f = ctx.use('projects')?.forPath(ref); return { path: norm(ref), thing: f?.id, name: f?.name ?? basename(ref) }; }
      return undefined;
    }
    if (!session) return undefined;
    const m = mandates.latest(session.id);
    if (m) return { path: m.projectPath, thing: m.projectThing, name: m.projectName };
    if (session.project) { const r = project(session.project); if (r) return r; }
    return { path: norm(session.cwd), thing: session.project, name: basename(session.cwd) };
  }
  function policyEntry(p: { path: string; thing?: string; name: string }) {
    for (const [key, v] of Object.entries(policy.projects)) {
      const t = thingOf(key);
      if ((p.thing && (key === p.thing || `project:${key}` === p.thing || t?.id === p.thing)) || fold(norm(key)) === fold(p.path) || key.toLowerCase() === p.name.toLowerCase()) return v;
    }
    return undefined;
  }
  const writeAtlas = (p: { path: string; thing?: string; name: string }) => policyEntry(p)?.writeAtlas !== false;

  const readSmall = (p: string) => {
    try { const st = statSync(p); if (!st.isFile() || st.size > 256 * 1024) return undefined; return readFileSync(p, 'utf8'); } catch { return undefined; }
  };
  const realHome = homedir();
  // installed programs and package caches: nothing of the owner's lies there, and builds read them all the time
  const READABLE = [
    process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.SystemRoot, dirname(process.execPath),
    ...(process.platform === 'win32' ? [] : ['/usr', '/bin', '/lib', '/opt', '/etc/ssl']),
    ...['.npm', join('.cargo', 'registry'), '.rustup', '.nvm', '.pyenv', join('.gradle', 'caches'), join('.m2', 'repository'), join('.nuget', 'packages'), join('AppData', 'Local', 'Programs'), join('AppData', 'Local', 'pip'), join('AppData', 'Local', 'npm-cache'), join('AppData', 'Roaming', 'npm')].map((n) => join(realHome, n)),
  ].filter((x): x is string => !!x);
  function env(): Env {
    return {
      policy,
      zones: buildZones({
        places: config.value.places,
        policy,
        resolveProject: (key) => { const r = project(key); return r ? { path: r.path, name: r.name } : undefined; },
      }),
      protectedPaths: [
        HARNESS_DIR, MEMORY_DIR, CONFIG_FILE,
        join(realHome, '.claude', 'CLAUDE.md'), join(realHome, '.claude', 'settings.json'), join(realHome, '.claude', 'settings.local.json'),
        join(realHome, '.codex', 'AGENTS.md'), join(realHome, '.codex', 'config.toml'),
      ],
      ruleCode: RULE_CODE.map((f) => join(ROOT, f)),
      // every agent is told to read these first, wherever it works
      openToRead: [HARNESS_DIR, join(ROOT, 'harness')].flatMap((d) => [join(d, 'charter.md'), join(d, 'skill')]),
      scratch: [process.env.ATLAS_SCRATCH ?? tmpdir()],
      readable: READABLE,
      secrets: [
        ...['access', 'connections', 'cert', 'gateway', 'notify', 'signin.json', 'atlas.db', 'atlas.db-wal', 'atlas.db-shm'].map((n) => join(ctx.dataDir(), n)),
        ...['.ssh', '.aws', '.gnupg', '.netrc', '.npmrc', '.git-credentials', join('.claude', '.credentials.json'), join('.codex', 'auth.json'), join('.config', 'gh')].map((n) => join(realHome, n)),
      ],
      home: realHome,
      readFile: readSmall,
    };
  }

  // ───────── mandates ─────────
  const mandates = new Mandates({
    store, db: ctx.db, log,
    worktreeRoot: join(ctx.dataDir(), 'worktrees'),
    maxMinutes: () => policy.mandate.maxMinutes,
    project,
    publishReview: (m, markdown) => publishReview(m, markdown),
    interrupt: async (session) => { await ctx.use('agents')?.interrupt(session); },
  });

  async function publishReview(m: MandateRecord, markdown: string): Promise<string | undefined> {
    const s = m.session ? store.sessions.get(m.session) : undefined;
    // the review attention item carries the full text, so a project without .atlas/ loses nothing
    if (!writeAtlas({ path: m.projectPath, thing: m.projectThing, name: m.projectName })) return undefined;
    // notes content is a Markdown string (harness/sheets/README.md); the file name is the sheet id
    const id = `review-${m.id}`;
    const sheet: Pick<Sheet, 'template' | 'title' | 'author' | 'content'> = {
      template: 'notes', title: `Review: ${s?.task ?? s?.title ?? m.projectName}`, author: 'AtlasOS', content: markdown,
    };
    if (ctx.actions.has('sheet.put')) {
      try {
        const r = (await ctx.call('sheet.put', { project: m.projectThing ?? m.projectPath, sheet: { id, ...sheet } as unknown as Json }, { kind: 'system' })) as { file?: string } | null;
        return r?.file ?? id;
      } catch (e) {
        log.warn('sheet.put failed, writing the review file directly:', (e as Error).message);
      }
    }
    const dir = join(m.projectPath, '.atlas', 'sheets');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${id}.json`);
    writeFileSync(file, JSON.stringify(sheet, null, 2) + '\n');
    store.emit('sheet.published', { thing: m.projectThing ?? (m.session ? `agent:${m.session}` : undefined), text: sheet.title, data: { sheet: id, path: file } });
    return file;
  }

  const gitDirCache = new Map<string, string[]>();
  function gitDirsOf(worktree: string): string[] {
    let dirs = gitDirCache.get(worktree);
    if (!dirs) {
      dirs = [gitOut(worktree, ['rev-parse', '--absolute-git-dir']), gitOut(worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir'])].filter((d): d is string => !!d);
      gitDirCache.set(worktree, dirs);
    }
    return dirs;
  }

  const authors = new TaskAuthors(ctx.db);
  const tasks = new Map<string, string>();
  function taskOf(s: Session): string {
    let t = tasks.get(s.id);
    if (t === undefined) {
      t = store.items(s.id, 50).find((i) => i.type === 'user')?.text ?? s.task ?? s.title;
      tasks.set(s.id, t);
    }
    return t;
  }

  // ───────── free hand ─────────
  const modelOf = (provider: string) => (config.value.providers as unknown as Record<string, { model?: string } | undefined>)[provider]?.model || undefined;
  function freeOffer(info: { path: string; thing?: string; name: string }, provider: string, model?: string, run?: Session): FreeOffer {
    const entry = policyEntry(info);
    const zone = zoneOfIn(env(), info.path);
    const reason = mayBeFree(policy, entry, provider, model || modelOf(provider))
      ?? (zone === 'work' ? undefined : zone === 'read' ? `${info.name} is read only. Set its zone to "work" first (Settings → Rules).`
        : zone === 'request' ? `${info.name} is a place that is "on request".` : `${info.name} lies outside the places AtlasOS knows.`);
    const { rules, commands } = freeRulesFor(policy, entry, run?.free?.rules);
    const at = (level: string) => [...FREE_ACTIONS.filter((a) => rules[a.id] === level).map((a) => a.label), ...commands.filter((c) => c.do === level).map((c) => `"${c.match}"`)];
    return { ok: !reason, ...(reason ? { reason } : {}), copy: policy.freeHand.self === 'copy' && isInside(SELF, info.path), allow: at('allow'), ask: at('ask'), never: at('never') };
  }
  /** What the owner's free hand covers for this run now; a rule changed meanwhile counts at once. */
  function freeOf(session: Session, info: { path: string; thing?: string; name: string }): Required<FreeRules> | undefined {
    if (!session.free) return undefined;
    const offer = freeOffer(info, session.provider, session.model, session);
    return offer.ok && !offer.copy ? freeRulesFor(policy, policyEntry(info), session.free.rules) : undefined;
  }

  // ───────── policy service ─────────
  const policyService: Policy = {
    decide({ session, tool, cwd, mandate }) {
      const m = mandate ?? (mandates.of(session.id) ? mandates.toPublic(mandates.of(session.id)!) : undefined);
      const rec = m ? mandates.get(m.id) : undefined;
      const info = project(undefined, session)!;
      const d = evaluate(env(), {
        session, tool, mandate: m, task: authors.ownerText(session.id, taskOf(session)),
        cwd: rec?.state === 'active' && rec.cwd ? rec.cwd : cwd,
        projectRoot: info.path,
        gitDirs: rec?.worktree ? gitDirsOf(rec.worktree) : [],
        ...(m ? {} : { free: freeOf(session, info) }),
      });
      if (d.park) mandates.park(session.id, d.park);
      return { decision: d.decision, reason: d.reason, ...(d.session !== undefined ? { session: d.session } : {}), ...(d.scopes ? { scopes: d.scopes } : {}), ...(d.action ? { action: d.action } : {}) };
    },
    freeHand: ({ path, project: ref, provider, model, session }) => freeOffer((ref ? project(ref) : undefined) ?? { path: norm(path), name: basename(path) }, provider, model, session),
    startsFree: () => policy.freeHand.byAtlas === 'free',
    asksHow: () => policy.freeHand.byAtlas === 'ask',
    zoneOf: (path) => zoneOfIn(env(), path),
    mandateOf: (session) => { const m = mandates.of(session); return m ? mandates.toPublic(m) : undefined; },
    park: (session, question) => mandates.park(session, question),
  };
  ctx.provide('policy', policyService);

  // ───────── memory ─────────
  const memory = new MemoryStore({
    dir: MEMORY_DIR,
    limit: () => config.value.limits.memoryChars,
    projectPath: (id) => { const t = thingOf(id); return t ? pathOfThing(t) : undefined; },
    projectGone: (id) => ctx.use('projects')?.missing?.(id) ?? false,
  });
  const machineThing = () => `machine:${config.value.machine.id}`;
  let nativeCache: { at: number; things: Omit<Thing, 'updatedAt' | 'source' | 'kind'>[] } = { at: 0, things: [] };

  function nativeThings(force = false) {
    if (!force && Date.now() - nativeCache.at < 5 * 60_000) return nativeCache.things;
    const things: Omit<Thing, 'updatedAt' | 'source' | 'kind'>[] = [];
    for (const p of store.byKind('project')) {
      const path = pathOfThing(p);
      if (!path) continue;
      for (const n of claudeMemories(USER_HOME, path)) {
        things.push({
          id: `memory:native-claude-${slug(String(p.attrs.slug ?? p.name))}-${slug(n.name)}`, name: n.name, parent: p.id, origin: 'observed',
          summary: 'Claude Code memory (read-only)', attrs: { layer: 'native', provider: 'claude', text: n.text, status: 'active', path: n.file, modified: n.modified },
        });
      }
    }
    for (const n of codexMemories(USER_HOME)) {
      things.push({
        id: `memory:native-codex-${slug(n.name)}`, name: n.name, parent: machineThing(), origin: 'observed',
        summary: 'Codex memory (read-only)', attrs: { layer: 'native', provider: 'codex', text: n.text, status: 'active', path: n.file, modified: n.modified },
      });
    }
    nativeCache = { at: Date.now(), things };
    return things;
  }

  function syncMemory(forceNative = false) {
    const atlas = memory.list().map((e) => ({
      id: `memory:${e.id}`, name: e.text.length > 60 ? e.text.slice(0, 59) + '…' : e.text,
      parent: e.project && store.things.has(e.project) ? e.project : machineThing(),
      origin: e.status === 'suggested' ? ('suggested' as const) : ('declared' as const),
      state: e.status === 'check' ? ('warn' as const) : undefined,
      summary: e.status === 'suggested' ? 'suggested memory entry' : e.status === 'check' ? `to check: ${e.why}` : undefined,
      attrs: { layer: 'atlas', text: e.text, status: e.status, why: e.why ?? null, section: e.section, task: e.task ?? null, files: e.files, date: e.date } as Record<string, Json>,
    }));
    store.sync('harness', 'memory', [...atlas, ...nativeThings(forceNative)]);
  }

  /** attention items that carry memory suggestions, so handling all entries one by one closes the item */
  const suggestionItems = new Map<string, string[]>();
  // open suggestion items survive a restart in the attention table; pick their entries up again
  for (const a of store.attention.values()) {
    const ids = a.kind === 'suggestion' && Array.isArray(a.data?.memory) ? a.data.memory.filter((x): x is string => typeof x === 'string') : [];
    if (ids.length) suggestionItems.set(a.id, ids);
  }
  // the owner's answer arrives as an event, so it works after a restart as well
  store.on('attention.resolved', (e) => {
    const att = typeof e.data?.id === 'string' ? e.data.id : '';
    const ids = suggestionItems.get(att);
    if (!ids) return;
    suggestionItems.delete(att);
    const choice = e.data?.resolution;
    if (choice !== 'confirm' && choice !== 'dismiss') return;
    const open = new Set(memory.suggestions().map((x) => x.id));
    for (const id of ids) {
      if (!open.has(id)) continue;
      try { if (choice === 'confirm') memory.confirm(id); else memory.dismiss(id); } catch (err) { store.notice('Memory entries could not be saved', (err as Error).message, undefined, { level: 2, key: 'memory:save' }); break; }
    }
    syncMemory();
  });
  function settleSuggestions() {
    const open = new Set(memory.suggestions().map((e) => e.id));
    for (const [att, ids] of [...suggestionItems]) {
      if (ids.every((id) => !open.has(id))) { suggestionItems.delete(att); store.withdrawAttention(att); }
    }
  }
  settleSuggestions();

  function suggest(entries: Omit<Entry, 'id' | 'date'>[], from: Session, projectThing?: string) {
    const added = memory.propose(entries);
    if (!added.length) return;
    for (const e of added) store.emit('memory.suggested', { thing: `memory:${e.id}`, to: projectThing, text: e.text, data: { id: e.id, session: from.id } });
    syncMemory();
    const ids = added.map((e) => e.id);
    const { item } = store.ask({
      kind: 'suggestion', title: `Memory: ${added.length} suggested ${added.length === 1 ? 'entry' : 'entries'} from "${from.title}"`,
      detail: added.map((e) => `- ${e.text}${e.replaces ? ' (replaces an older entry)' : ''}`).join('\n'),
      thing: projectThing, session: from.id,
      options: [{ id: 'confirm', label: 'Confirm', style: 'primary' }, { id: 'dismiss', label: 'Dismiss', style: 'plain' }],
      data: { memory: ids },
    });
    suggestionItems.set(item.id, ids);
  }

  const MEMORY_SYSTEM = `You keep a one-page memory that helps AI coding agents orient themselves on one person's machine.
Propose at most 3 entries from the task report, and only facts that cannot be read off the files or git history:
decisions with their reason, the owner's preferences and working habits, constraints, where things live.
Never propose state ("X was added", "tests pass"). One line each, under 200 characters.
If an existing entry says the same thing differently or is outdated by the report, set "replaces" to its id.
Answer with JSON only: {"entries":[{"section":"owner|machine|projects","text":"...","files":["relative/path"],"replaces":""}]}
Answer {"entries":[]} when nothing qualifies.`;

  async function proposeMemory(s: Session, info: { path: string; thing?: string; name: string }, report: string, facts: { decisions: string[]; files: string[] }) {
    const lm = ctx.use('localModel');
    const existing = memory.entries().map((e) => `${e.id}: [${e.section}] ${e.text}`).join('\n') || '(empty)';
    let raw: string | null = null;
    if (lm) {
      raw = await lm.utility(`Project: ${info.name}\n\nExisting memory:\n${existing}\n\nTask report:\n${report.slice(0, 8000)}`, { purpose: `Propose memory entries from a task report (${info.name})`, system: MEMORY_SYSTEM, json: true, maxTokens: 700 }).catch(() => null);
    }
    let entries: Omit<Entry, 'id' | 'date'>[] = [];
    if (raw) {
      try {
        const json = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { entries?: { section?: string; text?: string; files?: unknown; replaces?: string }[] };
        const ids = new Set(memory.entries().map((e) => e.id));
        entries = (json.entries ?? []).slice(0, 3).filter((e) => typeof e.text === 'string' && e.text.trim()).map((e) => {
          const section: Section = e.section === 'owner' || e.section === 'machine' ? e.section : 'projects';
          return {
            section, text: e.text!.trim().slice(0, 300), task: s.id, project: section === 'projects' ? info.thing : undefined,
            files: Array.isArray(e.files) ? e.files.filter((f): f is string => typeof f === 'string').slice(0, 5) : [],
            replaces: e.replaces && ids.has(e.replaces) ? e.replaces : undefined,
          };
        });
      } catch (e) {
        log.warn('memory proposal was not valid JSON:', (e as Error).message);
      }
    } else {
      // no model to ask: decisions with reasons are the kind of claim memory holds
      entries = facts.decisions.filter((d) => /because|instead of|rather than/i.test(d)).slice(0, 2).map((d) => ({
        section: 'projects' as Section, text: `${info.name}: ${d}`, task: s.id, project: info.thing, files: facts.files.slice(0, 5),
      }));
    }
    if (entries.length) suggest(entries, s, info.thing);
  }

  // ───────── task reports ─────────
  ctx.db.migrate('harness-reports', [
    'CREATE TABLE harness_reports (path TEXT PRIMARY KEY, project TEXT, session TEXT, created INTEGER NOT NULL);',
  ]);
  const reportDirs = (only?: { path: string; thing?: string; name: string }) => {
    const dirs = new Map<string, string | null>();
    const add = (dir: string, proj: string | null) => { if (!dirs.has(fold(dir))) dirs.set(fold(dir), proj); };
    const real = new Map<string, string>();
    const push = (dir: string, proj: string | null) => { real.set(fold(dir), dir); add(dir, proj); };
    if (only) {
      push(join(only.path, '.atlas', 'tasks'), only.thing ?? only.name);
      push(join(ctx.dataDir(), 'tasks', slug(only.name)), only.thing ?? only.name);
    } else {
      for (const p of store.byKind('project')) { const path = pathOfThing(p); if (path) push(join(path, '.atlas', 'tasks'), p.id); }
      for (const r of ctx.db.all<{ path: string; project: string | null }>('SELECT path, project FROM harness_reports ORDER BY created DESC LIMIT 2000')) {
        const dir = r.path.replace(/[\\/][^\\/]+$/, '');
        push(dir, r.project);
      }
    }
    return [...dirs.entries()].map(([k, project]) => ({ dir: real.get(k)!, project }));
  };

  /** Reports of projects in "on request" places are the owner's to read; Atlas does not see them. */
  function openReportDirs(dirs: { dir: string; project: string | null }[], caller: string) {
    if (caller === 'owner') return dirs;
    const e = env();
    return dirs.filter((d) => {
      const own = d.project ? project(d.project) : undefined;
      return zoneOfIn(e, d.dir) !== 'request' && (!own || zoneOfIn(e, own.path) !== 'request');
    });
  }

  async function writeReport(sessionId: string) {
    const s = store.sessions.get(sessionId);
    if (!s || !s.controllable) return;
    const info = project(undefined, s)!;
    const m = mandates.latest(s.id);
    const items = store.items(s.id);
    // a session that never got to work (e.g. its start was refused) leaves no report
    if (!items.some((i) => i.type === 'tool' || i.type === 'assistant' || i.type === 'result')) return;
    const facts = buildReport({
      session: s, items, task: taskOf(s), projectRoot: m?.cwd ?? info.path, projectName: info.name,
      mandate: m ? { id: m.id, branch: m.branch, parked: m.parked, endReason: m.endReason } : undefined,
    });
    const dir = writeAtlas(info) ? join(info.path, '.atlas', 'tasks') : join(ctx.dataDir(), 'tasks', slug(info.name));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, reportName(s, facts.title));
    writeFileSync(file, facts.markdown + '\n');
    ctx.db.run('INSERT INTO harness_reports (path, project, session, created) VALUES (?, ?, ?, ?) ON CONFLICT (path) DO NOTHING', file, info.thing ?? info.name, s.id, Date.now());
    store.emit('task.reported', { thing: info.thing, text: `Task report: ${facts.title}`, data: { path: file, session: s.id } });
    let text = facts.markdown;
    const lm = ctx.use('localModel');
    if (lm) {
      const summary = await lm.utility(
        `Summarise this task report for the next agent in 3 to 6 sentences: the goal, what was actually done, the result, what is still open. Plain text, no headings.\n\n${facts.markdown.slice(0, 10000)}`,
        { purpose: `Summarise a task report (${info.name})`, maxTokens: 400 },
      ).catch(() => null);
      if (summary?.trim()) {
        text = withSummary(facts.markdown, summary);
        writeFileSync(file, text + '\n');
      }
    }
    await proposeMemory(s, info, text, facts);
  }

  let chain: Promise<void> = Promise.resolve();
  const later = (fn: () => Promise<void>) => { chain = chain.then(fn).catch((e) => log.warn('harness job failed:', e)); return chain; };
  store.on('agent.finished', (e) => {
    const id = typeof e.data?.session === 'string' ? e.data.session : undefined;
    if (!id) return;
    later(async () => {
      await mandates.sessionEnded(id);
      await writeReport(id);
    });
  });

  // ───────── start context service ─────────
  const startContext: StartContext = {
    async build({ project: thing, task, session, provider }) {
      tasks.set(session.id, task);
      const info = thing ? project(thing.id) ?? project(undefined, session) : project(undefined, session);
      const limits = config.value.limits;
      const briefing = info ? readBriefing(info.path, limits.briefingSectionChars) : [];
      const own = info?.thing ? ctx.use('projects')?.agentDefaults?.(info.thing)?.instructions : undefined;
      const instructions = [
        ...(info ? readInstructions(info.path, provider, limits.briefingSectionChars) : []),
        ...(own ? [{ source: 'the owner (.atlas/atlas.json)', text: fit(own, limits.briefingSectionChars) }] : []),
      ];
      const reports = info ? related(readReports(reportDirs(info), 300), task).map((r) => ({ title: r.title, path: r.path, text: reportDigest(r.text) })) : [];
      const m = mandates.of(session.id);
      const ws: string[] = [];
      if (info) ws.push(`Project: ${info.name} (${info.path}), zone: ${zoneOfIn(env(), info.path)}.`);
      ws.push(`Working folder: ${m?.cwd ?? session.cwd}.`);
      const author = authors.of(session.id);
      if (author !== 'owner') ws.push(`This task was written by ${author === 'core' ? 'Atlas, the AtlasOS assistant' : 'AtlasOS'}, not by the owner. Places that are "on request" stay closed for it, even where the task names them.`);
      if (m) {
        const until = new Date(m.endsAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        const budget = m.budget.kind === 'local-only' ? 'local model only' : `${m.budget.amount} ${m.budget.kind}`;
        ws.push(`You hold a mandate (${m.id}) until ${until} (${m.minutes} minutes), budget ${budget}. You work in a git worktree on branch \`${m.branch}\`, started from ${m.base.slice(0, 10)}. Edit, build, test and commit there without asking. Do not push. A question that needs the owner is parked: continue with what does not depend on it.`);
      } else if (info && freeOf(session, info)) {
        const o = freeOffer(info, session.provider, session.model, session);
        ws.push(`The owner started this run as an Autonomous Loop. You work in the owner's own folder: there is no mandate and no worktree. In this project you do these without asking: ${o.allow.join('; ') || 'nothing'}. The owner is asked each time: ${o.ask.join('; ') || 'nothing more'}.${o.never.length ? ` Never, do not try: ${o.never.join('; ')}.` : ''} This is the owner's decision; where it differs from the rules above on what is always asked, it goes before them. Everything outside the project, the harness, Atlas memory, settings and git's configuration, hooks and remotes stay with the owner. Look at the state of the repository first, leave changes that are not yours alone, and say at the end what you changed and which tests ran.`);
      } else {
        ws.push('The owner chose "ask each step" for this run: edits and commands that change things are asked for; read-only commands run without asking. The owner can answer a question for the whole session.');
      }
      if (info) ws.push(APP_CONVENTION);
      ws.push(languageRules(config.value.core?.language || 'de', config.value.agents?.filesLanguage ?? ''));
      return assemble({
        charter, memory: memory.forAgents((id) => thingOf(id)?.name), projectName: info?.name,
        briefing, instructions, reports, workspace: ws.join('\n'), task,
      }, limits.startContextChars);
    },
  };
  ctx.provide('startContext', startContext);

  // ───────── actions ─────────
  ctx.action({
    name: 'harness.get',
    description: 'Read the harness: the charter every agent receives and the policy the server enforces.',
    handler: () => ({ charter, policy: policy as unknown as Json, problems: policyProblems, files: { charter: charterFile, policy: policyFileNow() } }),
  });
  ctx.action({
    name: 'harness.set',
    description: 'Change the charter text and/or the policy (owner only). The policy is checked before it is saved.',
    audience: 'owner',
    params: {
      type: 'object',
      properties: {
        charter: { type: 'string', description: 'new Markdown text of the charter' },
        policy: { type: 'object', description: 'the whole new policy; saved in harness/policy.local.json' },
      },
    },
    handler: (p) => {
      if (p.charter === undefined && p.policy === undefined) throw new ActionError('Give a new charter or a new policy.');
      let problems: string[] = [];
      let policyText: string | undefined;
      if (p.policy !== undefined) {
        let raw: unknown = p.policy;
        if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch (e) { throw new ActionError(`The policy is not valid JSON: ${(e as Error).message}`); } }
        const n = normalizePolicy(raw);
        problems = n.problems;
        if (problems.length) throw new ActionError(`The policy was not saved: ${problems.join(' ')}`);
        policyText = JSON.stringify(raw, null, 2) + '\n';
      }
      if (typeof p.charter === 'string') {
        if (!p.charter.trim()) throw new ActionError('The charter cannot be empty.');
        writeFileSync(charterFile, p.charter.endsWith('\n') ? p.charter : p.charter + '\n');
      }
      if (policyText) writeFileSync(ownPolicyFile, policyText);
      loadHarness(true);
      return { charter, policy: policy as unknown as Json, problems: policyProblems };
    },
  });
  ctx.action({
    name: 'harness.test',
    description: 'Show how the policy would decide a tool call (a shell command, or a read or edit of a path) for an agent in a project, without running anything.',
    params: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'project name, id or folder the agent works in' },
        command: { type: 'string', description: 'shell command line to judge' },
        path: { type: 'string', description: 'file to judge a read or edit of' },
        kind: { type: 'string', enum: ['read', 'edit', 'shell', 'network', 'other'], description: 'kind of tool call (default: shell when a command is given, else edit)' },
        tool: { type: 'string', description: 'provider tool name, e.g. Bash or PowerShell (decides how the command is read)' },
        free: { type: 'boolean', description: 'judge it for a run in an Autonomous Loop' },
      },
      required: ['project'],
    },
    handler: (p) => {
      const info = project(String(p.project));
      if (!info) throw new ActionError(`Project "${p.project}" was not found.`);
      const kind = (p.kind ?? (p.command ? 'shell' : 'edit')) as 'read' | 'edit' | 'shell' | 'network' | 'other';
      const tool = String(p.tool ?? (kind === 'shell' ? 'Bash' : kind === 'read' ? 'Read' : 'Edit'));
      const fake: Session = { id: 'test', provider: 'test', cwd: info.path, title: 'test', state: 'running', controllable: true, startedAt: 0, updatedAt: 0, project: info.thing };
      const d = evaluate(env(), {
        session: fake, cwd: info.path, projectRoot: info.path, task: '', ...(p.free === true ? { free: freeRulesFor(policy, policyEntry(info)) } : {}),
        tool: { name: tool, kind, input: {}, command: p.command ? String(p.command) : undefined, files: p.path ? [String(p.path)] : undefined },
      });
      const verdict = p.command ? classify(String(p.command), { cwd: info.path, home: realHome, flavor: flavorFor(tool), root: info.path, readFile: readSmall, disposable: policy.shell.disposable, extra: policy.shell }) : undefined;
      return { decision: d.decision, reason: d.reason, mandateCouldAllow: d.liftable, command: (verdict ?? null) as unknown as Json };
    },
  });
  const targets = () => pointerTargets(USER_HOME);
  ctx.action({
    name: 'harness.pointers',
    description: 'Whether the pointer to the charter is in the user-level instruction files of Claude Code and Codex.',
    handler: () => pointerStatus(targets()) as unknown as Json,
  });
  ctx.action({
    name: 'harness.installPointers',
    description: 'Add a marked, removable pointer to the charter to ~/.claude/CLAUDE.md and ~/.codex/AGENTS.md, so sessions started outside AtlasOS know the rules. Keeps a backup.',
    audience: 'owner',
    handler: () => installPointers(targets(), pointerText({
      charter: charterFile, skill: join(HARNESS_DIR, 'skill', 'SKILL.md'), codex: join(HARNESS_DIR, 'skill', 'codex.md'),
    })) as unknown as Json,
  });
  ctx.action({
    name: 'harness.removePointers',
    description: 'Remove the AtlasOS pointer from the user-level instruction files again. Keeps a backup.',
    audience: 'owner',
    handler: () => removePointers(targets()) as unknown as Json,
  });

  ctx.action({
    name: 'mandate.grant',
    description: 'Grant a session a mandate (owner only): it works without asking inside its project, in a git worktree on its own branch, until time or budget runs out. Push, delete and work outside the project stay with the owner.',
    audience: 'owner',
    params: {
      type: 'object',
      properties: {
        session: { type: 'string', description: 'session id; mandates are granted when the session starts' },
        scope: { type: 'object', description: '{ project, branch?, milestone? }' },
        minutes: { type: 'number', description: 'how long the mandate lasts' },
        budget: { type: 'object', description: '{ kind: turns | tokens | local-only, amount? }' },
        quiet: { type: 'boolean', description: 'no review item when it ends; whoever granted it presents the result' },
      },
      required: ['minutes', 'budget'],
    },
    handler: (p) => {
      const scope = (p.scope && typeof p.scope === 'object' && !Array.isArray(p.scope) ? p.scope : {}) as Record<string, Json>;
      const budget = (p.budget && typeof p.budget === 'object' && !Array.isArray(p.budget) ? p.budget : {}) as Record<string, Json>;
      const m = mandates.grant({
        session: p.session ? String(p.session) : undefined,
        scope: { project: String(scope.project ?? ''), branch: scope.branch ? String(scope.branch) : undefined, milestone: scope.milestone ? String(scope.milestone) : undefined },
        minutes: Number(p.minutes),
        quiet: p.quiet === true,
        budget: { kind: String(budget.kind ?? 'turns') as 'turns', amount: budget.amount === undefined ? undefined : Number(budget.amount) },
      });
      return mandates.toPublic(m) as unknown as Json;
    },
  });
  ctx.action({
    name: 'mandate.revoke',
    description: 'End a mandate now (owner only). The agent asks again from here on; a review is published.',
    audience: 'owner',
    params: { type: 'object', properties: { id: { type: 'string', description: 'mandate id' } }, required: ['id'] },
    handler: async (p) => { await mandates.revoke(String(p.id)); return mandates.toPublic(mandates.get(String(p.id))!) as unknown as Json; },
  });
  ctx.action({
    name: 'mandate.list',
    description: 'List mandates: active ones first, with scope, branch, time left, budget used and parked questions.',
    handler: () => mandates.list().sort((a, b) => Number(b.state === 'active') - Number(a.state === 'active')).slice(0, 100).map((m) => mandates.toPublic(m)) as unknown as Json,
  });
  ctx.action({
    name: 'mandate.cleanup',
    description: 'Remove the worktree folder of an ended mandate (owner only). Its branch and commits stay in the repository.',
    audience: 'owner',
    params: { type: 'object', properties: { id: { type: 'string', description: 'mandate id' } }, required: ['id'] },
    handler: (p) => mandates.cleanup(String(p.id)) as unknown as Json,
  });

  ctx.action({
    name: 'memory.list',
    description: 'List memory entries: Atlas memory (active, suggested, to check) and the native memories of Claude Code and Codex (read-only).',
    handler: () => {
      const atlas = memory.list().map((e) => ({
        id: e.id, layer: 'atlas', text: e.text, status: e.status, project: e.project ?? null, section: e.section,
        origin: { date: new Date(e.date).toISOString(), task: e.task ?? null, files: e.files }, changed: e.changed ?? null, why: e.why ?? null, replaces: e.replaces ?? null,
      }));
      const native = nativeThings().map((t) => ({
        id: t.id, layer: 'native', text: t.attrs.text, status: 'active', project: t.parent?.startsWith('project:') ? t.parent : null,
        origin: { provider: t.attrs.provider, path: t.attrs.path },
      }));
      return [...atlas, ...native] as unknown as Json;
    },
  });
  const memoryAction = (name: string, description: string, fn: (id: string, p: Record<string, Json>) => Json | void, extra: Record<string, { type: 'string'; description: string }> = {}) => ctx.action({
    name, description, audience: 'owner',
    params: { type: 'object', properties: { id: { type: 'string', description: 'memory entry id' }, ...extra }, required: ['id', ...Object.keys(extra)] },
    handler: (p) => {
      const id = String(p.id).replace(/^memory:/, '');
      if (id.startsWith('native-')) throw new ActionError('Native memories of Claude Code and Codex are read-only in AtlasOS.');
      const out = fn(id, p);
      syncMemory();
      settleSuggestions();
      return out ?? null;
    },
  });
  memoryAction('memory.confirm', 'Confirm a suggested memory entry (owner only); it replaces the entry it was meant to update.', (id) => memory.confirm(id) as unknown as Json);
  memoryAction('memory.dismiss', 'Dismiss a suggested memory entry, or remove an entry from Atlas memory (owner only).', (id) => ({ removed: memory.dismiss(id) }));
  memoryAction('memory.edit', 'Change the text of a memory entry (owner only).', (id, p) => memory.edit(id, String(p.text)) as unknown as Json, { text: { type: 'string', description: 'new text, one line' } });

  ctx.action({
    name: 'task.list',
    description: 'List task reports (newest first), optionally of one project.',
    params: { type: 'object', properties: { project: { type: 'string', description: 'project name or id' } } },
    handler: (p, caller) => {
      const only = p.project ? project(String(p.project)) : undefined;
      if (p.project && !only) throw new ActionError(`Project "${p.project}" was not found.`);
      return readReports(openReportDirs(reportDirs(only), caller.kind)).slice(0, 200).map(({ text: _t, ...r }) => r) as unknown as Json;
    },
  });
  ctx.action({
    name: 'task.search',
    description: 'Search all task reports for words (all must occur); returns matches with a snippet. Reports of projects in "on request" places are searched only for the owner.',
    params: { type: 'object', properties: { query: { type: 'string', description: 'words to find' } }, required: ['query'] },
    handler: (p, caller) => search(readReports(openReportDirs(reportDirs(), caller.kind)), String(p.query)) as unknown as Json,
  });

  return { mandates, syncMemory };
}

let state: ReturnType<typeof setup> | undefined;

export default defineModule({
  id: 'harness',
  name: 'Harness',
  description: 'Charter and policy for every agent, mandates, start context, task reports and Atlas memory.',
  order: 20,
  setup(ctx) {
    const h = setup(ctx);
    state = h;
    const timer = setInterval(() => { h.mandates.tick().catch((e) => ctx.log.warn('mandate check failed', e)); }, 10_000);
    const slow = setInterval(() => h.syncMemory(true), 5 * 60_000);
    ctx.onStop(() => { clearInterval(timer); clearInterval(slow); });
  },
  async ready(ctx) {
    const h = state!;
    // mandates whose session did not survive a restart end now, with their review
    for (const m of h.mandates.list()) {
      if (m.state !== 'active') continue;
      const s = m.session ? ctx.store.sessions.get(m.session) : undefined;
      if (!s || !LIVE.has(s.state)) await h.mandates.end(m, 'done', 'the server restarted and the session did not survive').catch((e) => ctx.log.warn(e));
    }
    h.syncMemory(true);
  },
});
