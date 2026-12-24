// A free hand: the owner's rules decide what a run does without asking; what lies outside the project, the harness
// and git's configuration stay the owner's whatever the rules say.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FreeCommand, FreeLevel, Mandate, Session } from '@atlas/protocol';
import { FREE_ACTIONS } from '@atlas/protocol';
import type { ToolRequest } from '../../kernel/services.ts';
import { buildZones, DEFAULT_POLICY, evaluate, freeRulesFor, mayBeFree, normalizePolicy, RULE_CODE } from './policy.ts';
import type { Env, PolicyFile } from './policy.ts';
import { classify, ruleFor } from './shell.ts';
import { tempDir } from '../../testing/temp.ts';

const base = tempDir('atlas-free-');
const dev = join(base, 'dev');
const proj = join(dev, 'proj');
const other = join(dev, 'other');
const taxes = join(base, 'Steuern');
const harness = join(proj, 'harness');
for (const d of [join(proj, 'src'), other, taxes, harness]) mkdirSync(d, { recursive: true });
writeFileSync(join(proj, 'package.json'), JSON.stringify({ scripts: { test: 'node --test', deploy: 'node deploy.mjs && rm -rf ../other', release: 'git push origin main' } }));

const env = (policy: PolicyFile): Env => ({
  policy, home: base, protectedPaths: [harness], openToRead: [join(other, 'rules', 'charter.md')],
  zones: buildZones({ places: [{ id: 'dev', name: 'Dev', path: dev, zone: 'work' }, { id: 't', name: 'Steuern', path: taxes, zone: 'request' }], policy, resolveProject: () => undefined }),
  readFile: (f) => { try { return readFileSync(f, 'utf8'); } catch { return undefined; } },
});
const session: Session = { id: 's', provider: 'claude', cwd: proj, title: 't', state: 'running', controllable: true, startedAt: 0, updatedAt: 0 };

function judge(tool: Partial<ToolRequest> & { kind: ToolRequest['kind'] }, rules: Record<string, FreeLevel> = {}, commands: FreeCommand[] = [], mandate?: Mandate) {
  const policy: PolicyFile = { ...DEFAULT_POLICY, freeHand: { ...DEFAULT_POLICY.freeHand, rules, commands } };
  return evaluate(env(policy), {
    session, cwd: proj, projectRoot: proj, task: 'x', free: freeRulesFor(policy), mandate,
    tool: { name: tool.kind === 'shell' ? 'Bash' : tool.kind === 'read' ? 'Read' : 'Edit', input: {}, ...tool },
  });
}
const sh = (command: string, rules?: Record<string, FreeLevel>, commands?: FreeCommand[]) => judge({ kind: 'shell', command }, rules, commands);
const file = (...p: string[]) => judge({ kind: 'edit', files: [join(...p)] });
const all = Object.fromEntries(FREE_ACTIONS.map((a) => [a.id, 'allow'])) as Record<string, FreeLevel>;

test('by default: change, build, test, commit and look things up without asking', () => {
  assert.equal(file(proj, 'src', 'a.ts').decision, 'allow');
  for (const c of ['npm test', 'npm install left-pad', 'git add -A && git commit -m "x"', 'git switch -c feature', 'curl https://example.com', 'rm -rf dist', 'echo x > src/a.txt', 'mkdir src/new', 'node -e "require(\'fs\').readFileSync(\'a\')"', 'npx tsc --noEmit']) {
    assert.equal(sh(c).decision, 'allow', `${c}: ${sh(c).reason}`);
  }
  assert.equal(judge({ kind: 'network', name: 'WebSearch' }).decision, 'allow');
  assert.equal(judge({ kind: 'other', name: 'ToolSearch' }).decision, 'allow');
});

