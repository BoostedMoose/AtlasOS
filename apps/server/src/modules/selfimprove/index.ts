// Self-improvement: proposals for new modules, panels and fixes of AtlasOS itself. A proposal is a file;
// building one dispatches an agent with a mandate (own git worktree and branch, no push); the server checks
// the branch itself; only the owner's accept merges it. Nothing reaches running code without that accept.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Json, Session } from '@atlas/protocol';
import { SNOOZE_MS } from '@atlas/protocol';
import { fitModel } from '../../kernel/modelname.ts';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { CONFIG_FILE, DATA_DIR, ROOT } from '../../kernel/config.ts';
import { createHash } from 'node:crypto';
import { buildWeb, CHECK_SCRIPT, findUp, linkDeps, moduleDirs, passed, removeLink, runChecks, unlinkInside } from './check.ts';
import { Git } from './git.ts';
import { create, move, parse, serialize, STATUS_LABEL, titleKey, toPublic, TransitionError } from './proposal.ts';
import type { Proposal, Review, Status } from './proposal.ts';
import { buildTask, parseIdeas, proposalOfTask, SUGGEST_SYSTEM, suggestPrompt } from './prompts.ts';

/** the AtlasOS checkout that proposals change; tests point it at a clone */
const SELF = resolve(process.env.ATLAS_SELF ?? ROOT);
/** where proposal files live, in the AtlasOS folder */
const DIR = resolve(process.env.ATLAS_PROPOSALS ?? join(ROOT, 'proposals'));

const LIVE = new Set(['starting', 'running', 'waiting']);
const ORDER: Record<Status, number> = { ready: 0, building: 1, failed: 2, suggested: 3, accepted: 4, dismissed: 5 };

interface MandateInfo { id: string; state: string; branch?: string; worktree?: string; review?: string }

