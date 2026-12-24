// The policy: harness/policy.json read into rules, zones resolved, and every tool call decided.
// `evaluate` is pure: it gets everything it needs and says allow, deny or ask, and whether a
// mandate may lift an "ask". Parking (inside a mandate) is done by the caller.
import { basename, join } from 'node:path';
import type { FreeCommand, FreeLevel, FreeRules, Mandate, Session } from '@atlas/protocol';
import { FREE_ACTIONS, RUN_ACTIONS } from '@atlas/protocol';
import type { Zone } from '../../kernel/config.ts';
import type { ToolRequest } from '../../kernel/services.ts';
import { fold, isInside, norm, realLoose, realRoot, within } from './paths.ts';
import { classify, flavorFor } from './shell.ts';

type AskOrAllow = 'ask' | 'allow';

export interface PolicyFile {
  version: number;
  defaults: {
    /** edits inside the own project without a mandate */
    editInProject: AskOrAllow;
    /** builds, tests, commits and other changing commands inside the project without a mandate */
    workCommands: AskOrAllow;
    /** commands that clearly change nothing */
    readOnlyCommands: AskOrAllow;
    /** reading other projects in work zones */
    readOtherProjects: AskOrAllow;
    /** web fetch and search, downloads */
    network: AskOrAllow;
  };
  /** extra zones by path; deeper entries win over places */
  zones: { path: string; zone: Zone; name?: string }[];
  /** per project (slug, thing id or path): zone, and whether AtlasOS may write `.atlas/` there */
  projects: Record<string, ProjectEntry>;
  shell: { read: string[]; work: string[]; owner: string[]; disposable: string[] };
  tools: { allow: string[]; deny: string[] };
  mandate: { maxMinutes: number };
  /** what a run may do that the owner gave a free hand */
  freeHand: FreeHandPolicy;
}

export interface ProjectEntry {
  zone?: Zone;
  writeAtlas?: boolean;
  /** offer: false = no free hand here. rules and commands go before the general ones. */
  freeHand?: FreeRules & { offer?: boolean };
}

export interface FreeHandPolicy {
  /** per provider: true, false, or parts of model names that may have it (e.g. ["opus"]) */
  providers: Record<string, boolean | string[]>;
  /** AtlasOS's own checkout: work in a copy that comes back as a proposal, or right in the running folder */
  self: 'copy' | 'folder';
  /** agents Atlas starts: they ask for each step, or they work as an Autonomous Loop where one is possible */
  /** what Atlas starts or hands a task to: 'ask' puts the choice to the owner once per task */
  byAtlas: 'ask' | 'steps' | 'free';
  rules: Record<string, FreeLevel>;
  commands: FreeCommand[];
}

