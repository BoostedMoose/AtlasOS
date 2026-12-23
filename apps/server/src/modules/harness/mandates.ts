// Mandates: delegated autonomy for one task. A mandate works in a git worktree on its own branch,
// cannot push from there, parks what would wait for the owner, and ends with a review.
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import type { Item, Json, Mandate, MandateGrant, Session } from '@atlas/protocol';
import { SNOOZE_MS } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { Db } from '../../kernel/db.ts';
import type { Log } from '../../kernel/module.ts';
import { newId, slug } from '../../kernel/store.ts';
import type { Store } from '../../kernel/store.ts';
import { git, gitOut, numstat } from './git.ts';
import type { NumStat } from './git.ts';
import { isInside, norm } from './paths.ts';

export class MandateRefused extends ActionError {}

export interface MandateRecord extends Mandate {
  /** the owner's checkout */
  projectPath: string;
  projectThing?: string;
  projectName: string;
  /** the session's working folder inside the worktree (differs from worktree when the project is a sub-folder of the repository) */
  cwd?: string;
  branch: string;
  /** commit the branch started from */
  base: string;
  provider?: string;
  endedAt?: number;
  endReason?: string;
  review?: string;
}

const LIVE = new Set(['starting', 'running', 'waiting']);
/** git answers a rewritten push with "'remote-push-blocked-by-atlasos' is not a git command" */
const BLOCK_SCHEME = 'push-blocked-by-atlasos::';

const PRE_PUSH = `#!/bin/sh
# Installed by AtlasOS in a mandate worktree. Pushing stays with the owner.
echo "AtlasOS: pushing from a mandate worktree is blocked. Review the branch and push it yourself from your own checkout." >&2
exit 1
`;

/** Create the worktree on its own branch and block pushing from it. Throws MandateRefused with a plain message. */
export function prepareWorktree(input: { projectPath: string; worktreePath: string; branch: string }): { worktree: string; cwd: string; base: string; branch: string } {
  const { projectPath, worktreePath, branch } = input;
  const top = gitOut(projectPath, ['rev-parse', '--show-toplevel']);
  if (!top) throw new MandateRefused(`The mandate was refused: ${projectPath} is not a git repository, so there is no worktree to work in. Start the task without a mandate, or make the project a repository first.`);
  const head = gitOut(projectPath, ['rev-parse', '--verify', '-q', 'HEAD']);
  if (!head) throw new MandateRefused(`The mandate was refused: the repository at ${top} has no commit yet. Make a first commit, then grant the mandate.`);
  if (gitOut(projectPath, ['config', '--get', 'core.worktree']) || gitOut(projectPath, ['rev-parse', '--is-bare-repository']) === 'true') {
    throw new MandateRefused('The mandate was refused: this repository uses core.worktree or is bare; AtlasOS does not set up worktrees there.');
  }
  if (!git(projectPath, ['check-ref-format', '--branch', branch]).ok) throw new MandateRefused(`The mandate was refused: "${branch}" is not a valid branch name.`);

  const exists = git(projectPath, ['show-ref', '--verify', '-q', `refs/heads/${branch}`]).ok;
  if (exists) {
    const list = gitOut(projectPath, ['worktree', 'list', '--porcelain']) ?? '';
    if (list.split('\n').some((l) => l === `branch refs/heads/${branch}`)) {
      throw new MandateRefused(`The mandate was refused: branch "${branch}" is checked out in another folder. Name another branch for the mandate.`);
    }
  }
  mkdirSync(resolve(worktreePath, '..'), { recursive: true });
  const add = exists ? git(top, ['worktree', 'add', worktreePath, branch]) : git(top, ['worktree', 'add', '-b', branch, worktreePath, 'HEAD']);
  if (!add.ok) throw new MandateRefused(`The mandate was refused: git could not create the worktree (${add.err.split('\n')[0]}).`);
  const base = gitOut(worktreePath, ['rev-parse', 'HEAD']) ?? head;
  blockPush(top, worktreePath);
  const rel = relative(top, projectPath);
  return { worktree: norm(worktreePath), cwd: norm(rel ? join(worktreePath, rel) : worktreePath), base, branch };
}