function setup(ctx: ModuleContext) {
  const { store, log } = ctx;
  const git = new Git(() => ctx.config.value.git);
  const scratch = join(ctx.dataDir(), 'checks');
  const linksFile = join(ctx.dataDir(), 'links.json');

  // ───────── files ─────────
  const cache = new Map<string, { mtime: number; size: number; p: Proposal }>();
  const reported = new Set<string>();

  function scan(): Proposal[] {
    let names: string[] = [];
    try { names = readdirSync(DIR).filter((n) => n.endsWith('.md')); } catch { /* no proposals yet */ }
    const seen = new Set<string>();
    for (const name of names) {
      const file = join(DIR, name);
      seen.add(file);
      let st;
      try { st = statSync(file); } catch { continue; }
      const old = cache.get(file);
      if (old && old.mtime === st.mtimeMs && old.size === st.size) continue;
      try {
        const p = parse(readFileSync(file, 'utf8'), name.replace(/\.md$/, ''));
        cache.set(file, { mtime: st.mtimeMs, size: st.size, p });
        store.clear(`proposal-file:${name}`);
      } catch (e) {
        cache.delete(file);
        const key = `${file}:${st.mtimeMs}`;
        if (!reported.has(key)) {
          reported.add(key);
          store.notice(`Proposal ${name} could not be read`, `${file}: ${(e as Error).message}. It is left out until the file is fixed.`, projectThing(), { level: 3, key: `proposal-file:${name}` });
        }
      }
    }
    for (const file of [...cache.keys()]) if (!seen.has(file)) cache.delete(file);
    return [...cache.values()].map((c) => c.p);
  }

  function save(p: Proposal) {
    mkdirSync(DIR, { recursive: true });
    const file = join(DIR, `${p.id}.md`);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, serialize(p));
    renameSync(tmp, file);
    const st = statSync(file);
    cache.set(file, { mtime: st.mtimeMs, size: st.size, p });
  }

  function need(id: unknown): Proposal {
    const ref = String(id ?? '').trim();
    const list = scan();
    const p = list.find((x) => x.id === ref) ?? list.find((x) => titleKey(x.title) === titleKey(ref));
    if (!p) throw new ActionError(`There is no proposal "${ref}". proposal.list shows them.`);
    return p;
  }

  const projectThing = () => ctx.use('projects')?.forPath(SELF)?.id;

  function step(p: Proposal, to: Status, by: string, note?: string) {
    try { move(p, to, by, note); } catch (e) { if (e instanceof TransitionError) throw new ActionError(e.message); throw e; }
    save(p);
    store.emit(`proposal.${to}`, { thing: projectThing(), text: `${p.title}: ${STATUS_LABEL[to]}`, data: { proposal: p.id, status: to } });
  }

  // ───────── attention: one item per suggestion batch, one per review ─────────
  interface Mine { item: string; proposal?: string; batch?: boolean }
  const mine = new Map<string, Mine>();
  for (const a of store.attention.values()) {
    if (a.kind !== 'proposal') continue;
    if (typeof a.data?.proposal === 'string') mine.set(a.id, { item: a.id, proposal: a.data.proposal });
    else if (a.data?.batch) mine.set(a.id, { item: a.id, batch: true });
  }
  function withdraw(match: (m: Mine) => boolean) {
    for (const [id, m] of [...mine]) if (match(m)) { mine.delete(id); store.withdrawAttention(id); }
  }
  store.on('attention.resolved', (e) => {
    const id = typeof e.data?.id === 'string' ? e.data.id : '';
    if (!mine.has(id)) return;
    mine.delete(id);
    if (e.data?.resolution === 'open') store.ui({ c: 'panel', panel: 'proposals' });
  });
  // a finished build stays on the list until it is accepted, dismissed or built again
  store.on('attention.opened', (e) => { if (mine.has(String(e.data?.id))) store.ui({ c: 'panel', panel: 'proposals' }); });

  // ───────── dependencies in worktrees ─────────
  const depsSource = () => [join(SELF, 'node_modules'), join(ROOT, 'node_modules')].find((d) => existsSync(join(d, 'typescript', 'package.json'))) ?? join(ROOT, 'node_modules');
  const readLinks = (): string[] => { try { return JSON.parse(readFileSync(linksFile, 'utf8')) as string[]; } catch { return []; } };
  function prepareDeps(worktree: string) {
    try {
      const l = linkDeps(worktree, depsSource());
      if (l.parent && !readLinks().includes(l.parent)) writeFileSync(linksFile, JSON.stringify([...readLinks(), l.parent]));
    } catch (e) {
      log.warn('could not link the dependencies into the worktree:', (e as Error).message);
    }
  }
  /** shared links next to the worktrees go once no build or check needs them */
  function releaseLinks() {
    if (settling.size || scan().some((p) => p.status === 'building')) return;
    const left = readLinks().filter((l) => !removeLink(l));
    writeFileSync(linksFile, JSON.stringify(left));
  }

  // ───────── agent runs and mandates ─────────
  async function mandate(id: string | undefined): Promise<MandateInfo | undefined> {
    if (!id || !ctx.actions.has('mandate.list')) return undefined;
    const list = (await ctx.call('mandate.list', {}, { kind: 'system' })) as unknown as MandateInfo[];
    return Array.isArray(list) ? list.find((m) => m.id === id) : undefined;
  }

  // the worktree exists from the moment the mandate is granted, before the agent's first step
  store.on('mandate.granted', (e) => {
    const sid = typeof e.data?.session === 'string' ? e.data.session : '';
    const s = store.sessions.get(sid);
    const pid = s ? proposalOfTask(s.task ?? s.title) : undefined;
    if (!pid) return;
    const p = scan().find((x) => x.id === pid);
    const wt = typeof e.data?.worktree === 'string' ? e.data.worktree : undefined;
    if (!p || !wt) return;
    p.session = sid;
    p.mandate = typeof e.data?.mandate === 'string' ? e.data.mandate : p.mandate;
    p.branch = typeof e.data?.branch === 'string' ? e.data.branch : p.branch;
    p.worktree = wt;
    p.base = git.head(wt) ?? p.base;
    save(p);
    prepareDeps(wt);
    // the agent is asked to commit; without a git identity on this machine that would fail, so the worktree gets one
    // (only with per-worktree config, which the mandate turns on; otherwise this would land in the owner's repository config)
    if (!git.out(wt, ['config', '--get', 'user.email']) && git.out(wt, ['config', '--get', 'extensions.worktreeConfig']) === 'true') {
      git.run(wt, ['config', '--worktree', 'user.name', 'AtlasOS agent']);
      git.run(wt, ['config', '--worktree', 'user.email', 'agent@atlasos.invalid']);
    }
  });

  // A mandate is over once the harness has committed what was left, published its review and said so
  // (mandate.ended). Mandates that ended while the server was down are over by definition; a mandate that
  // stays inactive without that event (its review failed) counts as over after a minute.
  const ended = new Set<string>();
  const inactiveSince = new Map<string, number>();
  store.on('mandate.ended', (e) => { if (typeof e.data?.mandate === 'string') ended.add(e.data.mandate); });

  const settling = new Set<string>();
  /** proposals whose agent is being started right now: no session or mandate is known yet, which must not read as "ended" */
  const dispatching = new Set<string>();
  async function settle(p: Proposal, atStart = false) {
    if (p.status !== 'building' || settling.has(p.id) || dispatching.has(p.id)) return;
    const s = p.session ? store.sessions.get(p.session) : undefined;
    if (s && LIVE.has(s.state)) return;
    // Another AtlasOS on this checkout (a test instance with its own data folder) reads the same proposal files
    // but does not know the session: the build is not this server's to judge.
    if (p.session && !s) return;
    if (!p.session && !atStart && Date.now() - p.updated < 120_000) return;
    const m = await mandate(p.mandate);
    if (m?.state === 'active') return;
    if (m && !ended.has(m.id) && !atStart) {
      const since = inactiveSince.get(m.id) ?? Date.now();
      inactiveSince.set(m.id, since);
      if (Date.now() - since < 60_000) return;
    }
    settling.add(p.id);
    log.info(`${p.id}: build over (session ${p.session ?? 'none'} ${s?.state ?? 'not known'}, mandate ${p.mandate ?? 'none'} ${m?.state ?? 'not known'}); reviewing`);
    try {
      await review(p, m);
    } catch (e) {
      log.warn('review failed', e);
      p.outcome = `The review could not be made: ${(e as Error).message}`;
      step(p, 'failed', 'system', p.outcome);
    } finally {
      settling.delete(p.id);
      releaseLinks();
    }
  }

  function agentSummary(s: Session | undefined): string {
    if (!s) return '';
    const items = store.items(s.id);
    const last = [...items].reverse().find((i) => (i.type === 'result' || i.type === 'assistant') && !i.parentItem && i.text?.trim());
    const err = [...items].reverse().find((i) => i.type === 'error' && i.text?.trim());
    return (last?.text ?? err?.text ?? '').trim().slice(0, 4000);
  }

  /** Look at the branch, run the checks in the worktree, and put the proposal up for review (or mark it failed). */
  async function review(p: Proposal, m?: MandateInfo) {
    const s = p.session ? store.sessions.get(p.session) : undefined;
    const summary = agentSummary(s);
    const agent = { session: p.session ?? '', state: s?.state ?? 'unknown', summary };
    const branch = p.branch;
    const head = branch ? git.head(SELF, branch) : undefined;
    if (!branch || !p.base || !head) {
      p.outcome = `The build did not leave a branch to review${s?.state === 'failed' ? ` (the agent failed: ${s.step ?? 'see its run'})` : ''}.`;
      p.review = { at: Date.now(), branch: branch ?? '', base: p.base ?? '', head: head ?? '', commits: [], files: [], checks: [], passed: false, agent };
      step(p, 'failed', 'system', p.outcome);
      return announce(p, `Build failed: ${p.title}`, p.outcome);
    }
    const files = git.changes(SELF, p.base, head);
    const commits = git.commits(SELF, p.base, head);
    const base: Omit<Review, 'checks' | 'passed'> = { at: Date.now(), branch, base: p.base, head, commits, files, agent, ...(m?.review ? { sheet: m.review } : {}) };
    if (!files.length) {
      p.outcome = `The agent ended (${agent.state}) without changing anything on its branch.`;
      p.review = { ...base, checks: [], passed: false, note: p.outcome };
      if (p.status !== 'building') return save(p);
      step(p, 'failed', 'system', p.outcome);
      return announce(p, `Build failed: ${p.title}`, `${p.outcome} Build it again or dismiss it in Proposals.`);
    }
    const wt = p.worktree && existsSync(p.worktree) ? p.worktree : undefined;
    const notes: string[] = [];
    if (s?.state === 'failed') notes.push(`The agent's run failed (${s.step ?? 'see its run'}); what it committed is checked anyway.`);
    if (s?.state === 'stopped') notes.push('The agent was stopped before it finished; what it committed is checked anyway.');
    let checks: Review['checks'] = [];
    if (!wt) {
      checks = [{ name: 'worktree', command: '', level: 'fail', seconds: 0, summary: 'The worktree of this build is gone, so nothing could be checked. Dismiss the proposal and build it again.' }];
    } else {
      const dirty = (git.out(wt, ['status', '--porcelain']) ?? '').split('\n').filter((l) => l.trim() && !/node_modules/.test(l));
      if (dirty.length) notes.push(`The worktree has ${dirty.length} uncommitted change(s); the checks saw them, the branch does not contain them.`);
      prepareDeps(wt);
      const known = ((await ctx.call('modules.list', {}, { kind: 'system' })) as unknown as { id: string }[]).map((x) => x.id);
      const changed = files.map((f) => f.file);
      try {
        // the checks run code from the branch with the server's rights: note what must not change while they run
        const before = guarded();
        checks = await runChecks({
          root: wt, files: changed, ownFoldersOnly: p.kind !== 'improvement', knownModules: known,
          newDirs: moduleDirs(changed).filter((d) => !git.existedAt(SELF, p.base!, d)), scratch,
          onStep: (name) => log.info(`${p.id}: ${name}`),
        });
        const after = guarded();
        const touched = Object.keys(before).filter((k) => before[k] !== after[k]);
        if (touched.length) {
          checks.push({ name: 'outside changes', command: 'compare before and after the checks', level: 'fail', seconds: 0, summary: `while the checks ran, this changed outside the worktree: ${touched.join(', ')}. Code from the branch may have done it. Look before you accept anything.` });
          store.notice('A proposal\'s checks changed files outside its worktree', `While the checks of "${p.title}" ran, this changed: ${touched.join(', ')}. Code from the branch may have done it; look at these before you restart AtlasOS or accept the proposal.`, projectThing(), { level: 1, key: `proposal-touched:${p.id}` });
        }
      } finally {
        if (!unlinkInside(wt)) log.warn(`links in ${wt} could not all be removed`);
      }
    }
    const ok = passed(checks);
    p.review = { ...base, checks, passed: ok, ...(notes.length ? { note: notes.join(' ') } : {}) };
    p.outcome = undefined;
    const failed = checks.filter((c) => c.level === 'fail').map((c) => c.name);
    step(p, 'ready', 'system', ok ? 'checks passed' : `checks failed: ${failed.join(', ')}`);
    announce(p, `Ready for review: ${p.title}`, `${ok ? 'All checks passed' : `Checks failed: ${failed.join(', ')}`}. ${files.length} file(s) changed on branch \`${branch}\`. Accept or dismiss it in Proposals.`);
  }

  /** What code from a branch must not touch while its checks run: the main checkout, the settings and the sign-in data. */
  function guarded(): Record<string, string> {
    const hash = (file: string) => { try { return createHash('sha256').update(readFileSync(file)).digest('hex'); } catch { return 'missing'; } };
    return {
      'the main checkout of AtlasOS': `${git.head(SELF) ?? ''}\n${git.out(SELF, ['status', '--porcelain']) ?? ''}`,
      'the settings file': hash(CONFIG_FILE),
      'the sign-in data': hash(join(DATA_DIR, 'access', 'access.json')),
    };
  }

  /** the harness's mandate review is replaced by the proposal's own item, which leads to accept or dismiss */
  function dropMandateReview(p: Proposal) {
    for (const a of [...store.attention.values()]) {
      if (a.kind === 'review' && p.mandate && a.data?.mandate === p.mandate) store.withdrawAttention(a.id);
    }
  }

  function announce(p: Proposal, title: string, detail: string, quiet = false) {
    dropMandateReview(p);
    const { item } = store.ask({
      kind: 'proposal', title, detail, thing: projectThing(), session: p.session, key: `proposal:${p.id}`, level: 2,
      options: [{ id: 'open', label: 'Open', style: 'primary', keep: true }, { id: 'later', label: 'Later', style: 'plain', snoozeMs: SNOOZE_MS }],
      data: { proposal: p.id, ...(quiet ? { quiet: true } : {}) },
    });
    withdraw((x) => x.proposal === p.id && x.item !== item.id);
    mine.set(item.id, { proposal: p.id, item: item.id });
  }

  /** Remove the worktree (links first) and, if asked, the branch when it holds no commits. */
  function cleanup(p: Proposal, opts: { force: boolean; deleteEmpty: boolean }): string[] {
    const notes: string[] = [];
    if (p.worktree && existsSync(p.worktree)) {
      if (!unlinkInside(p.worktree)) {
        notes.push(`The worktree ${p.worktree} was left in place: links to the dependencies inside it could not be removed.`);
        return notes;
      }
      const r = git.removeWorktree(SELF, p.worktree, opts.force);
      if (!r.ok && existsSync(p.worktree)) notes.push(`The worktree ${p.worktree} was left in place (${r.err.split('\n')[0]}).`);
    }
    if (p.branch && git.branchExists(SELF, p.branch)) {
      const head = git.head(SELF, p.branch);
      const empty = !!p.base && !!head && (head === p.base || !git.commits(SELF, p.base, head).length);
      const stillUsed = !!p.worktree && existsSync(p.worktree);
      if (opts.deleteEmpty && empty && !stillUsed) {
        const r = git.deleteBranch(SELF, p.branch);
        notes.push(r.ok ? `Branch ${p.branch} had no commits and was deleted.` : `Branch ${p.branch} could not be deleted (${r.err.split('\n')[0]}).`);
      } else if (opts.deleteEmpty) {
        notes.push(`Branch ${p.branch} keeps its commits; delete it with \`git branch -D ${p.branch}\` when you no longer need it.`);
      }
    }
    releaseLinks();
    return notes;
  }

  async function stopBuild(p: Proposal) {
    const agents = ctx.use('agents');
    const s = p.session ? store.sessions.get(p.session) : undefined;
    if (agents && s && LIVE.has(s.state)) await agents.stop(s.id).catch((e) => log.warn('stop failed', e));
    for (let i = 0; i < 40; i++) {
      const m = await mandate(p.mandate);
      if (!m || m.state !== 'active') return;
      if (i === 10) await ctx.call('mandate.revoke', { id: m.id }, { kind: 'system' }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  // ───────── building ─────────
  function branchFor(p: Proposal, attempt: number) {
    let name = `proposal/${p.id}${attempt > 1 ? `-${attempt}` : ''}`;
    for (let n = attempt; git.branchExists(SELF, name); n++) name = `proposal/${p.id}-${n + 1}`;
    return name;
  }

  function guideText(): string | null {
    for (const f of [join(SELF, 'docs', 'MODULES.md'), join(ROOT, 'docs', 'MODULES.md')]) {
      try { return readFileSync(f, 'utf8'); } catch { /* next */ }
    }
    return null;
  }

  function checkCommand(base: string, own: boolean): string {
    if (git.existedAt(SELF, 'HEAD', CHECK_SCRIPT)) return `node ${CHECK_SCRIPT} --base ${base.slice(0, 12)}${own ? ' --own-folders' : ''}`;
    const tsc = findUp(SELF, join('node_modules', 'typescript', 'bin', 'tsc')) ?? 'node_modules/typescript/bin/tsc';
    return `node "${tsc.replace(/\\/g, '/')}" -p apps/server --noEmit\` and \`node --test <your test files>`;
  }

  async function build(p: Proposal, provider: string, minutes: number, more: { model?: string; effort?: string; turns?: number } = {}) {
    const agents = ctx.use('agents');
    if (!agents) throw new ActionError('The agent runtime is not loaded, so nothing can be built.');
    if (!ctx.actions.has('mandate.grant')) throw new ActionError('The harness module is not loaded. Builds need its mandates (own worktree and branch, no push); start AtlasOS with the harness.');
    if (!git.isRepo(SELF)) throw new ActionError(`${SELF} is not a git repository with a commit, so there is no branch to build on. Make AtlasOS a repository (git init, first commit) first.`);
    if (p.status === 'failed') {
      const notes = cleanup(p, { force: true, deleteEmpty: true });
      if (notes.some((n) => n.includes('left in place'))) throw new ActionError(`The previous attempt could not be cleaned up: ${notes.join(' ')}`);
    }
    const attempt = (p.attempt ?? 0) + 1;
    const branch = branchFor(p, attempt);
    const baseNow = git.head(SELF)!;
    const own = p.kind !== 'improvement';
    const task = buildTask({ proposal: p, branch, base: baseNow, guide: guideText(), checkCommand: checkCommand(baseNow, own) });
    Object.assign(p, { attempt, provider, branch, base: baseNow, session: undefined, mandate: undefined, worktree: undefined, review: undefined, outcome: undefined });
    withdraw((x) => x.proposal === p.id);
    step(p, 'building', 'owner', `provider ${provider}, branch ${branch}`);
    let session: Session;
    dispatching.add(p.id);
    try {
      session = await agents.dispatch({
        project: SELF, provider, task, model: more.model, effort: more.effort,
        mandate: { quiet: true, scope: { project: SELF, branch, milestone: p.title.slice(0, 60) }, minutes, budget: provider === 'local' ? { kind: 'local-only' } : { kind: 'turns', amount: more.turns ?? 80 } },
      }, 'owner');
    } catch (e) {
      const fresh = scan().find((x) => x.id === p.id) ?? p;
      fresh.outcome = `The agent could not start: ${(e as Error).message}`;
      step(fresh, 'failed', 'system', fresh.outcome);
      dispatching.delete(p.id);
      throw new ActionError(fresh.outcome);
    }
    const fresh = scan().find((x) => x.id === p.id) ?? p;
    fresh.session = session.id;
    fresh.mandate = session.mandate ?? fresh.mandate;
    save(fresh);
    dispatching.delete(p.id);
    return fresh;
  }

  // ───────── accepting ─────────
  async function accept(p: Proposal, force: boolean) {
    if (p.status !== 'ready') throw new ActionError(`"${p.title}" is ${STATUS_LABEL[p.status]}; only a proposal that is ready for review can be accepted.`);
    const s = p.session ? store.sessions.get(p.session) : undefined;
    if (s && LIVE.has(s.state)) throw new ActionError('Its agent is working again. Wait until it has finished, run the checks again, then accept.');
    const r = p.review;
    if (!r || !p.branch) throw new ActionError('There is no review of this proposal yet. Run its checks first (proposal.check).');
    if (!r.passed && !force) {
      const failed = r.checks.filter((c) => c.level === 'fail').map((c) => `${c.name} (${c.summary})`);
      throw new ActionError(`The checks failed: ${failed.join('; ')}. Accepting merges code that does not pass them. Accept again with force to merge anyway.`);
    }
    const head = git.head(SELF, p.branch);
    if (head !== r.head) throw new ActionError(`The branch ${p.branch} changed after the checks ran (now ${(head ?? 'gone').slice(0, 10)}, checked ${r.head.slice(0, 10)}). Run the checks again, then accept.`);
    const m = git.merge(SELF, p.branch, `Accept proposal ${p.id}: ${p.title}`);
    if (!m.ok) throw new ActionError(m.reason);
    const changed = r.files.map((f) => f.file);
    const server = changed.some((f) => /^(modules\/|apps\/server\/|packages\/)/.test(f));
    const web = changed.some((f) => /^(apps\/web\/|packages\/)/.test(f));
    // the server looks files of the web app up per request, so a rebuild goes live without a restart
    const built = web && m.how !== 'already merged' ? await buildWeb(SELF) : undefined;
    const webLine = !web ? '' : built?.ok ? 'The web app was rebuilt; reload the page to see it.'
      : built ? `The web app could not be rebuilt (${(built.output ?? '').split('\n').filter(Boolean).pop() ?? 'unknown error'}); the old one is still served. Run npm run build by hand.`
      : 'Rebuild the web app (npm run build) if it is not up to date.';
    const live = server && web ? `${webLine} The server part goes live when AtlasOS restarts (it loads modules at start).`
      : web ? webLine
      : server ? 'It goes live when AtlasOS restarts (the server loads modules at start).'
      : 'Nothing that runs changed; there is nothing to restart.';
    p.merged = m.commit;
    // files the checks or tests left behind do not hold the worktree back; changes to tracked files do
    const dirty = p.worktree && existsSync(p.worktree) ? (git.out(p.worktree, ['status', '--porcelain']) ?? '').split('\n').filter(Boolean) : [];
    const notes = cleanup(p, { force: dirty.every((l) => l.startsWith('??')), deleteEmpty: false });
    p.outcome = `${m.how === 'already merged' ? `Already contained in ${m.into}` : `Merged into ${m.into} (${m.how}, ${m.commit.slice(0, 10)})`}. ${live}${notes.length ? ' ' + notes.join(' ') : ''}`;
    step(p, 'accepted', 'owner', `${m.how} into ${m.into}`);
    withdraw((x) => x.proposal === p.id);
    return { merged: m.commit, how: m.how, into: m.into, restart: server, rebuildWeb: web, message: p.outcome };
  }

  // ───────── suggestions ─────────
  let suggesting = false;
  async function suggest() {
    if (suggesting) throw new ActionError('Ideas are already being collected.');
    const lm = ctx.use('localModel');
    if (!lm) throw new ActionError('The local model module is not loaded, so no ideas can be suggested. Add one yourself with a title and a few sentences.');
    suggesting = true;
    try {
      const all = scan();
      const modules = ((await ctx.call('modules.list', {}, { kind: 'system' })) ?? []) as unknown as { id: string; name: string; description?: string; ok: boolean }[];
      const failures = [
        ...[...store.attention.values()].filter((a) => a.kind === 'notice').map((a) => `${a.title}${a.detail ? `: ${a.detail}` : ''}`),
        ...store.recentEvents(400, undefined, true).filter((e) => /fail|error/i.test(e.type) || /could not|failed/i.test(e.text ?? '')).slice(-15).map((e) => `${e.type}: ${e.text ?? ''}`),
      ];
      let todos: string[] = [];
      if (ctx.actions.has('todo.list')) {
        const list = (await ctx.call('todo.list', {}, { kind: 'system' }).catch(() => [])) as unknown as { text?: string; done?: boolean }[];
        if (Array.isArray(list)) todos = list.filter((t) => !t.done && t.text).map((t) => String(t.text));
      }
      let panels: string[] = [];
      try { panels = readdirSync(join(SELF, 'apps', 'web', 'src', 'panels'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* no web app here */ }
      const prompt = suggestPrompt({
        modules, actions: ctx.actions.list().map((a) => ({ name: a.name, module: a.module })), failures, todos, panels,
        proposals: all.map((p) => ({ title: p.title, status: p.status })),
      });
      const raw = await lm.utility(prompt, { purpose: 'Suggest improvements to AtlasOS', system: SUGGEST_SYSTEM, json: true, maxTokens: 1500 });
      if (raw === null) throw new ActionError('The local model did not answer (it is not running, or another app holds the GPU). Try again later, or add an idea yourself.');
      const ideas = parseIdeas(raw, all.map((p) => p.title));
      const added: Proposal[] = [];
      for (const idea of ideas) {
        const p = create({ title: idea.title, text: idea.change, why: idea.why, kind: idea.kind, size: idea.size, source: 'model' });
        save(p);
        added.push(p);
        store.emit('proposal.suggested', { thing: projectThing(), text: p.title, data: { proposal: p.id, status: p.status } });
      }
      if (added.length) {
        withdraw((x) => !!x.batch);
        const { item } = store.ask({
          kind: 'proposal', title: `${added.length} new idea${added.length === 1 ? '' : 's'} for AtlasOS`, thing: projectThing(), level: 3,
          detail: added.map((p) => `- ${p.title}`).join('\n'),
          options: [{ id: 'open', label: 'Show', style: 'primary' }, { id: 'later', label: 'Later', style: 'plain', snoozeMs: SNOOZE_MS }],
          data: { batch: true, proposals: added.map((p) => p.id) },
        });
        mine.set(item.id, { item: item.id, batch: true });
      }
      return {
        added: added.map(toPublic) as unknown as Json,
        message: added.length ? `${added.length} idea(s) added as suggested proposals.` : 'The local model had no new idea that is concrete and small enough.',
      };
    } finally {
      suggesting = false;
    }
  }

  // ───────── actions ─────────
  const idParam = { id: { type: 'string' as const, description: 'proposal id (p-…) or its exact title' } };
  const sourceOf = (c: Caller) => (c.kind === 'core' ? 'core' : c.kind === 'agent' ? 'model' : 'owner') as Proposal['source'];
  const withSession = (p: Proposal) => {
    const s = p.session ? store.sessions.get(p.session) : undefined;
    return { ...toPublic(p), sessionState: s?.state ?? null, sessionStep: s?.step ?? null } as unknown as Json;
  };

  ctx.action({
    name: 'proposal.list',
    description: 'List the proposals for improving AtlasOS itself (new modules, panels, fixes): ready for review first, then building, failed, suggested; accepted and dismissed last.',
    params: { type: 'object', properties: { status: { type: 'string', description: 'only this status', enum: ['suggested', 'building', 'ready', 'accepted', 'dismissed', 'failed'] } } },
    handler: (p) => scan()
      .filter((x) => !p.status || x.status === p.status)
      .sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.updated - a.updated)
      .map((x) => {
        const s = x.session ? store.sessions.get(x.session) : undefined;
        return {
          id: x.id, title: x.title, status: x.status, statusLabel: STATUS_LABEL[x.status], kind: x.kind, size: x.size, source: x.source,
          updated: x.updated, branch: x.branch ?? null, session: x.session ?? null, sessionState: s?.state ?? null,
          passed: x.review ? x.review.passed : null, files: x.review?.files.length ?? null,
        };
      }) as unknown as Json,
  });
  ctx.action({
    name: 'proposal.get',
    description: 'One proposal with its text, status, branch, history and review (changed files, check results, the agent\'s summary).',
    params: { type: 'object', properties: idParam, required: ['id'] },
    handler: (p) => withSession(need(p.id)),
  });
  ctx.action({
    name: 'proposal.add',
    description: 'Write down an idea for a new module, panel or improvement of AtlasOS itself as a proposal. It is only an idea: nothing is built until the owner presses Build.',
    params: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'short title, starting with a verb, e.g. "Add a panel that shows disk usage per place"' },
        text: { type: 'string', description: 'what it would change: what it does, which actions or views, in a few sentences' },
        why: { type: 'string', description: 'why it is worth having (optional)' },
        kind: { type: 'string', description: 'module, panel or improvement (guessed from the text when left out)', enum: ['module', 'panel', 'improvement'] },
        size: { type: 'string', description: 'estimate: small, medium or large', enum: ['small', 'medium', 'large', 'unknown'] },
      },
      required: ['title'],
    },
    handler: (p, caller) => {
      const open = scan().find((x) => titleKey(x.title) === titleKey(String(p.title)) && x.status !== 'dismissed');
      if (open) throw new ActionError(`A proposal with this title already exists (${open.id}, ${STATUS_LABEL[open.status]}).`);
      let prop: Proposal;
      try {
        prop = create({ title: String(p.title), text: p.text ? String(p.text) : '', why: p.why ? String(p.why) : '', kind: p.kind ? String(p.kind) : undefined, size: p.size ? String(p.size) : undefined, source: sourceOf(caller) });
      } catch (e) {
        throw new ActionError((e as Error).message);
      }
      save(prop);
      store.emit('proposal.suggested', { thing: projectThing(), text: prop.title, data: { proposal: prop.id, status: prop.status } });
      return toPublic(prop) as unknown as Json;
    },
  });
  ctx.action({
    name: 'proposal.suggest',
    description: 'Ask the local model for up to three small, concrete ideas to improve AtlasOS, from what it can see (modules, actions, recent failures, open todos). They are added as suggested proposals; one quiet attention item per batch.',
    handler: () => suggest(),
  });
  ctx.action({
    name: 'proposal.build',
    description: 'Build a proposal (owner only): an agent works on AtlasOS in its own git worktree and branch under a mandate (no push), then the server type-checks and tests the branch and puts it up for review. Nothing goes live without proposal.accept.',
    audience: 'owner',
    params: {
      type: 'object',
      properties: {
        ...idParam,
        provider: { type: 'string', description: 'agent provider: local (default), claude or codex' },
        minutes: { type: 'number', description: 'time limit of the mandate (default 90)' },
        model: { type: 'string', description: 'optional model name' },
        effort: { type: 'string', description: 'claude, codex: how hard it works' },
        turns: { type: 'number', description: 'claude, codex: how many turns it may take (default 80)' },
      },
      required: ['id'],
    },
    handler: async (p, caller) => {
      const prop = need(p.id);
      if (prop.status !== 'suggested' && prop.status !== 'failed') throw new ActionError(`"${prop.title}" is ${STATUS_LABEL[prop.status]}; only a suggested or failed proposal can be built.`);
      const minutes = Math.max(5, Math.min(480, Number(p.minutes) || 90));
      const provider = String(p.provider ?? 'local') || 'local';
      const want = p.model ? String(p.model) : undefined;
      return withSession(await build(prop, provider, minutes, {
        model: want && caller.via === 'core' ? (await fitModel(ctx.use, provider, want)).model : want, effort: p.effort ? String(p.effort) : undefined,
        turns: Number(p.turns) > 0 ? Math.min(1000, Math.round(Number(p.turns))) : undefined,
      }));
    },
  });
  ctx.action({
    name: 'proposal.check',
    description: 'Run the checks of a proposal that is ready for review again (owner only): type-check, tests, module load and web build in its worktree.',
    audience: 'owner',
    params: { type: 'object', properties: idParam, required: ['id'] },
    handler: async (p) => {
      const prop = need(p.id);
      if (prop.status !== 'ready') throw new ActionError(`"${prop.title}" is ${STATUS_LABEL[prop.status]}; checks run for proposals that are ready for review.`);
      if (settling.has(prop.id)) throw new ActionError('Its checks are running already.');
      settling.add(prop.id);
      try { await review(prop, await mandate(prop.mandate)); } finally { settling.delete(prop.id); releaseLinks(); }
      return withSession(need(prop.id));
    },
  });
  ctx.action({
    name: 'proposal.accept',
    description: 'Accept a proposal that is ready for review (owner only): merge its branch into the current branch of AtlasOS. Goes live with the next restart. Refuses when the checks failed unless force is set.',
    audience: 'owner',
    params: { type: 'object', properties: { ...idParam, force: { type: 'boolean', description: 'merge even though checks failed' } }, required: ['id'] },
    handler: async (p) => (await accept(need(p.id), p.force === true)) as unknown as Json,
  });
  ctx.action({
    name: 'proposal.dismiss',
    description: 'Dismiss a proposal (owner only). A running build is stopped; its worktree is removed; a branch with commits is kept for the owner to delete, an empty one is deleted.',
    audience: 'owner',
    params: { type: 'object', properties: idParam, required: ['id'] },
    handler: async (p) => {
      const prop = need(p.id);
      if (prop.status === 'accepted' || prop.status === 'dismissed') throw new ActionError(`"${prop.title}" is already ${STATUS_LABEL[prop.status]}.`);
      const wasBuilding = prop.status === 'building';
      step(prop, 'dismissed', 'owner');
      if (wasBuilding) await stopBuild(prop);
      const notes = prop.worktree || prop.branch ? cleanup(prop, { force: true, deleteEmpty: true }) : [];
      prop.outcome = notes.join(' ') || undefined;
      save(prop);
      withdraw((x) => x.proposal === prop.id);
      dropMandateReview(prop);
      return { id: prop.id, status: prop.status, message: prop.outcome ?? 'Dismissed.' } as unknown as Json;
    },
  });

  // ───────── watching builds ─────────
  const watchBuilds = (atStart = false) => {
    for (const p of scan()) if (p.status === 'building') void settle(p, atStart);
  };
  store.on('agent.finished', () => setTimeout(() => watchBuilds(), 0));
  store.on('mandate.ended', () => setTimeout(() => watchBuilds(), 0));
  const timer = setInterval(() => watchBuilds(), 15_000);
  ctx.onStop(() => clearInterval(timer));

  return {
    /** after every module is up: builds that ended while the server was down are reviewed, stale links go */
    ready() {
      for (const p of scan()) if (p.worktree && p.status !== 'building' && existsSync(p.worktree)) unlinkInside(p.worktree);
      releaseLinks();
      // a finished build whose item was closed without a decision is still waiting for one
      const listed = new Set([...mine.values()].map((x) => x.proposal));
      for (const p of scan()) {
        if (p.status === 'ready' && !listed.has(p.id)) announce(p, `Ready for review: ${p.title}`, `${p.review?.passed ? 'All checks passed' : 'Not all checks passed'}. Accept or dismiss it in Proposals.`, true);
      }
      watchBuilds(true);
    },
  };
}

let state: ReturnType<typeof setup> | undefined;

export default defineModule({
  id: 'selfimprove',
  name: 'Self-improvement',
  description: 'Proposals for new modules, panels and fixes of AtlasOS itself: suggested by the owner, Atlas or the local model, built by an agent on a branch, checked by the server, merged only on the owner\'s accept.',
  order: 60,
  setup(ctx) {
    state = setup(ctx);
  },
  ready() {
    state?.ready();
  },
});
