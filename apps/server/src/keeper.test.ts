import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RUNS_ALREADY, codeOf, filesIn, foreignSteps, gitWith, homeOf, hostFrom, keep, prepareCopy, readJson, rotate, sleep, stepsOf, write } from './keeper.ts';
import type { Good, KeeperNotice } from './keeper.ts';
import { tempDir } from './testing/temp.ts';

/** A server that does what MODE says; it ends with the code written into the file `end`, or when its keeper lets go. */
const fake = (mode: string) => `
import { createServer } from 'node:http';
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
const MODE: string = '${mode}';
if (process.argv.includes('--check')) { if (MODE === 'broken') { console.error('SyntaxError: made up'); process.exit(1); } process.exit(0); }
const dir = process.env.KEEPER_TEST_DIR!;
appendFileSync(dir + '/trace', MODE + (process.env.ATLAS_FALLBACK ? ' (copy)' : '') + (process.env.ATLAS_STRICT ? ' strict' : '') + '\\n');
if (MODE === 'dies') { console.error('boom at the start'); process.exit(1); }
if (MODE !== 'silent') createServer((_q, r) => r.end()).listen(Number(process.env.KEEPER_TEST_PORT), '127.0.0.1');
setInterval(() => { if (existsSync(dir + '/end')) { const c = Number(readFileSync(dir + '/end', 'utf8')); rmSync(dir + '/end'); process.exit(c); } }, 20);
process.on('disconnect', () => process.exit(0));
process.on('message', (m) => { if (m === 'step-aside') process.exit(0); });
`;

const freePort = () => new Promise<number>((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); });
});

async function until(what: string, ok: () => unknown, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (ok()) return;
  assert.fail(`did not happen: ${what}`);
}

const TIMES = { beat: 40, waits: [60, 120, 200], early: 700, answer: 4000, healthy: 500, settled: 60_000, check: 10_000, stop: 3000, orphaned: 400 };