/**
 * Block pushing from one worktree without changing how the owner's checkout behaves:
 *  - `extensions.worktreeConfig` lets a worktree carry its own config (`.git/worktrees/<name>/config.worktree`);
 *    the main checkout has no config.worktree, so nothing changes for it.
 *  - In that per-worktree config: core.hooksPath points at a hooks folder with a pre-push hook that refuses,
 *    and forwarders to the project's own hooks so its pre-commit checks keep running.
 *  - Push URLs of all remotes and the common URL schemes are rewritten (pushInsteadOf) to a scheme git has no
 *    helper for, so even `git push --no-verify` fails.
 */
export function blockPush(repoTop: string, worktree: string) {
  if (gitOut(repoTop, ['config', '--get', 'extensions.worktreeConfig']) !== 'true') git(repoTop, ['config', 'extensions.worktreeConfig', 'true']);
  const gitDir = gitOut(worktree, ['rev-parse', '--absolute-git-dir']) ?? join(worktree, '.git');
  const hooks = join(gitDir, 'atlas-hooks');
  mkdirSync(hooks, { recursive: true });
  // the project's own hooks, wherever they are (core.hooksPath or .git/hooks)
  const ownHooks = gitOut(repoTop, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks']);
  if (ownHooks && existsSync(ownHooks)) {
    for (const name of readdirSync(ownHooks)) {
      if (name.endsWith('.sample') || name === 'pre-push') continue;
      const file = join(ownHooks, name);
      try { if (!statSync(file).isFile()) continue; } catch { continue; }
      writeFileSync(join(hooks, name), `#!/bin/sh\nexec "${file.replace(/\\/g, '/')}" "$@"\n`);
      try { chmodSync(join(hooks, name), 0o755); } catch { /* Windows: git runs hooks through its own sh */ }
    }
  }
  writeFileSync(join(hooks, 'pre-push'), PRE_PUSH);
  try { chmodSync(join(hooks, 'pre-push'), 0o755); } catch { /* see above */ }
  git(worktree, ['config', '--worktree', 'core.hooksPath', hooks.replace(/\\/g, '/')]);
  const urls = new Set<string>();
  for (const line of (gitOut(worktree, ['remote', '-v']) ?? '').split('\n')) {
    const m = /^\S+\s+(\S+)\s+\(push\)$/.exec(line);
    if (m) urls.add(m[1]);
  }
  for (const prefix of ['https://', 'http://', 'ssh://', 'git://', 'git@', 'file://']) urls.add(prefix);
  for (const u of urls) git(worktree, ['config', '--worktree', '--add', `url.${BLOCK_SCHEME}.pushInsteadOf`, u]);
}

export interface MandateDeps {
  store: Store;
  db: Db;
  log: Log;
  /** folder under data/ where worktrees live */
  worktreeRoot: string;
  maxMinutes(): number;
  /** project of a session or scope reference */
  project(ref: string | undefined, session?: Session): { path: string; thing?: string; name: string } | undefined;
  /** publish the review sheet; returns where it went */
  publishReview(m: MandateRecord, markdown: string): Promise<string | undefined>;
  interrupt(session: string): Promise<void>;
  now?: () => number;
}

export class Mandates {
  private records = new Map<string, MandateRecord>();
  private d: MandateDeps;
  private now: () => number;

  constructor(d: MandateDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
    d.db.migrate('harness', [
      `CREATE TABLE harness_mandates (id TEXT PRIMARY KEY, session TEXT, state TEXT NOT NULL, granted INTEGER NOT NULL, json TEXT NOT NULL);
       CREATE INDEX harness_mandates_session ON harness_mandates (session);`,
    ]);
    for (const r of d.db.all<{ json: string }>('SELECT json FROM harness_mandates ORDER BY granted DESC LIMIT 500')) {
      const m = JSON.parse(r.json) as MandateRecord;
      this.records.set(m.id, m);
    }
  }

  private save(m: MandateRecord) {
    this.records.set(m.id, m);
    this.d.db.run('INSERT INTO harness_mandates (id, session, state, granted, json) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET session = excluded.session, state = excluded.state, json = excluded.json',
      m.id, m.session ?? null, m.state, m.grantedAt, JSON.stringify(m));
  }

  list(): MandateRecord[] {
    return [...this.records.values()].sort((a, b) => b.grantedAt - a.grantedAt);
  }

  get(id: string) {
    return this.records.get(id);
  }

  /** active mandate of a session */
  of(session: string): MandateRecord | undefined {
    for (const m of this.records.values()) if (m.session === session && m.state === 'active') return m;
    return undefined;
  }

  /** latest mandate of a session, active or ended */
  latest(session: string): MandateRecord | undefined {
    return this.list().find((m) => m.session === session);
  }

  grant(input: { session?: string } & MandateGrant): MandateRecord {
    const { store } = this.d;
    if (!input.session) throw new MandateRefused('A mandate is granted with a dispatch: start the task with agent.dispatch and a mandate, so the agent starts in its worktree.');
    const s = store.sessions.get(input.session);
    if (!s) throw new MandateRefused(`Session ${input.session} does not exist.`);
    if (!s.controllable) throw new MandateRefused('This session was started outside AtlasOS; a mandate needs a session AtlasOS controls.');
    if (s.state !== 'starting') throw new MandateRefused('A mandate is granted when a task starts, so the agent works in its worktree from the first step. Stop this session and dispatch the task again with a mandate.');
    if (this.of(s.id)) throw new MandateRefused('This session already has an active mandate.');

    const minutes = Number(input.minutes);
    const max = this.d.maxMinutes();
    if (!Number.isFinite(minutes) || minutes <= 0) throw new MandateRefused('A mandate needs a duration in minutes.');
    if (minutes > max) throw new MandateRefused(`A mandate can last at most ${max} minutes (policy.json: mandate.maxMinutes).`);
    const budget = input.budget ?? { kind: 'turns' };
    if (!['turns', 'tokens', 'local-only'].includes(budget.kind)) throw new MandateRefused('The budget must be turns, tokens or local-only.');
    if (budget.kind !== 'local-only' && !(Number(budget.amount) > 0)) throw new MandateRefused(`A ${budget.kind} budget needs an amount above zero.`);
    if (budget.kind === 'local-only' && s.provider !== 'local') throw new MandateRefused(`A local-only mandate needs the local model; this session runs on ${s.provider}.`);

    const project = this.d.project(input.scope?.project, s);
    if (!project) throw new MandateRefused(`The mandate's project "${input.scope?.project ?? ''}" was not found.`);
    const sessionProject = this.d.project(undefined, s);
    if (sessionProject && !isInside(project.path, s.cwd) && norm(sessionProject.path) !== norm(project.path)) {
      throw new MandateRefused(`The mandate is for ${project.name}, but the session works in ${sessionProject.name}.`);
    }

    const id = newId('m');
    const branch = input.scope?.branch?.trim() || `atlas/${slug(input.scope?.milestone || 'mandate').slice(0, 30)}-${id.slice(2)}`;
    const wt = prepareWorktree({ projectPath: project.path, worktreePath: join(this.d.worktreeRoot, `${slug(basename(project.path))}-${id}`), branch });
    const now = this.now();
    const m: MandateRecord = {
      id, session: s.id, state: 'active', grantedAt: now, endsAt: now + minutes * 60_000, parked: [],
      scope: { project: project.thing ?? project.path, branch: wt.branch, milestone: input.scope?.milestone },
      minutes, budget: { kind: budget.kind, amount: budget.amount === undefined ? undefined : Number(budget.amount) },
      ...(input.quiet ? { quiet: true } : {}),
      worktree: wt.worktree, cwd: wt.cwd, branch: wt.branch, base: wt.base,
      projectPath: norm(project.path), projectThing: project.thing, projectName: project.name, provider: s.provider,
    };
    this.save(m);
    s.mandate = id;
    s.cwd = wt.cwd;
    store.saveSession(s);
    const budgetText = budget.kind === 'local-only' ? 'local model only' : `${budget.amount} ${budget.kind}`;
    store.emit('mandate.granted', {
      thing: `agent:${s.id}`, to: project.thing,
      text: `Mandate for ${s.title}: ${minutes} min, ${budgetText}, branch ${wt.branch}`,
      data: { mandate: id, session: s.id, branch: wt.branch, worktree: wt.worktree, endsAt: m.endsAt },
    });
    return m;
  }

  /** Inside a mandate a question that would wait for the owner is recorded instead. */
  park(session: string, question: string) {
    const m = this.of(session);
    if (!m) return;
    const q = question.trim().slice(0, 1000);
    if (!q || m.parked.some((p) => p.question === q)) return;
    m.parked.push({ ts: this.now(), question: q });
    this.save(m);
    this.d.store.emit('mandate.parked', { thing: `agent:${session}`, to: m.projectThing, text: q.slice(0, 200), data: { mandate: m.id, session } });
  }

  async revoke(id: string) {
    const m = this.records.get(id);
    if (!m) throw new ActionError(`Mandate ${id} does not exist.`);
    if (m.state !== 'active') throw new ActionError(`Mandate ${id} has already ended (${m.state}).`);
    await this.end(m, 'revoked', 'revoked by the owner');
  }

  usage(m: MandateRecord): { turns: number; tokens: number } {
    const s = m.session ? this.d.store.sessions.get(m.session) : undefined;
    const u = s?.usage ?? {};
    const items = m.session ? this.d.store.items(m.session) : [];
    const turns = u.turns ?? items.filter((i) => !i.parentItem && (i.type === 'assistant' || i.type === 'result')).length;
    return { turns, tokens: (u.inputTokens ?? 0) + (u.outputTokens ?? 0) };
  }

  /** Check time, budget and session of every active mandate. */
  async tick() {
    const now = this.now();
    for (const m of [...this.records.values()]) {
      if (m.state !== 'active') continue;
      const s = m.session ? this.d.store.sessions.get(m.session) : undefined;
      if (!s || !LIVE.has(s.state)) { await this.end(m, 'done', 'the session ended'); continue; }
      if (now >= m.endsAt) { await this.end(m, 'expired', 'its time ran out', true); continue; }
      const u = this.usage(m);
      if (m.budget.kind === 'turns' && m.budget.amount && u.turns >= m.budget.amount) { await this.end(m, 'expired', `its budget of ${m.budget.amount} turns is used up`, true); continue; }
      if (m.budget.kind === 'tokens' && m.budget.amount && u.tokens >= m.budget.amount) { await this.end(m, 'expired', `its budget of ${m.budget.amount} tokens is used up`, true); continue; }
    }
  }

  async sessionEnded(session: string) {
    const m = this.of(session);
    if (m) await this.end(m, 'done', 'the session ended');
  }

  async end(m: MandateRecord, state: 'done' | 'expired' | 'revoked', reason: string, stopTurn = false) {
    if (m.state !== 'active') return;
    m.state = state;
    m.endedAt = this.now();
    m.endReason = reason;
    this.save(m);
    if (stopTurn && m.session) await this.d.interrupt(m.session).catch(() => {});
    let markdown = '';
    try {
      markdown = this.review(m);
      m.review = await this.d.publishReview(m, markdown);
    } catch (e) {
      this.d.log.warn('review failed', e);
      markdown ||= `Mandate ${m.id} ended (${reason}); the review could not be built: ${(e as Error).message}`;
    }
    this.save(m);
    const s = m.session ? this.d.store.sessions.get(m.session) : undefined;
    // a parked question holds the work up; a mandate the owner ended themselves needs no message
    if (!m.quiet) this.d.store.ask({
      kind: 'review', title: `Review: ${s?.task ?? s?.title ?? m.projectName}`, key: `mandate:${m.id}`, level: m.parked.length ? 1 : 2, thing: m.projectThing, session: m.session,
      detail: `The mandate ended because ${reason}. Branch ${m.branch}${m.parked.length ? `, ${m.parked.length} parked question(s)` : ''}.${m.review ? ` Review sheet: ${m.review}.` : ''} Pushing stays with you.`,
      options: [{ id: 'reviewed', label: 'Reviewed', style: 'primary' }, { id: 'later', label: 'Later', style: 'plain', snoozeMs: SNOOZE_MS }],
      data: { ...(state === 'revoked' ? { quiet: true } : {}), mandate: m.id, branch: m.branch, worktree: m.worktree ?? null, review: m.review ?? null, markdown: markdown.slice(0, 20_000) },
    });
    this.d.store.emit('mandate.ended', {
      thing: m.session ? `agent:${m.session}` : m.projectThing, to: m.projectThing,
      text: `Mandate ended: ${reason}`, data: { mandate: m.id, state, branch: m.branch, review: m.review ?? null },
    });
  }

  /** Remove the worktree folder of an ended mandate; the branch and its commits stay. */
  cleanup(id: string) {
    const m = this.records.get(id);
    if (!m) throw new ActionError(`Mandate ${id} does not exist.`);
    if (m.state === 'active') throw new ActionError('Revoke the mandate before removing its worktree.');
    if (!m.worktree || !existsSync(m.worktree)) return { removed: false, branch: m.branch };
    const dirty = gitOut(m.worktree, ['status', '--porcelain']);
    if (dirty) throw new ActionError(`The worktree has uncommitted changes; commit or discard them first (${m.worktree}).`);
    const r = git(m.projectPath, ['worktree', 'remove', m.worktree]);
    if (!r.ok) throw new ActionError(`git could not remove the worktree: ${r.err.split('\n')[0]}`);
    return { removed: true, branch: m.branch };
  }

  /** Commit what is left, then describe the mandate's work as Markdown. */
  review(m: MandateRecord): string {
    const wt = m.worktree;
    const lines: string[] = [];
    let commits: string[] = [];
    let stats: NumStat[] = [];
    let leftover = false;
    if (wt && existsSync(wt)) {
      if (gitOut(wt, ['status', '--porcelain'])) {
        leftover = true;
        const who = gitOut(wt, ['config', '--get', 'user.email']) ? [] : ['-c', 'user.name=AtlasOS', '-c', 'user.email=atlas@localhost'];
        git(wt, ['add', '-A']);
        git(wt, [...who, 'commit', '--no-verify', '-q', '-m', `AtlasOS: uncommitted work at the end of mandate ${m.id}`]);
      }
      commits = (gitOut(wt, ['log', '--oneline', '--no-decorate', `${m.base}..HEAD`]) ?? '').split('\n').filter(Boolean);
      stats = numstat(wt, `${m.base}..HEAD`);
    }
    const s = m.session ? this.d.store.sessions.get(m.session) : undefined;
    const items = m.session ? this.d.store.items(m.session) : [];
    const minutes = Math.round(((m.endedAt ?? this.now()) - m.grantedAt) / 60_000);
    lines.push(`# Review: ${s?.task ?? s?.title ?? m.projectName}`, '');
    lines.push(`Mandate ${m.id} on branch \`${m.branch}\`, ${minutes} of ${m.minutes} minutes, ended because ${m.endReason ?? m.state}.`);
    if (wt) lines.push(`Worktree: \`${wt}\`. Nothing was pushed; pushing stays with the owner.`);
    lines.push('', '## What was done', '');
    if (commits.length) for (const c of commits.slice(0, 30)) lines.push(`- ${c}`);
    else lines.push('- No commits on the branch.');
    if (leftover) lines.push('- Uncommitted changes were committed by AtlasOS at the end so nothing is lost.');
    const done = doneSummary(items);
    for (const d of done) lines.push(`- ${d}`);
    const last = [...items].reverse().find((i) => (i.type === 'result' || i.type === 'assistant') && !i.parentItem && i.text?.trim());
    if (last?.text) lines.push('', '**Agent\'s last message:**', '', quote(last.text, 1500));
    lines.push('', '## Parked questions', '');
    if (m.parked.length) for (const p of m.parked) lines.push(`- ${new Date(p.ts).toISOString().slice(11, 16)} ${p.question}`);
    else lines.push('- None.');
    lines.push('', '## Tests', '');
    const tests = testRuns(items);
    if (tests.length) for (const t of tests) lines.push(`- \`${t.command}\`: ${t.status}${t.tail ? `\n\n${quote(t.tail, 600)}` : ''}`);
    else lines.push('- No test run was seen in this session.');
    lines.push('', '## Diff by area', '');
    if (stats.length) {
      const areas = this.areaOf(m);
      const by = new Map<string, { files: number; added: number; deleted: number; list: string[] }>();
      for (const st of stats) {
        const a = areas(st.file);
        const e = by.get(a) ?? { files: 0, added: 0, deleted: 0, list: [] };
        e.files++; e.added += st.added; e.deleted += st.deleted;
        if (e.list.length < 8) e.list.push(st.file);
        by.set(a, e);
      }
      lines.push('| Area | Files | + | − |', '|---|---:|---:|---:|');
      for (const [a, e] of [...by.entries()].sort((x, y) => y[1].added + y[1].deleted - x[1].added - x[1].deleted)) lines.push(`| ${a} | ${e.files} | ${e.added} | ${e.deleted} |`);
      lines.push('');
      for (const [a, e] of by) lines.push(`- **${a}**: ${e.list.join(', ')}${e.files > e.list.length ? ', …' : ''}`);
    } else lines.push('- No changes against the start of the branch.');
    lines.push('', '## Next', '', `Look through \`git diff ${m.base.slice(0, 10)}..${m.branch}\`, then merge or push the branch yourself. When you are done with the worktree, remove it (mandate.cleanup).`);
    return lines.join('\n');
  }

  /** area of a repository-relative file: declared areas of the project first, else its top folder */
  private areaOf(m: MandateRecord): (file: string) => string {
    const areas = m.projectThing ? this.d.store.children(m.projectThing).filter((t) => t.kind === 'area' && typeof t.attrs.path === 'string') : [];
    const top = gitOut(m.projectPath, ['rev-parse', '--show-toplevel']) ?? m.projectPath;
    return (file) => {
      const abs = resolve(top, file);
      let best: { name: string; len: number } | undefined;
      for (const a of areas) {
        const p = resolve(m.projectPath, String(a.attrs.path));
        if (isInside(p, abs) && (!best || p.length > best.len)) best = { name: a.name, len: p.length };
      }
      if (best) return best.name;
      const parts = file.split('/');
      return parts.length > 1 ? parts[0] : '(top level)';
    };
  }

  toPublic(m: MandateRecord): Mandate & Record<string, Json | undefined> {
    const u = m.state === 'active' ? this.usage(m) : undefined;
    return {
      id: m.id, session: m.session, state: m.state, grantedAt: m.grantedAt, endsAt: m.endsAt, parked: m.parked,
      worktree: m.worktree, cwd: m.cwd, scope: m.scope, minutes: m.minutes, budget: m.budget, quiet: m.quiet,
      branch: m.branch, project: m.projectThing ?? m.projectPath, endReason: m.endReason, review: m.review,
      used: u ? { turns: u.turns, tokens: u.tokens } : undefined,
    } as Mandate & Record<string, Json | undefined>;
  }
}

const quote = (text: string, max: number) => {
  const t = text.trim();
  return (t.length > max ? t.slice(0, max - 1) + '…' : t).split('\n').map((l) => `> ${l}`).join('\n');
};

function commandOf(i: Item): string {
  const input = i.tool?.input as Record<string, Json> | undefined;
  const c = input && typeof input === 'object' && !Array.isArray(input) ? (input.command ?? input.cmd) : undefined;
  return Array.isArray(c) ? c.join(' ') : typeof c === 'string' ? c : '';
}

const TEST_RE = /\b(test|tests|pytest|vitest|jest|mocha|ctest|cargo\s+test|go\s+test|dotnet\s+test|tox|nox|phpunit|rspec|--test)\b/i;

export function testRuns(items: Item[]): { command: string; status: string; tail?: string }[] {
  const out: { command: string; status: string; tail?: string }[] = [];
  for (const i of items) {
    if (i.type !== 'tool' || !i.tool) continue;
    const cmd = commandOf(i);
    if (!cmd || !TEST_RE.test(cmd)) continue;
    const status = i.tool.status === 'ok' ? 'passed (exit 0)' : i.tool.status === 'error' ? 'failed' : i.tool.status === 'denied' ? 'not run (denied)' : 'still running';
    const tail = i.tool.output?.trim().split('\n').slice(-6).join('\n');
    out.push({ command: cmd.length > 120 ? cmd.slice(0, 119) + '…' : cmd, status, tail });
  }
  return out.slice(-5);
}

export function doneSummary(items: Item[]): string[] {
  const files = new Set<string>();
  let edits = 0, commands = 0, denied = 0;
  for (const i of items) {
    if (i.type !== 'tool' || !i.tool) continue;
    if (i.tool.status === 'denied') denied++;
    if (commandOf(i)) commands++;
    else if (i.tool.status === 'ok' && i.tool.files?.length && /edit|write|patch|create|multi/i.test(i.tool.name)) { edits++; for (const f of i.tool.files) files.add(f); }
  }
  const out: string[] = [];
  if (edits) out.push(`${edits} edit(s) to ${files.size} file(s)`);
  if (commands) out.push(`${commands} command(s) run`);
  if (denied) out.push(`${denied} tool call(s) refused or parked`);
  return out;
}
