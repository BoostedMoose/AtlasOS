// ?fixture: a repository that exists only here, with invented files, commits, branches and pull requests. Staging,
// committing, switching, pushing and merging change this demo and nothing else.
import type {
  FileDiff, GitBranch, GitCommit, GitDiff, GithubChecks, GithubPull, GithubPullDetail, GitOutgoing, GitStatus, GitWorktree, Json, RunChanges, StatusFile, Thing,
} from '@atlas/protocol';
import { changeOf } from '../ui/diffrows.ts';

const NOW = Date.now(), min = 60_000, h = 60 * min;
const ME = { name: 'Demo Owner', email: 'demo@users.noreply.github.com', public: true };

interface Open { f: FileDiff; staged: boolean }
interface Repo { branch: string; files: Open[]; log: (GitCommit & { files: FileDiff[]; body?: string })[]; branches: GitBranch[]; stashes: (GitStatus['stashes'][number] & { files: Open[] })[]; trees: GitWorktree[]; pushed: Record<string, string> }

const file = (path: string, old: string, now: string, more: Partial<FileDiff> = {}): FileDiff => ({ ...changeOf(path, old, now, true), ...(old ? {} : { state: 'added' }), ...(now ? {} : { state: 'deleted' }), ...more });

const MOTION = `#include "motion.h"\n#include "timer.h"\n\n/* one message, one answer */\nstatic void send(struct motion *m, const uint8_t *msg, size_t len)\n{\n\tbus_write(m->bus, msg, len);\n\tm->waiting = true;\n\ttimer_start(&m->ack, 1000);\n}\n\nstatic void ack_timeout(struct timer *t)\n{\n\tstruct motion *m = owner_of(t);\n\n\tm->waiting = false;\n\tlog_warn("no answer");\n}\n\nvoid motion_stop(struct motion *m)\n{\n\ttimer_stop(&m->ack);\n\tbus_write(m->bus, STOP, sizeof(STOP));\n}\n`;
const MOTION_NEW = MOTION.replace('#include "timer.h"\n', '#include "timer.h"\n#include "options.h"\n').replace('timer_start(&m->ack, 1000);', 'timer_start(&m->ack, MOTION_ACK_MS);')
  .replace('\tm->waiting = false;\n\tlog_warn("no answer");\n', '\tm->waiting = false;\n\tif (++m->missed >= MOTION_MAX_MISSED) {\n\t\tlog_error("the arm did not answer %u times in a row, stopping", m->missed);\n\t\tmotion_stop(m);\n\t\treturn;\n\t}\n\tlog_warn("no answer (%u of %u)", m->missed, MOTION_MAX_MISSED);\n');
const OPTIONS = 'option(WITH_SIM "Build the simulator" OFF)\n';
const TEST = '#include "test.h"\n#include "motion.h"\n\nTEST(stops_after_too_many_misses)\n{\n\tstruct motion m = motion_with_fake_bus();\n\n\tfor (int i = 0; i < MOTION_MAX_MISSED; i++) {\n\t\tmotion_send(&m, HOME);\n\t\tfake_clock_run(MOTION_ACK_MS + 1);\n\t}\n\tASSERT_EQ(last_message(&m), STOP);\n}\n';
const table = (n: number, k: number) => `static const float curve[] = {\n${Array.from({ length: n }, (_, i) => `\t${(Math.sin(i / 90 + k) * 1000).toFixed(3)}f, /* step ${i} */`).join('\n')}\n};\n`;
const README = '# Robot arm\n\nFirmware for a small arm with four joints.\n';

const motion = () => file('src/bus/motion.c', MOTION, MOTION_NEW);
const options = () => file('src/bus/options.cmake', OPTIONS, `${OPTIONS}set(MOTION_ACK_MS 1000 CACHE STRING "How long to wait for an answer, in ms")\nset(MOTION_MAX_MISSED 3 CACHE STRING "Stop after this many missing answers")\n`);
const test = () => file('tests/test_motion.c', '', TEST, { untracked: true });

const commit = (n: number, subject: string, ago: number, files: FileDiff[], more: Partial<Repo['log'][number]> = {}): Repo['log'][number] => {
  const hash = `${n.toString(16).padStart(2, '0')}c41e9`.padEnd(40, '7a3');
  return { hash, short: hash.slice(0, 7), author: ME.name, at: NOW - ago, subject, refs: [], parents: 1, files, ...more };
};

