// The policy: harness/policy.json read into rules, zones resolved, and every tool call decided.
// `evaluate` is pure: it gets everything it needs and says allow, deny or ask, and whether a
// mandate may lift an "ask". Parking (inside a mandate) is done by the caller.
import { basename, join } from 'node:path';
import type { Mandate, Session } from '@atlas/protocol';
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
  projects: Record<string, { zone?: Zone; writeAtlas?: boolean }>;
  shell: { read: string[]; work: string[]; owner: string[]; disposable: string[] };
  tools: { allow: string[]; deny: string[] };
  mandate: { maxMinutes: number };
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
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ZONES = new Set(['read', 'work', 'request']);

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
  if (isObj(raw.projects)) {
    for (const [key, v] of Object.entries(raw.projects)) {
      if (!isObj(v)) { problems.push(`projects.${key} must be an object.`); continue; }
      const entry: { zone?: Zone; writeAtlas?: boolean } = {};
      if (v.zone !== undefined) { if (ZONES.has(String(v.zone))) entry.zone = v.zone as Zone; else problems.push(`projects.${key}.zone must be read, work or request.`); }
      if (v.writeAtlas !== undefined) { if (typeof v.writeAtlas === 'boolean') entry.writeAtlas = v.writeAtlas; else problems.push(`projects.${key}.writeAtlas must be true or false.`); }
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
  return { policy: p, problems };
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

export interface Env {
  policy: PolicyFile;
  zones: ZoneSource[];
  /** files and folders only the owner changes: harness, memory, settings, user-level instruction files */
  protectedPaths: string[];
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
  /** the owner's own task text, to see whether an on-request place was named; '' when Core or the server wrote the task */
  task: string;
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
  /** inside a mandate: the question to park (decision is then deny) */
  park?: string;
}

const RANK = { allow: 0, liftable: 1, ask: 2, deny: 3 } as const;
type Step = { d: 'allow' | 'liftable' | 'ask' | 'deny'; why: string; session?: boolean };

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
  const projectZone = zoneOfIn(env, projectRoot);
  const protectedPaths = [...env.protectedPaths, ...(input.gitDirs ?? []).flatMap((g) => [join(g, 'hooks'), join(g, 'config'), join(g, 'config.worktree'), join(g, 'atlas-hooks')])];

  // the paths asked about are real (realLoose); the roots may be named through a mapped drive or a link
  const inOwn = (p: string) => within(workRoot, p) || within(projectRoot, p);

  const readStep = (raw: string): Step => {
    const p = realLoose(raw);
    if (inOwn(p)) return { d: 'allow', why: '' };
    const src = zoneSourceOf(p, env.zones);
    if (!src) return { d: 'ask', why: `reads ${p}, which lies outside every registered place` };
    if (src.zone === 'request') {
      return namedInTask(task, src) ? { d: 'allow', why: '' } : { d: 'deny', why: `${src.name} is "on request" and the owner did not name it in this task` };
    }
    if (src.zone === 'read') return { d: 'allow', why: '' };
    return P.defaults.readOtherProjects === 'allow' ? { d: 'allow', why: '' } : { d: 'ask', why: `reads ${p}, outside its own project` };
  };

  const writeStep = (raw: string): Step => {
    const p = realLoose(raw);
    const prot = protectedPaths.find((x) => within(x, p));
    if (prot) return { d: 'ask', why: `changes ${p}: the harness, Atlas memory, settings and git hooks or configuration are always the owner's decision` };
    if (/[\\/]\.git([\\/]|$)/.test(p) && inOwn(p)) return { d: 'ask', why: `changes git's internal folder (${short(p, workRoot)})` };
    if (inMandate && within(projectRoot, p) && !within(workRoot, p)) {
      return { d: 'ask', why: `writes to the owner's checkout (${short(p, projectRoot)}); this mandate works in ${workRoot}` };
    }
    if (inOwn(p)) {
      if (projectZone === 'read') return { d: 'ask', why: `the project is read-only and ${short(p, workRoot)} would change`, session: true };
      return P.defaults.editInProject === 'allow' ? { d: 'allow', why: '' } : { d: 'liftable', why: `changes ${short(p, workRoot)} in the project` };
    }
    const src = zoneSourceOf(p, env.zones);
    if (src?.zone === 'request' && !namedInTask(task, src)) return { d: 'deny', why: `${src.name} is "on request" and the owner did not name it in this task` };
    return { d: 'ask', why: `writes ${p}, outside its project` };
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
      });
      const why = v.reasons[0] ?? '';
      if (v.level === 'owner') steps.push({ d: 'ask', why: `always the owner's decision: ${why}` });
      else if (v.level === 'ask') steps.push({ d: 'ask', why: `needs the owner: ${why}` });
      else if (v.level === 'work') steps.push(P.defaults.workCommands === 'allow' ? { d: 'allow', why: '' } : { d: 'liftable', why });
      else if (P.defaults.readOnlyCommands !== 'allow') steps.push({ d: 'liftable', why: 'runs a command (read-only commands are set to ask)' });
      for (const w of v.writes) { const s = writeStep(w); steps.push(s.d === 'liftable' && v.level !== 'read' ? { d: 'allow', why: '' } : s); }
      for (const r of v.reads) steps.push(readStep(r));
      if (v.network && P.defaults.network !== 'allow') steps.push({ d: 'liftable', why: 'uses the network' });
    }
  } else if (tool.kind === 'network') {
    steps.push(P.defaults.network === 'allow' ? { d: 'allow', why: '' } : { d: 'liftable', why: `${toolName} reaches the internet` });
  } else {
    steps.push({ d: 'ask', why: `AtlasOS does not know what the tool "${toolName}" does` });
  }

  const w = worst(steps);
  const session = steps.every((s) => s.d === 'allow' || s.d === 'liftable' || !!s.session);
  if (w.d === 'allow') return { decision: 'allow', reason: inMandate ? 'allowed' : 'allowed by the policy', liftable: false };
  if (w.d === 'deny') return { decision: 'deny', reason: cap(w.why), liftable: false };
  if (w.d === 'liftable') {
    if (inMandate) return { decision: 'allow', reason: `allowed by the mandate: ${w.why}`, liftable: true };
    return { decision: 'ask', reason: `${cap(w.why)}. Without a mandate this is asked.`, liftable: true, session };
  }
  // ask that no mandate lifts
  if (inMandate) {
    return {
      decision: 'deny', liftable: false, park: `${toolName}: ${tool.command ?? tool.files?.join(', ') ?? ''} (${w.why})`,
      reason: `Parked for the owner: ${w.why}. A mandate cannot allow this. The question is recorded for the owner's review; continue with the work that does not depend on it, and stop when nothing is left.`,
    };
  }
  return { decision: 'ask', reason: `${cap(w.why)}. A mandate could not allow this either.`, liftable: false, session };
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