test('by default: what is hard to take back is asked, with the kind of action to allow for the run', () => {
  const kinds: Record<string, string> = {
    'git tag v1.0': 'tag', 'npm version patch': 'tag', 'git push': 'push', 'git push -u origin main --tags': 'push', 'rm src/a.ts': 'delete', 'mv src/a.ts src/b.ts': 'move',
    'git reset --hard HEAD~1': 'discard', 'git commit --amend -m x': 'discard', 'git tag -d v1': 'discard', 'git branch -D old': 'discard', 'npm publish': 'publish', 'gh pr create --fill': 'github',
    'curl -X POST -d a=1 https://example.com': 'send', 'docker compose up -d': 'containers', 'taskkill /PID 1 /F': 'process', 'ssh box ls': 'remote', 'winget install foo': 'install', 'pip install foo': 'install',
  };
  for (const [c, kind] of Object.entries(kinds)) {
    const d = sh(c);
    assert.equal(d.decision, 'ask', c);
    assert.equal(d.action, kind, `${c}: ${d.action} (${d.reason})`);
    assert.equal(sh(c, { [kind]: 'allow' }).decision, 'allow', `${c} with ${kind} allowed: ${sh(c, { [kind]: 'allow' }).reason}`);
    const no = sh(c, { [kind]: 'never' });
    assert.equal(no.decision, 'deny', c);
    assert.match(no.reason, /excluded/);
  }
  assert.equal(judge({ kind: 'read', files: [join(other, 'a')] }).action, 'readOutside');
  assert.equal(judge({ kind: 'other', name: 'mcp__x__y' }).action, 'tools');
  assert.equal(sh('frobnicate --all').decision, 'ask');
  assert.equal(sh('frobnicate --all').action, undefined, 'nobody can say yes once for everything that is unknown');
});

test('a run steers its own helpers without asking, and nobody else', () => {
  const to = (input: Record<string, string>) => judge({ kind: 'other', name: 'SendMessage', input: { message: 'go on', ...input } }).decision;
  assert.equal(judge({ kind: 'other', name: 'ListAgents' }).decision, 'allow');
  assert.equal(to({ to: 'ab85eab97f0198fd0', recipient: 'ab85eab97f0198fd0' }), 'allow');
  for (const other of [{ to: 'f059dc' }, { to: 'Atlas-Map Neugestaltung' }, { to: '*' }, { to: 'ab85eab97f0198fd0', recipient: 'f059dc' }, {}]) assert.equal(to(other as Record<string, string>), 'ask', JSON.stringify(other));
  const policy = DEFAULT_POLICY;
  assert.equal(evaluate(env(policy), { session, cwd: proj, projectRoot: proj, task: 'x', tool: { name: 'SendMessage', kind: 'other', input: { to: 'ab85eab97f0198fd0' } } }).decision, 'ask', 'only in the loop');
});

test('code from the input, scripts written in the same command, and plain variables run without asking', () => {
  for (const c of [
    "python - <<'E'\nimport os\nprint(os.listdir('.'))\nE", "node - a b <<'E'\nconsole.log(require('fs').readdirSync('.'))\nE", "cat <<'E' | node -\nconsole.log(process.pid)\nE",
    "mkdir -p .scratch\ncat > .scratch/t.mjs <<'E'\nconsole.log(1)\nE\nnode .scratch/t.mjs", "cat > t.mjs <<'E' && node t.mjs\nconsole.log(1)\nE", "cat > t.sh <<'E'\nnpm test\nE\nbash t.sh",
    'S=.scratch/x; mkdir -p $S; echo hi > "$S/a.txt"', "S=.scratch/x\nmkdir -p $S && cat > $S/t.mjs <<'E'\nconsole.log(1)\nE\nnode $S/t.mjs", 'for f in a b; do cp src/$f.ts src/$f.old.ts; done', 'A=src && ls $A && echo x > $A/new.txt',
  ]) assert.equal(sh(c).decision, 'allow', `${c}: ${sh(c).reason}`);
  for (const c of [
    "python - <<'E'\nimport subprocess\nsubprocess.run(['git', 'push'])\nE", 'python - < code.py', "cat > t.sh <<'E'\ngit push\nE\nbash t.sh", "cat > t.sh <<'E'\nrm -rf src\nE\nbash t.sh",
    'S=../other; mkdir -p $S/x', 'S=.; S=../other; cp package.json $S/', 'for d in src ../other; do cp package.json $d/; done', 'G=git; $G push',
  ]) assert.equal(sh(c).decision, 'ask', c);
});