function fresh(): Repo {
  const log = [
    commit(9, 'Motion: the timeout is a build option', 40 * min, [options()], { body: 'The other timeouts are build options already, so this one follows them.\nDefault as before: 1000 ms.' }),
    commit(8, 'Lock: count wrong keys across a restart', 3 * h, [file('src/lock/lock_store.c', 'int load(void)\n{\n\treturn 0;\n}\n', 'int load(void)\n{\n\treturn store_read("lock/attempts");\n}\n'), file('docs/lock.md', '', '# Lock\n\nThree wrong keys shut it for a minute.\n')]),
    commit(7, 'Curves measured on the new gearbox', 26 * h, [file('src/curves/curve.c', table(900, 0), table(1400, 0.4)), file('docs/bench.png', '', '', { state: 'added', binary: true })]),
    commit(6, 'Merge branch "gripper"', 50 * h, [], { parents: 2 }),
    ...Array.from({ length: 5 }, (_, i) => commit(5 - i, ['Gripper: hold force as a setting', 'Gripper: first version', 'Read joint limits from arm.yaml', 'Build with warnings as errors', 'First commit'][i], (60 + i * 20) * h, [file('README.md', README, `${README}\nStep ${5 - i}.\n`)])),
  ];
  const tip = (c: GitCommit) => ({ short: c.short, subject: c.subject, at: c.at });
  return {
    branch: 'ack-timeout', log, stashes: [{ ref: 'stash@{0}', subject: 'On main: half a menu', at: NOW - 5 * h, files: [{ f: file('src/ui/menu.c', '/* menu */\n', '/* menu */\nvoid menu_draw(void);\n'), staged: false }] }],
    files: [{ f: options(), staged: true }, { f: motion(), staged: false }, { f: file('src/curves/table.c', table(2600, 0), table(2600, 0.01)), staged: false }, { f: file('src/bus/motion_cfg.h', '#pragma once\n', '#pragma once\n#include "options.h"\n', { state: 'renamed', oldPath: 'src/bus/cfg.h' }), staged: true }, { f: file('src/old/pulse.c', '/* not used any more */\nvoid pulse(void) {}\n', ''), staged: false }, { f: test(), staged: false }, { f: file('docs/wiring.png', '', '', { state: 'added', binary: true, untracked: true }), staged: false }],
    branches: [
      { name: 'ack-timeout', current: true, upstream: 'origin/ack-timeout', ahead: 2, ...tip(log[0]) }, { name: 'main', upstream: 'origin/main', behind: 1, merged: true, ...tip(log[2]) },
      { name: 'gripper', merged: true, ...tip(log[4]) }, { name: 'atlas/lock-tests', worktree: 'C:\\Users\\Owner\\worktrees\\lock-tests', short: 'e41d09a', subject: 'Tests for the lockout', at: NOW - 25 * min },
      { name: 'origin/main', remote: true, short: 'aa01f3c', subject: 'Spelling in the readme', at: NOW - 2 * h }, { name: 'origin/ack-timeout', remote: true, ...tip(log[2]) }, { name: 'origin/wifi', remote: true, short: '77be210', subject: 'Wifi, first try', at: NOW - 300 * h },
    ],
    trees: [
      { path: 'C:\\Users\\Owner\\Development\\robot-arm', branch: 'ack-timeout', main: true },
      { path: 'C:\\Users\\Owner\\worktrees\\lock-tests', branch: 'atlas/lock-tests', short: 'e41d09a', mandate: { id: 'm-demo', state: 'ended', session: 'lock-tests', title: 'Unit tests for the access lock', endReason: 'finished', parked: 1 } },
    ],
    pushed: { 'ack-timeout': log[2].hash },
  };
}