export const DEFAULT_POLICY: PolicyFile = {
  version: 1,
  defaults: { editInProject: 'ask', workCommands: 'ask', readOnlyCommands: 'allow', readOtherProjects: 'ask', network: 'ask' },
  zones: [],
  projects: {},
  shell: {
    read: [], work: [], owner: [],
    disposable: ['dist', 'node_modules', 'coverage', 'target', '.cache', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.next', '.nuxt', '.turbo', '.parcel-cache', '.svelte-kit'],
  },
  tools: { allow: ['TodoWrite', 'TodoRead', 'Task', 'Agent', 'ExitPlanMode', 'EnterPlanMode', 'update_plan', 'AskUserQuestion'], deny: ['memory'] },
  mandate: { maxMinutes: 480 },
  freeHand: { providers: { claude: true, codex: true, local: false }, self: 'copy', byAtlas: 'ask', rules: {}, commands: [] },
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ZONES = new Set(['read', 'work', 'request']);
const LEVELS = new Set(['allow', 'ask', 'never']);
const ACTIONS = new Set(FREE_ACTIONS.map((a) => a.id));

function freeRules(raw: Record<string, unknown>, where: string, problems: string[]): Required<FreeRules> {
  const out: Required<FreeRules> = { rules: {}, commands: [] };
  if (raw.rules !== undefined && !isObj(raw.rules)) problems.push(`${where}.rules must be an object.`);
  for (const [id, v] of Object.entries(isObj(raw.rules) ? raw.rules : {})) {
    if (!ACTIONS.has(id)) problems.push(`${where}.rules: "${id}" is not a kind of action (${[...ACTIONS].join(', ')}).`);
    else if (!LEVELS.has(String(v))) problems.push(`${where}.rules.${id} must be allow, ask or never.`), out.rules[id] = 'ask';
    else out.rules[id] = v as FreeLevel;
  }
  if (raw.commands !== undefined && !Array.isArray(raw.commands)) problems.push(`${where}.commands must be a list.`);
  for (const c of Array.isArray(raw.commands) ? raw.commands : []) {
    // a bare * would allow every command
    if (isObj(c) && typeof c.match === 'string' && c.match.replace(/\*/g, '').trim() && LEVELS.has(String(c.do))) out.commands.push({ match: c.match.trim(), do: c.do as FreeLevel });
    else problems.push(`${where}.commands: every entry needs "match" (a command) and "do" (allow, ask or never).`);
  }
  return out;
}

/** Read a policy file leniently: unknown keys are ignored, wrong values fall back to the default and are reported. */
export function normalizePolicy(raw: unknown): { policy: PolicyFile; problems: string[] } {
  const problems: string[] = [];
  const p: PolicyFile = structuredClone(DEFAULT_POLICY);
  if (!isObj(raw)) return { policy: p, problems: ['policy.json must contain one JSON object; the default rules apply.'] };
  if (isObj(raw.defaults)) {
    for (const k of Object.keys(p.defaults) as (keyof PolicyFile['defaults'])[]) {
      const v = raw.defaults[k];
      if (v === undefined) continue;
      if (v === 'ask' || v === 'allow') p.defaults[k] = v;
      else problems.push(`defaults.${k} must be "ask" or "allow".`);
    }
  }
  if (Array.isArray(raw.zones)) {
    for (const z of raw.zones) {
      if (isObj(z) && typeof z.path === 'string' && ZONES.has(String(z.zone))) p.zones.push({ path: z.path, zone: z.zone as Zone, name: typeof z.name === 'string' ? z.name : undefined });
      else problems.push(`zones: every entry needs "path" and "zone" (read, work or request).`);
    }
  }
  else if (raw.zones !== undefined) problems.push('zones must be a list; the zone of one project belongs under projects.');
  if (isObj(raw.projects)) {
    for (const [key, v] of Object.entries(raw.projects)) {
      if (!isObj(v)) { problems.push(`projects.${key} must be an object.`); continue; }
      const entry: ProjectEntry = {};
      if (v.zone !== undefined) { if (ZONES.has(String(v.zone))) entry.zone = v.zone as Zone; else problems.push(`projects.${key}.zone must be read, work or request.`); }
      if (v.writeAtlas !== undefined) { if (typeof v.writeAtlas === 'boolean') entry.writeAtlas = v.writeAtlas; else problems.push(`projects.${key}.writeAtlas must be true or false.`); }
      if (isObj(v.freeHand)) {
        const f = freeRules(v.freeHand, `projects.${key}.freeHand`, problems);
        entry.freeHand = { ...f };
        if (typeof v.freeHand.offer === 'boolean') entry.freeHand.offer = v.freeHand.offer;
        else if (v.freeHand.offer !== undefined) { problems.push(`projects.${key}.freeHand.offer must be true or false.`); entry.freeHand.offer = false; }
      } else if (v.freeHand !== undefined) { problems.push(`projects.${key}.freeHand must be an object.`); entry.freeHand = { offer: false }; }
      p.projects[key] = entry;
    }
  }
  const strings = (v: unknown, where: string): string[] | undefined => {
    if (v === undefined) return undefined;
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v as string[];
    problems.push(`${where} must be a list of strings.`);
    return undefined;
  };
  if (isObj(raw.shell)) {
    for (const k of ['read', 'work', 'owner', 'disposable'] as const) p.shell[k] = strings(raw.shell[k], `shell.${k}`) ?? p.shell[k];
  }
  if (isObj(raw.tools)) {
    p.tools.allow = strings(raw.tools.allow, 'tools.allow') ?? p.tools.allow;
    p.tools.deny = strings(raw.tools.deny, 'tools.deny') ?? p.tools.deny;
  }
  if (isObj(raw.mandate) && raw.mandate.maxMinutes !== undefined) {
    const m = Number(raw.mandate.maxMinutes);
    if (Number.isFinite(m) && m > 0) p.mandate.maxMinutes = m;
    else problems.push('mandate.maxMinutes must be a positive number.');
  }
  if (isObj(raw.freeHand)) {
    const f = raw.freeHand;
    Object.assign(p.freeHand, freeRules(f, 'freeHand', problems));
    if (f.self === 'copy' || f.self === 'folder') p.freeHand.self = f.self;
    else if (f.self !== undefined) problems.push('freeHand.self must be "copy" or "folder".');
    if (f.byAtlas === 'ask' || f.byAtlas === 'steps' || f.byAtlas === 'free') p.freeHand.byAtlas = f.byAtlas;
    else if (f.byAtlas !== undefined) problems.push('freeHand.byAtlas must be "ask", "steps" or "free".');
    if (isObj(f.providers)) {
      for (const [id, v] of Object.entries(f.providers)) {
        if (typeof v === 'boolean' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))) p.freeHand.providers[id] = v as boolean | string[];
        else { problems.push(`freeHand.providers.${id} must be true, false or a list of model names.`); p.freeHand.providers[id] = false; }
      }
    } else if (f.providers !== undefined) problems.push('freeHand.providers must be an object.');
  } else if (raw.freeHand !== undefined) problems.push('freeHand must be an object.');
  return { policy: p, problems };
}