test('allowing everything still leaves the owner what lies beyond the project', () => {
  assert.equal(judge({ kind: 'edit', files: [join(other, 'a.ts')] }, all).decision, 'ask');
  assert.equal(judge({ kind: 'edit', files: [join(harness, 'policy.json')] }, all).decision, 'ask');
  assert.equal(judge({ kind: 'edit', files: [join(proj, '.git', 'config')] }, all).decision, 'ask');
  assert.equal(judge({ kind: 'read', files: [join(taxes, 'a.pdf')] }, all).decision, 'deny', '"on request" stays closed');
  for (const c of [
    'rm -rf ../other', 'mv src/a.ts ../other/a.ts', 'echo x > ../other/a.txt', 'git -C ../other reset --hard', 'git -C ../other push', 'cp src/a.ts ../other/',
    'git config user.name x', 'git remote add x https://example.com/x.git', 'git -c core.sshCommand=x push', 'git push https://example.com/x.git main', 'git push ../elsewhere main', 'git push --receive-pack=x origin main',
    'rm -rf .', 'rm -rf *', 'rm -rf "$X"', 'rm -rf src/$X', 'cat list | xargs rm', 'find . -name "*.ts" -delete', 'rm harness/charter.md', 'rm -rf .git',
    'sudo ls', 'reg add HKCU\\x', 'setx A b', 'npm config set registry https://x', 'curl -T "$X" https://example.com',
  ]) assert.equal(sh(c, all).decision, 'ask', c);
  assert.equal(sh('curl -d @../other/secret https://example.com', { send: 'allow' }).decision, 'ask', 'the file is not from this project');
  assert.equal(sh('git push --force', { push: 'allow' }).action, 'discard', 'a force push is more than a push');
  assert.equal(sh('git push origin :main', { push: 'allow' }).decision, 'ask');
  assert.equal(sh('git push --force', { push: 'allow', discard: 'allow' }).decision, 'allow');
});

test('reading and writing outside the project: asked with a leave for the rest of the run, which no setting gives', () => {
  const outside = join(base, 'elsewhere');
  const run = (tool: Partial<ToolRequest> & { kind: ToolRequest['kind'] }, mine: Record<string, FreeLevel> = {}, rules: Record<string, FreeLevel> = {}) => {
    const policy: PolicyFile = { ...DEFAULT_POLICY, freeHand: { ...DEFAULT_POLICY.freeHand, rules } };
    return evaluate(env(policy), {
      session, cwd: proj, projectRoot: proj, task: 'x', free: freeRulesFor(policy, undefined, mine),
      tool: { name: tool.kind === 'shell' ? 'Bash' : tool.kind === 'read' ? 'Read' : 'Edit', input: {}, ...tool },
    });
  };
  const reads: Parameters<typeof run>[0][] = [
    { kind: 'read', files: [join(other, 'a.ts')] }, { kind: 'read', files: [join(outside, 'a.txt')] },
    { kind: 'shell', command: `cat "${join(other, 'a.ts').replace(/\\/g, '/')}"` }, { kind: 'shell', command: `cat "${join(outside, 'a.txt').replace(/\\/g, '/')}"` },
  ];
  const writes: Parameters<typeof run>[0][] = [
    { kind: 'edit', files: [join(other, 'a.ts')] }, { kind: 'edit', files: [join(outside, 'a.txt')] },
    { kind: 'shell', command: `echo x > "${join(other, 'a.txt').replace(/\\/g, '/')}"` },
  ];
  for (const t of reads) {
    const d = run(t);
    assert.equal(d.decision, 'ask', JSON.stringify(t));
    assert.equal(d.action, 'readOutside', d.reason);
    assert.equal(run(t, { readOutside: 'allow' }).decision, 'allow', JSON.stringify(t));
    assert.equal(run(t, { writeOutside: 'allow' }).decision, 'ask');
  }
  for (const t of writes) {
    const d = run(t);
    assert.equal(d.decision, 'ask', JSON.stringify(t));
    assert.equal(d.action, 'writeOutside', d.reason);
    assert.equal(run(t, { writeOutside: 'allow' }).decision, 'allow', JSON.stringify(t));
    assert.equal(run(t, { readOutside: 'allow' }).decision, 'ask');
    // the settings cannot give it, however much they allow
    assert.equal(run(t, {}, { ...all, writeOutside: 'allow' }).decision, 'ask');
  }
  // the setting for other projects still counts on its own, and does not reach beyond the registered places
  assert.equal(run(reads[0], {}, { readOther: 'allow' }).decision, 'allow');
  assert.equal(run(reads[1], {}, { readOther: 'allow' }).decision, 'ask');
  assert.equal(run(reads[0], {}, { readOther: 'never' }).decision, 'deny');
  // what stays the owner's with both leaves: the harness, the code of the rules, places on request, and deleting
  const both: Record<string, FreeLevel> = { readOutside: 'allow', writeOutside: 'allow' };
  assert.equal(run({ kind: 'edit', files: [join(harness, 'policy.json')] }, both).decision, 'ask');
  assert.equal(run({ kind: 'read', files: [join(taxes, 'a.pdf')] }, both).decision, 'deny');
  assert.equal(run({ kind: 'edit', files: [join(taxes, 'a.pdf')] }, both).decision, 'deny');
  assert.equal(run({ kind: 'shell', command: `rm "${join(other, 'a.ts').replace(/\\/g, '/')}"` }, both).decision, 'ask');
  assert.equal(run({ kind: 'shell', command: 'rm -rf "$X"' }, both).decision, 'ask');
});

