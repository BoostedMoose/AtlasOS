// GitHub with a stand-in for the network: what is asked, what is sent, and what a failure says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repo, sh, world } from './fixtures.ts';
import { Github, overall, slugOf } from './github.ts';

const S = { owner: 'ada', repo: 'demo' };
const TOKEN = `github_pat_${'x'.repeat(40)}`;
type Call = { method: string; url: string; body?: any; auth: string };

function hub(answers: Record<string, [number, unknown] | [number, unknown, Record<string, string>]>, token: string | undefined = TOKEN) {
  const calls: Call[] = [];
  const g = new Github(() => token, (async (url: string, init: RequestInit) => {
    const path = url.replace('https://api.github.com', ''), key = `${init.method} ${path.split('?')[0]}`;
    calls.push({ method: init.method!, url: path, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}), auth: (init.headers as Record<string, string>).Authorization });
    const [status, body, headers] = answers[key] ?? [404, { message: 'Not Found' }];
    return new Response(JSON.stringify(body), { status, headers });
  }) as unknown as typeof fetch);
  return { g, calls };
}

test('owner and name from every form of address', () => {
  for (const u of ['https://github.com/ada/demo.git', 'https://github.com/ada/demo', 'https://ada:tok@github.com/ada/demo.git', 'git@github.com:ada/demo.git', 'ssh://git@github.com/ada/demo.git', 'ssh://git@ssh.github.com:443/ada/demo.git', 'https://github.com/ada/demo/']) assert.deepEqual(slugOf(u), S, u);
  for (const u of ['https://gitlab.com/ada/demo.git', 'https://github.com.evil.example/ada/demo', 'https://evil.example/github.com/ada/demo', 'C:/repos/demo', '', undefined]) assert.equal(slugOf(u), undefined, String(u));
  assert.equal(slugOf('git@github.com:ada/my.site.git')?.repo, 'my.site');
});

test('without a token nothing is sent, and the answer says where to add one', async () => {
  const { g, calls } = hub({}, '');
  const s = await g.status(S);
  assert.deepEqual([s.hasToken, s.works, s.repo], [false, false, 'ada/demo']);
  assert.match(s.reason!, /Git panel/);
  await assert.rejects(g.pulls(S), /no GitHub token/);
  assert.equal(calls.length, 0);
});

test('status and pull requests', async () => {
  const pr = { number: 7, title: 'T', state: 'open', draft: true, user: { login: 'ada' }, head: { ref: 'f', sha: 'a'.repeat(40) }, base: { ref: 'main' }, updated_at: '2026-01-02T03:04:05Z', html_url: 'https://github.com/ada/demo/pull/7' };
  const { g, calls } = hub({
    'GET /repos/ada/demo': [200, { visibility: 'public', default_branch: 'main', permissions: { push: true } }],
    'GET /repos/ada/demo/pulls': [200, [pr, { ...pr, number: 6, state: 'closed', merged_at: '2026-01-01T00:00:00Z' }]],
    'GET /repos/ada/demo/pulls/7': [200, { ...pr, body: 'Text', mergeable: null, commits: 2, changed_files: 3, additions: 4, deletions: 5 }],
    [`GET /repos/ada/demo/commits/${'a'.repeat(40)}/check-runs`]: [200, { total_count: 1, check_runs: [{ name: 'build', status: 'completed', conclusion: 'success', html_url: 'javascript:alert(1)' }] }],
    [`GET /repos/ada/demo/commits/${'a'.repeat(40)}/status`]: [200, { statuses: [{ context: 'deploy', state: 'pending', target_url: 'https://ci.example/1' }] }],
  });
  assert.deepEqual(await g.status(S), { repo: 'ada/demo', hasToken: true, works: true, visibility: 'public', defaultBranch: 'main', canPush: true });
  assert.deepEqual((await g.pulls(S)).map((p) => [p.number, p.state, p.draft]), [[7, 'open', true], [6, 'merged', true]]);
  const p = await g.pull(S, 7);
  assert.deepEqual([p.body, p.mergeable, p.headSha.length, p.added, p.checks.state], ['Text', null, 40, 4, 'running']);
  assert.deepEqual(p.checks.checks, [{ name: 'build', state: 'passed', detail: 'success' }, { name: 'deploy', state: 'running', detail: '', url: 'https://ci.example/1' }]);
  assert.ok(calls.every((c) => c.method === 'GET' && !c.body && c.auth === `Bearer ${TOKEN}`));
});