/** What a free hand covers in one project: the run's own rules, then the project's, then the general ones, then the defaults. */
export function freeRulesFor(policy: PolicyFile, entry?: ProjectEntry, run?: Record<string, FreeLevel>): Required<FreeRules> {
  const rules: Record<string, FreeLevel> = {};
  // what every agent may do anyway is not asked for with a free hand
  const d = policy.defaults;
  const anyway: Record<string, AskOrAllow> = { edit: d.editInProject, run: d.workCommands, network: d.network, readOther: d.readOtherProjects };
  for (const a of FREE_ACTIONS) rules[a.id] = run?.[a.id] ?? entry?.freeHand?.rules?.[a.id] ?? policy.freeHand.rules[a.id] ?? (anyway[a.id] === 'allow' ? 'allow' : a.level);
  // only the run's own word opens these, whatever the settings say
  for (const a of RUN_ACTIONS) rules[a.id] = run?.[a.id] === 'allow' ? 'allow' : a.level;
  // the first of two rules for the same command counts: the project's
  const commands = [...(entry?.freeHand?.commands ?? [])];
  const same = (s: string) => s.replace(/\s*\*$/, '').trim().toLowerCase();
  for (const c of policy.freeHand.commands) if (!commands.some((x) => same(x.match) === same(c.match))) commands.push(c);
  return { rules, commands };
}

/** Whether a free hand may be given to this provider and model. A model AtlasOS does not know the name of is not on a list. */
export function mayBeFree(policy: PolicyFile, entry: ProjectEntry | undefined, provider: string, model?: string): string | undefined {
  if (entry?.freeHand?.offer === false) return 'The Autonomous Loop is switched off for this project (Settings → Rules).';
  const v = policy.freeHand.providers[provider];
  if (v === true) return undefined;
  if (!v || !v.length) return `Agents of the provider "${provider}" cannot run as an Autonomous Loop (Settings → Rules).`;
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (model && v.some((x) => plain(x) && plain(model).includes(plain(x)))) return undefined;
  return `Only these models may run as an Autonomous Loop: ${v.join(', ')} (Settings → Rules)${model ? `; this run uses ${model}` : ''}.`;
}

// ───────────────────────── zones ─────────────────────────

export interface ZoneSource {
  path: string;
  zone: Zone;
  /** what the owner calls it (place or project name) */
  name: string;
  from: 'place' | 'policy' | 'project';
}

/** Deepest zone source containing the path: under the source's configured path or its real location
 *  (the paths asked about are real ones; a place on a mapped drive is configured as P:\…). */
export function zoneSourceOf(path: string, sources: ZoneSource[]): ZoneSource | undefined {
  let best: ZoneSource | undefined;
  for (const s of sources) {
    if (!within(s.path, path)) continue;
    if (!best || norm(s.path).length > norm(best.path).length) best = s;
  }
  return best;
}

/** The owner named an on-request place in the task: by name, folder name or path. */
export function namedInTask(task: string, source: ZoneSource): boolean {
  const t = fold(task.replace(/\\/g, '/'));
  const candidates = [source.name, basename(source.path), source.path.replace(/\\/g, '/')].filter((x) => x && x.length >= 3);
  return candidates.some((c) => t.includes(fold(c.replace(/\\/g, '/'))));
}

// ───────────────────────── decisions ─────────────────────────