async function setup(t: TestContext, mode = 'one') {
  const dir = tempDir('keeper-');
  const root = join(dir, 'atlas');
  const data = join(root, 'data');
  const src = join(root, 'apps', 'server', 'src');
  for (const d of [src, data, join(root, 'packages', 'protocol')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(root, '.gitignore'), 'data/\n.scratch/\nnode_modules/\ndist/\n');
  writeFileSync(join(root, 'packages', 'protocol', 'p.ts'), '');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const code = (m: string) => writeFileSync(join(src, 'index.ts'), fake(m));
  const commit = (m: string) => { code(m); git('add', '-A'); git('commit', '-qm', m); return git('rev-parse', 'HEAD'); };
  git('init', '-q');
  const first = commit(mode);
  const port = await freePort();
  const before = { dir: process.env.KEEPER_TEST_DIR, port: process.env.KEEPER_TEST_PORT };
  Object.assign(process.env, { KEEPER_TEST_DIR: dir, KEEPER_TEST_PORT: String(port) });
  const running: { off: AbortController; done: Promise<number> }[] = [];
  t.after(async () => {
    for (const r of running) r.off.abort();
    await Promise.all(running.map((r) => r.done));
    for (const [k, v] of [['KEEPER_TEST_DIR', before.dir], ['KEEPER_TEST_PORT', before.port]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
  const files = filesIn(data);
  return {
    root, data, files, code, commit, git, first,
    start(o: { boot?: boolean } = {}) {
      const off = new AbortController();
      const done = keep({ root, data, port: () => port, times: TIMES, signal: off.signal, ...o });
      running.push({ off, done });
      return { off, done };
    },
    end: (c: number) => writeFileSync(join(dir, 'end'), String(c)),
    trace: () => { try { return readFileSync(join(dir, 'trace'), 'utf8').trim().split('\n'); } catch { return []; } },
    log: () => readFileSync(files.log, 'utf8'),
    good: () => readJson<{ good?: Good }>(files.state)?.good,
    notices: () => readJson<KeeperNotice[]>(files.notices) ?? [],
  };
}

test('after a crash it starts again after a pause, with code 75 at once, and after a stop not at all', async (t) => {
  const s = await setup(t);
  const k = s.start();
  await until('first start', () => s.trace().length === 1);
  await sleep(200);
  s.end(9);
  await until('start after a crash', () => s.trace().length === 2);
  assert.match(s.log(), /ended by itself \(exit code 9\)[^]*next start in 0\.06 s/);
  await sleep(200);
  s.end(75);
  await until('restart', () => s.trace().length === 3);
  assert.equal(s.log().match(/next start in/g)!.length, 1, 'no pause before a restart');
  await sleep(200);
  s.end(0);
  assert.equal(await k.done, 0);
  assert.ok(existsSync(s.files.stopped));
  assert.equal(existsSync(s.files.keeper), false, 'nobody is in charge any more');
  assert.deepEqual(s.trace(), ['one', 'one', 'one']);
});

test('code that fails the start check: the last good version runs instead, once, until the code is repaired', async (t) => {
  const s = await setup(t);
  s.start();
  await until('last good version', s.good);
  assert.equal(s.good()!.commit, s.first);
  s.commit('broken');
  s.end(75);
  await until('the copy runs', () => s.trace().at(-1) === 'one (copy)');
  const [n] = s.notices();
  assert.equal(n!.title, 'AtlasOS runs an older version');
  assert.equal(n!.level, 1);
  assert.match(n!.text, /SyntaxError: made up/);
  assert.match(n!.text, new RegExp(s.first.slice(0, 10)));
  await sleep(900);
  assert.deepEqual(s.trace(), ['one', 'one (copy)'], 'it stays with it');
  assert.equal(s.good()!.commit, s.first, 'the copy does not declare itself good anew');
  s.end(9);
  await until('a crash of the copy starts the copy', () => s.trace().length === 3);
  assert.equal(s.trace()[2], 'one (copy)');
  const fixed = s.commit('two');
  await sleep(200);
  s.end(75);
  await until('the repaired version', () => s.trace().at(-1) === 'two strict');
  assert.deepEqual(s.notices(), []);
  await until('the new last good version', () => s.good()!.commit === fixed);
});

test('a web app built ahead goes live with a restart, but not with the last good version', async (t) => {
  const s = await setup(t);
  const web = (d: string) => { try { return readFileSync(join(s.root, 'apps', 'web', d, 'index.html'), 'utf8'); } catch { return undefined; } };
  const build = (d: string, text: string) => { mkdirSync(join(s.root, 'apps', 'web', d), { recursive: true }); writeFileSync(join(s.root, 'apps', 'web', d, 'index.html'), text); };
  writeFileSync(join(s.root, '.gitignore'), 'data/\n.scratch/\nnode_modules/\ndist*/\n');
  s.commit('one');
  build('dist', 'first');
  s.start();
  await until('last good version', s.good);
  build('dist-next', 'second');
  await sleep(100);
  assert.equal(web('dist'), 'first', 'not under a running server');
  s.end(75);
  await until('restart', () => s.trace().length === 2);
  assert.deepEqual(['dist', 'dist-old', 'dist-next'].map(web), ['second', 'first', undefined]);
  build('dist-next', 'third');
  s.commit('broken');
  await sleep(200);
  s.end(75);
  await until('the copy runs', () => s.trace().at(-1) === 'one (copy)');
  assert.deepEqual(['dist', 'dist-next'].map(web), ['second', 'third']);
});

test('code that passes the check but dies at the start, or never answers, is replaced too', async (t) => {
  const s = await setup(t);
  s.start();
  await until('last good version', s.good);
  s.commit('dies');
  s.end(75);
  await until('the copy runs', () => s.trace().at(-1) === 'one (copy)');
  assert.deepEqual(s.trace(), ['one', 'dies strict', 'dies strict', 'one (copy)']);
  assert.match(s.notices()[0]!.text, /ended by itself 2 times[^]*boom at the start/);
  s.commit('silent');
  await sleep(200);
  s.end(75);
  await until('the copy runs again', () => s.trace().length === 6);
  assert.deepEqual(s.trace().slice(4), ['silent strict', 'one (copy)']);
  assert.match(s.notices()[0]!.text, /did not answer/);
});

test('without a last good version it goes on trying, and changes that are not committed never become one', async (t) => {
  const s = await setup(t, 'dies');
  s.start();
  await until('several tries', () => s.trace().length >= 4);
  assert.match(s.notices()[0]!.text, /no earlier version/);
  assert.equal(s.good(), undefined);
  s.code('one');
  await until('it runs', () => s.trace().at(-1) === 'one');
  await until('it is seen to run well', () => /not committed/.test(s.log()));
  assert.equal(s.good(), undefined);
});

test('no way back over a changed database: it says so and stays with the current version', async (t) => {
  const s = await setup(t);
  const db = new DatabaseSync(s.files.db);
  db.exec("CREATE TABLE _migrations (module TEXT, step INTEGER); INSERT INTO _migrations VALUES ('kernel', 0)");
  s.start();
  await until('last good version', s.good);
  assert.deepEqual(s.good()!.steps, ['kernel:0']);
  db.exec("INSERT INTO _migrations VALUES ('kernel', 1)");
  db.close();
  s.commit('dies');
  s.end(75);
  await until('the refusal', () => s.notices().length);
  assert.match(s.notices()[0]!.text, /changed the database since \(kernel:1\)/);
  await sleep(500);
  assert.ok(!s.trace().some((l) => l.includes('copy')));
});

test('a damaged database is no reason for an older version', async (t) => {
  const s = await setup(t);
  s.start();
  await until('last good version', s.good);
  s.commit('two');
  s.end(77);
  await until('the notice', () => s.notices().length);
  assert.equal(s.notices()[0]!.title, 'The database of AtlasOS is damaged');
  await until('the next try', () => s.trace().length === 2);
  assert.equal(s.trace()[1], 'two strict');
});

test('only one keeper is in charge; one that was killed does not block the next', async (t) => {
  const s = await setup(t);
  // left behind by a process that is gone, its last beat still fresh
  const gone = Number(execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }));
  write(s.files.keeper, { at: Date.now(), pid: gone });
  s.start();
  await until('start', () => s.trace().length === 1);
  await sleep(200);
  assert.equal(await s.start().done, RUNS_ALREADY);
  assert.deepEqual(s.trace(), ['one']);
});

test('with the computer: it steps aside at the sign-in and takes over when nobody is in charge any more', async (t) => {
  const s = await setup(t);
  const boot = s.start({ boot: true });
  await until('start', () => s.trace().length === 1);
  assert.ok(existsSync(s.files.boot));
  await sleep(200);
  write(s.files.signin, { at: Date.now() });
  await until('stepped aside', () => !existsSync(s.files.boot));
  assert.equal(existsSync(s.files.stopped), false);
  const desktop = s.start();
  await until('the desktop runs it', () => s.trace().length === 2);
  await sleep(800);
  assert.equal(s.trace().length, 2, 'the other one keeps still');
  // a sign-out ends the desktop's keeper without a word
  s.end(0);
  await desktop.done;
  write(s.files.stopped, { at: 0 });
  await until('taken over', () => s.trace().length === 3);
  assert.ok(existsSync(s.files.boot));
  await sleep(300);
  assert.equal(s.trace().length, 3, 'the sign-in from before does not send it away again');
  s.end(0);
  assert.equal(await boot.done, 0, 'switched off on purpose: it ends');
});

test('the copy is brought back to its commit, and a folder that is no copy never leads to the installation', async (t) => {
  const s = await setup(t);
  const git = gitWith('git', s.data);
  const dir = await prepareCopy(git, s.root, s.first);
  assert.equal(homeOf(dir), resolve(s.root));
  assert.equal(homeOf(s.root), resolve(s.root));
  writeFileSync(join(dir, 'apps', 'server', 'src', 'index.ts'), 'tampered');
  writeFileSync(join(dir, 'apps', 'extra.ts'), 'x');
  s.commit('two');
  s.code('not committed');
  await prepareCopy(git, s.root, s.first);
  assert.match(readFileSync(join(dir, 'apps', 'server', 'src', 'index.ts'), 'utf8'), /'one'/);
  assert.equal(existsSync(join(dir, 'apps', 'extra.ts')), false);
  rmSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git'), 'broken');
  await prepareCopy(git, s.root, s.first);
  assert.match(readFileSync(join(dir, 'apps', 'server', 'src', 'index.ts'), 'utf8'), /'one'/);
  assert.match(readFileSync(join(s.root, 'apps', 'server', 'src', 'index.ts'), 'utf8'), /not committed/, 'work in the installation stays');
  assert.equal((await codeOf(git, s.root))!.clean, false);
});

test('a server on one address only is looked for there', () => {
  assert.deepEqual(['0.0.0.0', '::', undefined, '', '192.0.2.7', 'localhost'].map(hostFrom), ['127.0.0.1', '127.0.0.1', '127.0.0.1', '127.0.0.1', '192.0.2.7', 'localhost']);
});

test('what an older version may work with', async () => {
  assert.deepEqual(foreignSteps(['kernel:0', 'todos:0'], ['kernel:0', 'todos:0', 'todos:1', 'new:0']), ['todos:1']);
  const dir = tempDir('steps-');
  assert.deepEqual(await stepsOf(join(dir, 'none.db')), []);
  writeFileSync(join(dir, 'bad.db'), 'no database at all, but long enough to be looked at');
  assert.equal(await stepsOf(join(dir, 'bad.db')), undefined);
});

test('the log is turned over, not begun anew', () => {
  const file = join(tempDir('log-'), 'server.log');
  for (const text of ['first', 'second', 'third', 'fourth']) { writeFileSync(file, text); rotate(file, 3, 2); }
  assert.equal(statSync(file).size, 0);
  assert.equal(readFileSync(file.replace('.log', '.1.log'), 'utf8'), 'fourth');
  assert.equal(readFileSync(file.replace('.log', '.2.log'), 'utf8'), 'third');
  assert.equal(existsSync(file.replace('.log', '.3.log')), false);
});

test('the keeper needs nothing of AtlasOS', () => {
  const text = readFileSync(join(import.meta.dirname, 'keeper.ts'), 'utf8');
  const from = [...text.matchAll(/(?:from|import\() ?'([^']+)'/g)].map((m) => m[1]!);
  assert.ok(from.length > 5);
  assert.deepEqual(from.filter((f) => !f.startsWith('node:')), []);
});