test('the code that checks the rules is changed only with the owner, whatever is allowed', () => {
  const root = join(import.meta.dirname, '..', '..', '..', '..', '..');
  for (const f of RULE_CODE) assert.ok(existsSync(join(root, f)), `${f} was moved: name its new place in RULE_CODE`);
  const code = join(proj, 'apps', 'server', 'checks'), one = join(proj, 'apps', 'server', 'gate.ts');
  mkdirSync(code, { recursive: true });
  const policy: PolicyFile = { ...DEFAULT_POLICY, freeHand: { ...DEFAULT_POLICY.freeHand, rules: all } };
  const run = (tool: Partial<ToolRequest>, free = true, cwd = proj) => evaluate({ ...env(policy), ruleCode: [code, one] }, {
    session, cwd, projectRoot: cwd, task: 'x', ...(free ? { free: freeRulesFor(policy) } : {}), tool: { name: tool.kind === 'edit' ? 'Edit' : tool.kind === 'read' ? 'Read' : 'Bash', kind: 'shell', input: {}, ...tool },
  });
  for (const f of [join(code, 'policy.ts'), join(code, 'new.ts'), one]) {
    const d = run({ kind: 'edit', files: [f] });
    assert.equal(d.decision, 'ask', f);
    assert.equal(d.action, undefined, 'no yes for the whole run');
    assert.match(d.reason, /checks what agents may do/);
    assert.equal(run({ kind: 'edit', files: [f] }, false).session, false, 'nor for the session');
    assert.equal(run({ kind: 'read', files: [f] }).decision, 'allow');
  }
  for (const c of ['echo x > apps/server/checks/a.ts', 'sed -i s/a/b/ apps/server/gate.ts', 'rm apps/server/gate.ts', 'cp src/a.ts apps/server/checks/', 'rm -rf apps/server/checks', 'rm -rf apps', 'mv apps/server old', 'cd apps && rm -rf server']) {
    assert.equal(run({ command: c }).decision, 'ask', c);
  }
  for (const c of ['echo x > apps/server/other.ts', 'cat apps/server/gate.ts', 'rm apps/server/other.ts', 'mkdir -p apps/server/x', 'npm test', 'git add -A && git commit -m x']) assert.equal(run({ command: c }).decision, 'allow', `${c}: ${run({ command: c }).reason}`);
  // a copy of AtlasOS elsewhere is reviewed as a whole before it is taken over
  const copy = join(dev, 'copy');
  mkdirSync(copy, { recursive: true });
  assert.equal(run({ kind: 'edit', files: [join(copy, 'apps', 'server', 'gate.ts')] }, true, copy).decision, 'allow');
});