/** AtlasOS's own code that decides what an agent may do, and every place an agent's step passes on its way there. In the
 *  installation that is running, only the owner lets an agent change it: no loop, no "for this session", no mandate. */
export const RULE_CODE = [
  'apps/server/src/modules/harness',
  'apps/server/src/modules/agents/index.ts',
  'apps/server/src/modules/claude/provider.ts',
  'apps/server/src/modules/claude/tools.ts',
  'apps/server/src/modules/codex/index.ts',
  'apps/server/src/modules/codex/map.ts',
  'apps/server/src/modules/localagent/agent.ts',
  'apps/server/src/modules/localagent/tools.ts',
  'apps/server/src/kernel/actions.ts',
  'apps/server/src/kernel/store.ts',
  'apps/server/src/kernel/http.ts',
  'apps/server/src/modules/access',
  'packages/protocol/src/free.ts',
];

export interface Env {
  policy: PolicyFile;
  zones: ZoneSource[];
  /** files and folders only the owner changes: harness, memory, settings, user-level instruction files */
  protectedPaths: string[];
  /** the code that checks the rules (RULE_CODE), in the running installation */
  ruleCode?: string[];
  /** files and folders with the rules themselves: every run may read them */
  openToRead?: string[];
  /** the system's folder for temporary files: a run reads and writes there without asking, and removes what lies there */
  scratch?: string[];
  /** installed programs and package caches: a run reads them without asking */
  readable?: string[];
  /** keys and sign-in data: reading or changing them is asked every time, in the project too, and no loop or mandate lifts it */
  secrets?: string[];
  home: string;
  readFile?: (path: string) => string | undefined;
}

export interface DecideInput {
  session: Session;
  tool: ToolRequest;
  /** the session's working folder (the worktree inside a mandate) */
  cwd: string;
  mandate?: Mandate;
  /** the project's own folder (the owner's checkout) */
  projectRoot: string;
  /** the owner's own task text, to see whether an on-request place was named; '' when Atlas or the server wrote the task */
  task: string;
  /** the owner gave this run a free hand: what it covers (freeRulesFor) */
  free?: Required<FreeRules>;
  /** git folders of the working folder: hooks and configuration are the owner's */
  gitDirs?: string[];
  now?: number;
}

export interface Decision {
  decision: 'allow' | 'deny' | 'ask';
  reason: string;
  /** an "ask" a mandate turns into "allow" */
  liftable: boolean;
  /** an "ask" the owner may answer once for the whole session; false: what lies outside the project or is protected */
  session?: boolean;
  /** what a yes for the session covers: project edits, work commands, reads outside, the network, one named tool */
  scopes?: string[];
  /** with a free hand: the one kind of action the question is about */
  action?: string;
  /** inside a mandate: the question to park (decision is then deny) */
  park?: string;
}

const RANK = { allow: 0, liftable: 1, ask: 2, deny: 3 } as const;
const SHELL_RANK = { read: 0, work: 1, ask: 2, owner: 3 } as const;
/** action: the kind of action a free hand has a rule for; without one the owner is always asked */
/** scope: what a yes "for this session" would cover; without one the step is asked every time */
type Step = { d: 'allow' | 'liftable' | 'ask' | 'deny'; why: string; scope?: string; action?: string };

/** tools that only organise the agent's own work: finding tools, watching and ending what it started itself */
const OWN_TOOLS = new Set(['toolsearch', 'taskstop', 'taskoutput', 'bashoutput', 'killshell', 'killbash', 'taskcreate', 'taskupdate', 'tasklist', 'taskget', 'listagents']);

/** SendMessage also reaches other sessions on this computer; only a subagent of the run itself has an id like this. */
function toOwnHelper(tool: ToolRequest): boolean {
  if (tool.name.toLowerCase() !== 'sendmessage' || !isObj(tool.input)) return false;
  const { to, recipient } = tool.input as Record<string, unknown>;
  return typeof to === 'string' && /^a[0-9a-f]{16}$/.test(to) && (recipient === undefined || recipient === to);
}

function worst(steps: Step[]): Step {
  return steps.reduce((a, b) => (RANK[b.d] > RANK[a.d] ? b : a), { d: 'allow', why: '' } as Step);
}

export function mandateActive(m: Mandate | undefined, now = Date.now()): m is Mandate {
  return !!m && m.state === 'active' && m.endsAt > now;
}