const repos = new Map<string, Repo>();
const pulls: (GithubPull & { body: string; files: FileDiff[]; checks: GithubChecks })[] = [
  { number: 12, title: 'Wifi, first try', state: 'open', draft: false, author: 'demo-owner', head: 'wifi', base: 'main', updatedAt: NOW - 4 * h, url: 'https://github.com/demo-owner/robot-arm/pull/12', body: 'Connects to the network in `arm.yaml`.\n\n- [x] connects\n- [ ] reconnects', files: [motion(), test()], checks: { ref: 'wifi', state: 'failed', checks: [{ name: 'build', state: 'passed', detail: '2 min 4 s' }, { name: 'tests', state: 'failed', detail: '13 of 14 passed' }, { name: 'docs', state: 'running' }] } },
  { number: 11, title: 'Spelling in the readme', state: 'merged', draft: false, author: 'helpful-stranger', head: 'typos', base: 'main', updatedAt: NOW - 30 * h, url: 'https://github.com/demo-owner/robot-arm/pull/11', body: '', files: [], checks: { ref: 'typos', state: 'passed', checks: [{ name: 'build', state: 'passed' }] } },
];
let token = true;

/** the server cuts what one answer holds; the rest comes when the file is asked for alone */
function diffOf(files: FileDiff[], path?: string): GitDiff {
  const cut = (f: FileDiff): FileDiff => (path || f.hunks.reduce((n, x) => n + x.lines.length, 0) < 1500 ? f : { ...f, truncated: true, hunks: f.hunks.map((x) => ({ ...x, lines: x.lines.slice(0, 600) })) });
  const list = files.filter((f) => !path || f.path === path || f.path.startsWith(`${path}/`));
  return { files: list.map(cut), added: list.reduce((n, f) => n + f.added, 0), deleted: list.reduce((n, f) => n + f.deleted, 0), truncated: false };
}
const LETTER: Record<FileDiff['state'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', copied: 'C', conflict: 'U' };
const line = ({ f }: Open): StatusFile => ({ path: f.path, letter: f.untracked ? '?' : LETTER[f.state], added: f.added, deleted: f.deleted, ...(f.oldPath ? { oldPath: f.oldPath } : {}) });
const bare = ({ files: _files, body: _body, ...c }: Repo['log'][number]): GitCommit => c;

export async function gitAction(name: string, p: Record<string, Json>, things: Map<string, Thing>, refuse: (text: string) => Error, changed: (project: string) => void): Promise<Json> {
  const out = (x: unknown) => structuredClone(x ?? null) as Json;
  await new Promise((r) => setTimeout(r, 120));
  const id = String(p.project ?? 'project:robot-arm');
  const project = things.get(id) ?? [...things.values()].find((t) => t.kind === 'project' && t.name === id);
  if (!project) throw refuse(`Nothing called "${id}" here.`);
  if (!repos.has(project.id)) repos.set(project.id, fresh());
  const r = repos.get(project.id)!;
  const news = () => setTimeout(() => changed(project.id), 0);
  const here = () => r.branches.find((b) => b.current)!;
  const paths = Array.isArray(p.paths) ? p.paths.map(String) : [];
  const waiting = () => { const at = r.log.findIndex((c) => c.hash === r.pushed[r.branch]); return at < 0 ? r.log : r.log.slice(0, at); };
  switch (name) {
    case 'git.status': {
      const of = (test: (o: Open) => boolean) => r.files.filter(test).map(line);
      return out({
        project: project.id, name: project.name, branch: r.branch, head: r.log[0].hash, ...(here().upstream ? { upstream: here().upstream } : {}), ahead: here().upstream ? waiting().length : 0, behind: here().behind ?? 0,
        staged: of((o) => o.staged), unstaged: of((o) => !o.staged && !o.f.untracked), untracked: of((o) => !o.staged && !!o.f.untracked), conflicts: [], stashes: r.stashes.map(({ files: _f, ...s }) => s),
        agents: project.name === 'robot-arm' ? [{ session: 'arm-motion', title: 'Acknowledge timeout, checked on test arm #2' }] : [], writable: true, identity: { name: ME.name, state: 'public' }, remotes: ['origin'],
      } satisfies GitStatus);
    }
    case 'git.diff': {
      if (p.from) return out(diffOf(pulls[0].files, p.path as string));
      const c = p.commit ? r.log.find((x) => x.hash === p.commit) : undefined;
      return out(diffOf(c ? c.files : r.files.filter((o) => o.staged === !!p.staged).map((o) => o.f), p.path as string));
    }
    case 'git.show': {
      const c = r.log.find((x) => x.hash === p.commit) ?? r.log[0];
      return out({ ...bare(c), ...(c.body ? { body: c.body } : {}), diff: diffOf(c.files) });
    }
    case 'git.log': {
      const open = new Set(waiting().map((c) => c.hash)), skip = Number(p.skip ?? 0), limit = Math.min(6, Number(p.limit ?? 40));
      return out({ commits: r.log.slice(skip, skip + limit).map((c, i) => ({ ...bare(c), refs: skip + i === 0 ? [r.branch] : c.hash === r.pushed[r.branch] ? [`origin/${r.branch}`, 'main'] : [], ...(open.has(c.hash) ? { unpushed: true } : {}) })), more: r.log.length > skip + limit });
    }
    case 'git.branches': return out({ branches: r.branches.map((b) => (b.current ? { ...b, ...(b.upstream ? { ahead: waiting().length } : {}) } : b)) });
    case 'git.worktrees': return out({ worktrees: r.trees });
    case 'git.stage': case 'git.unstage': for (const o of r.files) if (paths.includes(o.f.path)) o.staged = name === 'git.stage'; news(); return null;
    case 'git.commit': {
      if (p.all) for (const o of r.files) o.staged = true;
      const mine = r.files.filter((o) => o.staged), c = commit(10 + r.log.length, String(p.message).split('\n')[0], 0, mine.map((o) => ({ ...o.f, untracked: undefined })));
      if (/password/i.test(String(p.message)) && !p.confirm) return out({ committed: false, warnings: ['src/bus/options.cmake: this looks like a password.'], note: '' });
      r.files = r.files.filter((o) => !o.staged); r.log.unshift({ ...c, at: Date.now() }); news();
      return out({ committed: true, hash: c.hash, short: c.short, subject: c.subject, branch: r.branch });
    }
    case 'git.discard': { const gone = r.files.filter((o) => paths.includes(o.f.path)); r.files = r.files.filter((o) => !gone.includes(o)); news(); return out({ discarded: gone.filter((o) => !o.f.untracked).map((o) => o.f.path), recycled: gone.filter((o) => o.f.untracked).map((o) => o.f.path), kept: [] }); }
    case 'git.stash': r.stashes.unshift({ ref: 'stash@{0}', subject: `WIP on ${r.branch}`, at: Date.now(), files: r.files }); r.stashes.forEach((s, i) => { s.ref = `stash@{${i}}`; }); r.files = []; news(); return out({ stashed: true });
    case 'git.stash.pop': { const s = r.stashes.find((x) => x.ref === p.ref); if (s) { r.files.push(...s.files); r.stashes = r.stashes.filter((x) => x !== s); } news(); return out({ restored: true, note: 'The changes are back.' }); }
    case 'git.switch': case 'git.branch.create': {
      const to = String(p.branch ?? p.name);
      for (const b of r.branches) delete b.current;
      const known = r.branches.find((b) => b.name === to && !b.remote);
      if (known) known.current = true; else r.branches.unshift({ name: to, current: true, short: r.log[0].short, subject: r.log[0].subject, at: r.log[0].at });
      r.branch = to; news(); return out({ branch: to });
    }
    case 'git.branch.delete': r.branches = r.branches.filter((b) => b.name !== p.name); news(); return out({ deleted: p.name });
    case 'git.merge': { const b = r.branches.find((x) => x.name === p.branch); if (b) b.merged = true; r.log.unshift({ ...commit(60 + r.log.length, `Merge branch "${p.branch}"`, 0, []), parents: 2 }); news(); return out({ merged: true, note: 'Done.' }); }
    case 'git.fetch': news(); return out({ branch: r.branch });
    case 'git.pull': delete here().behind; news(); return out({ merged: true, upToDate: true, note: 'It was up to date already.' });
    case 'git.push': {
      const c = waiting(), b = r.branch;
      const outgoing: GitOutgoing = {
        project: project.id, branch: b, head: r.log[0].hash, remote: 'origin', url: 'https://github.com/demo-owner/robot-arm.git', target: b, newBranch: !r.pushed[b], fresh: true, total: c.length, hasUpstream: !!here().upstream,
        commits: c.map((x) => ({ hash: x.hash, short: x.short, at: x.at, subject: x.subject, author: ME, committer: x.short.startsWith('08') ? { ...ME, email: 'demo@home.example', public: false } : ME })),
        files: c.flatMap((x) => x.files).map((f) => ({ path: f.path, state: f.state, added: f.added, deleted: f.deleted })), warnings: c.some((x) => x.short.startsWith('08')) ? ['1 commit names an address that is not public yet: demo@home.example'] : [],
      };
      if (p.seen !== outgoing.head || (outgoing.warnings.length && !p.confirm)) return out({ pushed: false, outgoing, note: 'Nothing was sent.' });
      r.pushed[b] = outgoing.head; if (p.setUpstream) here().upstream = `origin/${b}`; news();
      return out({ pushed: true, note: `Sent to origin/${b}.` });
    }
    case 'git.run.changes': {
      const quiet = p.session !== 'arm-motion';
      const files = quiet ? [test()] : r.files.filter((o) => /motion|options/.test(o.f.path)).map((o) => o.f), open = diffOf(files, p.path as string), done = diffOf(quiet ? r.log[1].files : r.log[0].files, p.path as string);
      return out({
        session: String(p.session), project: project.id, place: quiet ? 'worktree' : 'folder', branch: quiet ? 'atlas/lock-tests' : r.branch, base: { hash: r.log[2].hash, short: r.log[2].short, how: 'recorded' }, commits: [bare(r.log[quiet ? 1 : 0])], committed: done,
        uncommitted: { ...open, files: open.files.map((f) => (f.path.endsWith('motion_cfg.h') ? { ...f, doubt: 'Another run worked in this folder at the same time.' } : f)) },
        others: { commits: [], files: quiet ? [] : ['docs/wiring.png'] }, notes: quiet ? [] : ['It ran commands. What these changed is counted as its work only where that is certain.'],
        revert: { commits: true, files: files.filter((f) => !f.path.endsWith('motion_cfg.h')).map((f) => f.path) },
      } satisfies RunChanges);
    }
    case 'git.run.revert': { const mine = r.files.filter((o) => /motion|options/.test(o.f.path) && !o.f.path.endsWith('motion_cfg.h')); r.files = r.files.filter((o) => !mine.includes(o)); news(); return out({ reverted: [bare(r.log[0])], discarded: mine.map((o) => o.f.path), kept: [{ path: 'src/bus/motion_cfg.h', why: 'Another run worked in this folder at the same time.' }] }); }
    case 'github.token': token = !!p.token; return out({ hasToken: token });
    case 'github.status': return out({ repo: `demo-owner/${project.name}`, hasToken: token, works: token, ...(token ? { visibility: 'public', defaultBranch: 'main', canPush: true } : { reason: 'No token is stored yet.' }) });
    case 'github.pulls': return out(pulls.filter((x) => p.state !== 'open' || x.state === 'open').map(({ files: _f, checks: _c, body: _b, ...x }) => x));
    case 'github.pull': { const x = pulls.find((q) => q.number === p.number) ?? pulls[0]; return out({ ...x, headSha: 'b7'.repeat(20), mergeable: true, commits: 3, files: x.files.length, added: x.files.reduce((n, f) => n + f.added, 0), deleted: x.files.reduce((n, f) => n + f.deleted, 0) } satisfies GithubPullDetail); }
    case 'github.pull.create': { const x = { number: 13 + pulls.length - 2, title: String(p.title), state: 'open' as const, draft: !!p.draft, author: 'demo-owner', head: String(p.head), base: String(p.base), updatedAt: Date.now(), url: 'https://github.com/demo-owner/robot-arm/pulls', body: String(p.body), files: r.log[0].files, checks: { ref: String(p.head), state: 'running' as const, checks: [{ name: 'build', state: 'running' as const }] } }; pulls.unshift(x); return out(x); }
    case 'github.pull.merge': { const x = pulls.find((q) => q.number === p.number); if (x) x.state = 'merged'; return out({ merged: true }); }
    case 'github.checks': return out(pulls[0].checks);
    case 'github.runs': return out(pulls.map((x, i) => ({ id: i, name: 'CI', title: x.title, branch: x.head, event: 'push', state: x.checks.state, at: x.updatedAt, url: x.url })));
    default: throw refuse('Not in the demo.');
  }
}