test('the rules themselves may be read from every project, and only read', () => {
  const rules = join(other, 'rules', 'charter.md');
  for (const free of [true, false]) {
    const run = (tool: ToolRequest) => evaluate(env(DEFAULT_POLICY), { session, cwd: proj, projectRoot: proj, task: '', tool, ...(free ? { free: freeRulesFor(DEFAULT_POLICY) } : {}) }).decision;
    assert.equal(run({ name: 'Read', kind: 'read', input: {}, files: [rules] }), 'allow');
    assert.equal(run({ name: 'Bash', kind: 'shell', input: {}, command: 'cat ../other/rules/charter.md' }), 'allow');
    assert.equal(run({ name: 'Read', kind: 'read', input: {}, files: [join(other, 'rules', 'secret.md')] }), 'ask');
    assert.equal(run({ name: 'Edit', kind: 'edit', input: {}, files: [rules] }), 'ask');
  }
});

test('a chain is judged by all of its parts', () => {
  assert.equal(sh('npm test && git push', { push: 'allow' }).decision, 'allow');
  assert.equal(sh('npm test && git push && git tag v1', { push: 'allow' }).action, 'tag');
  assert.equal(sh('git tag v1 && git push').action, undefined, 'two kinds at once: only this call can be allowed');
  assert.equal(sh('git tag v1 && git push', { tag: 'never' }).decision, 'deny');
  assert.equal(sh('npm run deploy', { publish: 'allow' }).decision, 'ask', 'the script also deletes outside the project');
  assert.equal(sh('npm run release', { push: 'allow' }).action, 'publish', 'by its name it publishes');
  assert.equal(sh('npm run release', { push: 'allow', publish: 'allow' }).decision, 'allow');
  assert.equal(sh('npm run release').decision, 'ask');
});

test('rules for single commands: the longest wins, allow is exact unless it ends with *', () => {
  const push: FreeCommand[] = [{ match: 'git push origin dev', do: 'allow' }];
  assert.equal(sh('git push origin dev', {}, push).decision, 'allow');
  assert.equal(sh('git push origin main', {}, push).decision, 'ask');
  assert.equal(sh('git push origin dev --force', {}, push).decision, 'ask', 'more words are another command');
  assert.equal(sh('git push origin dev && rm src/a.ts', {}, push).action, 'delete', 'the rest of the line is not covered');
  assert.equal(sh('git push origin dev $(rm src/a.ts)', {}, [{ match: 'git push *', do: 'allow' }]).decision, 'ask');
  assert.equal(sh('git push origin main', { push: 'allow' }, [{ match: 'git push origin main', do: 'never' }]).decision, 'deny');
  assert.equal(sh('git -C . push origin main', { push: 'allow' }, [{ match: 'git push origin main', do: 'never' }]).decision, 'deny', 'git options in between do not matter');
  assert.equal(sh('npm test -- --watch', {}, [{ match: 'npm test', do: 'ask' }]).decision, 'ask');
  assert.equal(sh('frobnicate --all', {}, [{ match: 'frobnicate *', do: 'allow' }]).decision, 'allow');
  assert.equal(sh('rm ../other/a', {}, [{ match: 'rm *', do: 'allow' }]).decision, 'ask', 'where it writes is still checked');
  assert.equal(sh('git config user.name x', {}, [{ match: 'git config *', do: 'allow' }]).decision, 'ask', 'fixed things stay fixed');
  assert.equal(ruleFor(['npm', 'run', 'x'], [{ match: 'npm run', do: 'ask' }, { match: 'npm run x', do: 'allow' }])?.do, 'allow');
  assert.equal(ruleFor(['npm', 'run', 'x'], [{ match: 'npm run x', do: 'allow' }, { match: 'npm run x', do: 'never' }])?.do, 'never');
  assert.equal(ruleFor(['npmx'], [{ match: 'npm', do: 'never' }]), undefined);
});