const short = (p: string, root: string) => {
  const r = isInside(root, p) ? norm(root) : within(root, p) ? realRoot(root) : undefined;
  return r ? p.slice(r.length).replace(/^[\\/]/, '') || '.' : p;
};

export function evaluate(env: Env, input: DecideInput): Decision {
  const { tool, task } = input;
  const P = env.policy;
  const workRoot = norm(input.cwd);
  const projectRoot = norm(input.projectRoot);
  const inMandate = mandateActive(input.mandate, input.now);
  // a mandate has its own rules: a copy, a budget, and nobody to ask
  const free = inMandate ? undefined : input.free;
  const projectZone = zoneOfIn(env, projectRoot);
  const protectedPaths = [
    ...env.protectedPaths,
    ...(input.gitDirs ?? []).flatMap((g) => [join(g, 'hooks'), join(g, 'config'), join(g, 'config.worktree'), join(g, 'atlas-hooks')]),
    // the agent program's own settings in the project: they can run commands (hooks) and allow tools without a question
    ...[...new Set([workRoot, projectRoot])].flatMap((r) => [join(r, '.claude', 'settings.json'), join(r, '.claude', 'settings.local.json'), join(r, '.codex', 'config.toml')]),
  ];

  // the paths asked about are real (realLoose); the roots may be named through a mapped drive or a link
  const inOwn = (p: string) => within(workRoot, p) || within(projectRoot, p);
  const secret = (p: string) => !!env.secrets?.some((x) => within(x, p));
  const inScratch = (p: string) => !!env.scratch?.some((x) => within(x, p));
  // what the agent's own program keeps about its work in this folder: earlier turns, long tool results
  const ownStore = [...new Set([workRoot, projectRoot])].map((r) => join(env.home, '.claude', 'projects', r.replace(/[^a-zA-Z0-9]/g, '-')));

  const readStep = (raw: string): Step => {
    const p = realLoose(raw);
    if (secret(p)) return { d: 'ask', why: `reads ${p}, which holds keys or sign-in data` };
    if (inOwn(p) || env.openToRead?.some((x) => within(x, p))) return { d: 'allow', why: '' };
    const src = zoneSourceOf(p, env.zones);
    // a place the owner registered keeps its own rule, wherever it lies
    if (!src && (inScratch(p) || ownStore.some((x) => within(x, p)) || env.readable?.some((x) => within(x, p)))) return { d: 'allow', why: '' };
    if (!src) return { d: 'ask', why: `reads ${p}, which lies outside every registered place`, action: 'readOutside', scope: 'read-outside' };
    if (src.zone === 'request') {
      return namedInTask(task, src) ? { d: 'allow', why: '' } : { d: 'deny', why: `${src.name} is "on request" and the owner did not name it in this task` };
    }
    if (src.zone === 'read') return { d: 'allow', why: '' };
    return P.defaults.readOtherProjects === 'allow' && !free ? { d: 'allow', why: '' } : { d: 'ask', why: `reads ${p}, outside its own project`, action: free && free.rules.readOther === 'ask' ? 'readOutside' : 'readOther', scope: 'read-outside' };
  };

  const writeStep = (raw: string): Step => {
    const p = realLoose(raw);
    const prot = protectedPaths.find((x) => within(x, p));
    if (prot) return { d: 'ask', why: `changes ${p}: the harness, Atlas memory, settings and git hooks or configuration are always the owner's decision` };
    if (secret(p)) return { d: 'ask', why: `changes ${p}, which holds keys or sign-in data: always the owner's decision` };
    if (env.ruleCode?.some((x) => within(x, p))) return { d: 'ask', why: `changes ${short(p, workRoot)}: this code checks what agents may do, so a change to it is always the owner's decision` };
    if (/[\\/]\.git([\\/]|$)/.test(p) && inOwn(p)) return { d: 'ask', why: `changes git's internal folder (${short(p, workRoot)})` };
    if (inMandate && within(projectRoot, p) && !within(workRoot, p)) {
      return { d: 'ask', why: `writes to the owner's checkout (${short(p, projectRoot)}); this mandate works in ${workRoot}` };
    }
    if (inOwn(p)) {
      if (projectZone === 'read') return { d: 'ask', why: `the project is read-only and ${short(p, workRoot)} would change`, scope: 'edit-readonly' };
      return P.defaults.editInProject === 'allow' && !free ? { d: 'allow', why: '' } : { d: 'liftable', why: `changes ${short(p, workRoot)} in the project`, action: 'edit', scope: 'edit' };
    }
    const src = zoneSourceOf(p, env.zones);
    if (src?.zone === 'request' && !namedInTask(task, src)) return { d: 'deny', why: `${src.name} is "on request" and the owner did not name it in this task` };
    if (!src && inScratch(p)) return { d: 'allow', why: '' };
    return { d: 'ask', why: `writes ${p}, outside its project`, action: 'writeOutside' };
  };

  const steps: Step[] = [];
  const toolName = tool.name;

  if (P.tools.deny.some((n) => n.toLowerCase() === toolName.toLowerCase())) {
    steps.push({ d: 'deny', why: `AtlasOS does not give working agents the tool "${toolName}"` });
  } else if (P.tools.allow.some((n) => n.toLowerCase() === toolName.toLowerCase())) {
    steps.push({ d: 'allow', why: '' });
  } else if (tool.kind === 'read') {
    for (const f of tool.files ?? []) steps.push(readStep(f));
  } else if (tool.kind === 'edit') {
    if (!tool.files?.length) steps.push({ d: 'ask', why: `AtlasOS cannot tell which files ${toolName} changes` });
    for (const f of tool.files ?? []) steps.push(writeStep(f));
  } else if (tool.kind === 'shell') {
    const command = tool.command ?? '';
    if (!command.trim()) steps.push({ d: 'ask', why: 'the command line is empty or unknown' });
    else {
      const v = classify(command, {
        cwd: workRoot, home: env.home, flavor: flavorFor(toolName), root: workRoot, readFile: env.readFile,
        disposable: P.shell.disposable, extra: { read: P.shell.read, work: P.shell.work, owner: P.shell.owner },
        commands: free?.commands,
      });
      // removing or moving its own temporary files is tidying up, not the owner's decision
      const tidy = v.writes.length > 0 && v.writes.every((w) => { const p = realLoose(w); return inScratch(p) && !inOwn(p) && !secret(p) && !zoneSourceOf(p, env.zones); });
      if (tidy && v.needs.some((n) => n.action === 'delete' || n.action === 'move')) {
        v.needs = v.needs.filter((n) => n.action !== 'delete' && n.action !== 'move');
        v.reasons = v.needs.map((n) => n.text);
        v.level = v.needs.reduce<typeof v.level>((m, n) => (SHELL_RANK[n.level] > SHELL_RANK[m] ? n.level : m), 'read');
      }
      const why = v.reasons[0] ?? '';
      if (free) for (const n of v.needs) steps.push({ d: 'ask', why: n.text, action: n.action });
      else if (v.level === 'owner') steps.push({ d: 'ask', why: `always the owner's decision: ${why}` });
      else if (v.level === 'ask') steps.push({ d: 'ask', why: `needs the owner: ${why}` });
      else if (v.level === 'work') steps.push(P.defaults.workCommands === 'allow' ? { d: 'allow', why: '' } : { d: 'liftable', why, scope: 'work' });
      else if (P.defaults.readOnlyCommands !== 'allow') steps.push({ d: 'liftable', why: 'runs a command (read-only commands are set to ask)', scope: 'work' });
      for (const w of v.writes) { const s = writeStep(w); steps.push(s.d === 'liftable' && v.level !== 'read' ? { d: 'allow', why: '' } : s); }
      // deleting or moving a folder takes along what lies in it
      if (free && v.needs.some((n) => n.action === 'delete' || n.action === 'move')) for (const w of v.writes) {
        const p = realLoose(w);
        if (!within(p, workRoot) && [...env.protectedPaths, ...(env.ruleCode ?? [])].some((x) => within(p, x) && !within(x, p))) steps.push({ d: 'ask', why: `deletes or moves in ${short(p, workRoot)}, where rules or the code that checks them lie: always the owner's decision` });
      }
      for (const r of v.reads) steps.push(readStep(r));
      if (free ? v.openNetwork : v.network && P.defaults.network !== 'allow') steps.push({ d: 'liftable', why: 'uses the network', action: 'network', scope: 'network' });
    }
  } else if (tool.kind === 'network') {
    steps.push(P.defaults.network === 'allow' && !free ? { d: 'allow', why: '' } : { d: 'liftable', why: `${toolName} reaches the internet`, action: 'network', scope: 'network' });
  } else if (!(free && (OWN_TOOLS.has(toolName.toLowerCase()) || toOwnHelper(tool)))) {
    steps.push({ d: 'ask', why: toolName.toLowerCase() === 'sendmessage' ? 'writes to a session that is not known to be a helper of this run' : `AtlasOS does not know what the tool "${toolName}" does`, action: 'tools', scope: `tool:${toolName.toLowerCase()}` });
  }

  if (free) return withFreeHand(steps, free.rules);

  const w = worst(steps);
  const open = steps.filter((s) => s.d !== 'allow');
  const session = open.length > 0 && open.every((s) => !!s.scope);
  const scopes = session ? { scopes: [...new Set(open.map((s) => s.scope!))] } : {};
  if (w.d === 'allow') return { decision: 'allow', reason: inMandate ? 'allowed' : 'allowed by the policy', liftable: false };
  if (w.d === 'deny') return { decision: 'deny', reason: cap(w.why), liftable: false };
  if (w.d === 'liftable') {
    if (inMandate) return { decision: 'allow', reason: `allowed by the mandate: ${w.why}`, liftable: true };
    return { decision: 'ask', reason: `${cap(w.why)}. Without a mandate this is asked.`, liftable: true, session, ...scopes };
  }
  // ask that no mandate lifts
  if (inMandate) {
    return {
      decision: 'deny', liftable: false, park: `${toolName}: ${tool.command ?? tool.files?.join(', ') ?? ''} (${w.why})`,
      reason: `Parked for the owner: ${w.why}. A mandate cannot allow this. The question is recorded for the owner's review; continue with the work that does not depend on it, and stop when nothing is left.`,
    };
  }
  return { decision: 'ask', reason: `${cap(w.why)}. A mandate could not allow this either.`, liftable: false, session, ...scopes };
}