test('creating and merging send exactly what was named', async () => {
  const { g, calls } = hub({ 'POST /repos/ada/demo/pulls': [201, { number: 8, title: 'T', state: 'open' }], 'PUT /repos/ada/demo/pulls/8/merge': [200, { merged: true, sha: 'b' }] });
  await g.create(S, { title: 'T', body: 'B', head: 'f', base: 'main', draft: false });
  assert.deepEqual(await g.merge(S, 8, 'squash', 'c'.repeat(40)), { merged: true, sha: 'b' });
  assert.deepEqual(calls.map((c) => c.body), [{ title: 'T', body: 'B', head: 'f', base: 'main', draft: false }, { merge_method: 'squash', sha: 'c'.repeat(40) }]);
});

test('a token that cannot read checks: the workflow runs stand in, and what is missing is said', async () => {
  const sha = 'a'.repeat(40);
  const answers = { [`GET /repos/ada/demo/commits/${sha}/check-runs`]: [403, { message: 'Resource not accessible' }] as [number, unknown], 'GET /repos/ada/demo/actions/runs': [200, { workflow_runs: [{ name: 'CI', status: 'completed', conclusion: 'success' }] }] as [number, unknown] };
  const ok = await hub({ ...answers, [`GET /repos/ada/demo/commits/${sha}/status`]: [200, { statuses: [] }] }).g.checks(S, sha);
  assert.deepEqual([ok.state, ok.checks.map((c) => c.name)], ['passed', ['CI']]);
  assert.match(ok.note!, /other apps/);
  const half = await hub({ ...answers, [`GET /repos/ada/demo/commits/${sha}/status`]: [403, {}] }).g.checks(S, sha);
  assert.equal(half.state, 'neutral');
  assert.match(half.note!, /may not read commit statuses/);
});

test('failures are sentences and never hold the token', async () => {
  const say = async (a: [number, unknown] | [number, unknown, Record<string, string>]) => hub({ 'GET /repos/ada/demo/pulls': a }).g.pulls(S).then(() => '', (e: Error) => e.message);
  assert.match(await say([401, { message: 'Bad credentials' }]), /does not accept the token/);
  assert.match(await say([403, {}, { 'x-ratelimit-remaining': '0' }]), /limit is used up/);
  assert.match(await say([404, {}]), /does not cover this repository/);
  assert.match(await say([422, { message: 'Validation Failed', errors: [{ message: 'No commits between main and f' }] }]), /No commits between main and f/);
  assert.match(await say([502, 'x']), /problem of its own/);
  const off = new Github(() => TOKEN, (async () => { throw new Error(`connect ${TOKEN}`); }) as unknown as typeof fetch);
  await assert.rejects(off.pulls(S), (e: Error) => /cannot be reached/.test(e.message) && !e.message.includes(TOKEN));
  assert.equal(overall([]), 'none');
});

test('the actions: the token goes into the vault only by the owner, and other remotes are refused', async () => {
  const dir = repo(), w = await world(dir, { grants: { 'github.token': 'yes', 'github.pulls': 'yes' } });
  sh(dir, 'remote', 'add', 'origin', 'https://gitlab.example/ada/demo.git');
  await assert.rejects(w.call('github.token', { token: TOKEN }, { kind: 'core' }), /owner's decision/);
  await assert.rejects(w.call('github.token', { token: 'two words' }), /does not look like/);
  assert.deepEqual(await w.call('github.token', { token: TOKEN }), { hasToken: true });
  assert.equal(w.secrets.get('github'), TOKEN);
  await assert.rejects(w.call('github.pulls'), /not on github\.com/);
  assert.doesNotMatch(JSON.stringify(await w.call('github.status')), /github_pat_/);
  await w.call('github.token', { token: '' });
  assert.equal(w.secrets.size, 0);
});