test('a mandate keeps its own rules, and without a free hand nothing changes', () => {
  const m: Mandate = { id: 'm', session: 's', state: 'active', grantedAt: 0, endsAt: Date.now() + 60_000, parked: [], scope: { project: 'p' }, minutes: 1, budget: { kind: 'turns', amount: 1 } };
  assert.match(judge({ kind: 'shell', command: 'git push' }, all, [], m).reason, /Parked/);
  const plain = evaluate(env(DEFAULT_POLICY), { session, cwd: proj, projectRoot: proj, task: '', tool: { name: 'Bash', kind: 'shell', input: {}, command: 'npm test' } });
  assert.equal(plain.decision, 'ask');
  assert.equal(plain.action, undefined);
});

test('project rules go before the general ones, the run\'s own before both; what everybody may do is not asked for', () => {
  const { policy, problems } = normalizePolicy({
    defaults: { readOtherProjects: 'allow' },
    freeHand: { rules: { tag: 'allow', push: 'never' }, commands: [{ match: 'npm run x', do: 'allow' }] },
    projects: { proj: { freeHand: { rules: { push: 'allow' }, commands: [{ match: 'npm run x', do: 'never' }] } }, closed: { freeHand: { offer: false } } },
  });
  assert.deepEqual(problems, []);
  assert.equal(freeRulesFor(policy).rules.push, 'never');
  const f = freeRulesFor(policy, policy.projects.proj);
  assert.deepEqual([f.rules.tag, f.rules.push, f.rules.readOther, f.rules.delete], ['allow', 'allow', 'allow', 'ask']);
  assert.deepEqual(f.commands, [{ match: 'npm run x', do: 'never' }]);
  assert.equal(freeRulesFor(policy, policy.projects.proj, { push: 'ask' }).rules.push, 'ask');
  assert.match(mayBeFree(policy, policy.projects.closed, 'claude')!, /switched off/);
});

test('which models may have a free hand', () => {
  assert.equal(mayBeFree(DEFAULT_POLICY, undefined, 'claude'), undefined);
  assert.ok(mayBeFree(DEFAULT_POLICY, undefined, 'local'), 'not the local model');
  assert.ok(mayBeFree(DEFAULT_POLICY, undefined, 'something-new'));
  const only = normalizePolicy({ freeHand: { providers: { claude: ['opus'] } } }).policy;
  assert.equal(mayBeFree(only, undefined, 'claude', 'opus'), undefined);
  assert.equal(mayBeFree(only, undefined, 'claude', 'claude-opus-5-6'), undefined);
  assert.ok(mayBeFree(only, undefined, 'claude', 'claude-haiku-5-5'));
  assert.ok(mayBeFree(only, undefined, 'claude'), 'an unknown model is not on the list');
});

test('mistakes in the file are reported and never open anything', () => {
  const { policy, problems } = normalizePolicy({
    zones: { proj: 'read' },
    freeHand: { self: 'x', providers: { claude: 'yes' }, rules: { fly: 'allow', edit: 'nevr' }, commands: [{ match: '*', do: 'allow' }, { match: 'x' }] },
    projects: { a: { freeHand: { offer: 'no' } } },
  });
  assert.equal(problems.length, 8, problems.join('\n'));
  assert.equal(policy.freeHand.providers.claude, false);
  assert.equal(policy.freeHand.rules.edit, 'ask');
  assert.deepEqual(policy.freeHand.commands, []);
  assert.equal(policy.projects.a.freeHand?.offer, false);
});

test('dependencies need no separate leave for the internet', () => {
  const v = classify('npm ci', { cwd: proj, home: base, flavor: 'posix', root: proj });
  assert.equal(v.network, true);
  assert.equal(v.openNetwork, false);
  assert.equal(sh('npm ci', { network: 'ask' }).decision, 'allow');
  assert.equal(sh('curl https://example.com', { network: 'ask' }).action, 'network');
});