/** The owner's rules for a free hand decide each thing the call does; the strictest answer counts. */
function withFreeHand(steps: Step[], rules: Record<string, FreeLevel>): Decision {
  const open: Step[] = [];
  for (const s of steps) {
    if (s.d === 'allow') continue;
    if (s.d === 'deny') return { decision: 'deny', reason: cap(s.why), liftable: false };
    const rule = s.action === 'listed' ? 'allow' : s.action === 'listed-never' ? 'never' : s.action ? rules[s.action] : undefined;
    if (rule === 'never') return { decision: 'deny', liftable: false, reason: `${cap(s.why)}. The owner excluded this from the Autonomous Loop. Do not try it another way; go on without it and say so at the end.` };
    if (rule !== 'allow') open.push(s);
  }
  if (!open.length) return { decision: 'allow', reason: 'allowed in the Autonomous Loop', liftable: false };
  const kinds = new Set(open.map((s) => (s.action && rules[s.action] ? s.action : '')));
  const only = kinds.size === 1 ? [...kinds][0] : '';
  const first = open.find((s) => !s.action || !rules[s.action]) ?? open[0];
  return {
    decision: 'ask', liftable: false, session: false,
    reason: `${cap(first.why)}. ${only ? `The Autonomous Loop leaves this to you (${[...FREE_ACTIONS, ...RUN_ACTIONS].find((a) => a.id === only)?.label ?? only}).` : first.action === 'listed-ask' ? 'You want to be asked for it.' : 'No Autonomous Loop covers this.'}`,
    // what nobody can judge beforehand is asked each time
    ...(only && only !== 'unknown' ? { action: only } : {}),
  };
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function zoneOfIn(env: Pick<Env, 'zones'>, path: string): Zone | 'outside' {
  return zoneSourceOf(realLoose(path), env.zones)?.zone ?? 'outside';
}

/** Zone sources from the settings' places, the policy's zones and its project entries. */
export function buildZones(input: {
  places: { id: string; name: string; path: string; zone: Zone }[];
  policy: PolicyFile;
  resolveProject: (key: string) => { path: string; name: string } | undefined;
}): ZoneSource[] {
  const out: ZoneSource[] = [];
  for (const p of input.places) out.push({ path: norm(p.path), zone: p.zone, name: p.name || p.id, from: 'place' });
  for (const z of input.policy.zones) out.push({ path: norm(z.path), zone: z.zone, name: z.name ?? basename(z.path), from: 'policy' });
  for (const [key, v] of Object.entries(input.policy.projects)) {
    if (!v.zone) continue;
    const r = input.resolveProject(key);
    if (r) out.push({ path: norm(r.path), zone: v.zone, name: r.name, from: 'project' });
  }
  return out;
}

export type { Session };
