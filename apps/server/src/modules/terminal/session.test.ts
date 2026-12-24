// Real shells in temporary folders: every shell this computer has goes through the same commands.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tempDir } from '../../testing/temp.ts';
import { pidAlive } from '../apps/runner.ts';
import { KEEP_CHARS, Terminal } from './session.ts';
import { findShells } from './shells.ts';
import type { Shell } from './shells.ts';

const node = process.execPath.replaceAll('\\', '/');
const open: Terminal[] = [];
after(() => Promise.all(open.map((t) => t.close())));

async function terminal(shell: Shell) {
  const dir = realpathSync.native(tempDir());
  const t = new Terminal({ id: 'term-x', shell, cwd: dir, device: 'dev-1' });
  open.push(t);
  await t.begin();
  return { t, dir };
}

async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await ok()) return; await new Promise((r) => setTimeout(r, 40)); }
  assert.fail(`did not happen in time: ${what}`);
}

async function run(t: Terminal, command: string) {
  const c = t.run(command);
  await until(command, () => !t.busy);
  const r = await t.read({ from: c.at });
  return { code: c.code, text: r.text.slice(0, c.end! - r.from).replaceAll('\r\n', '\n'), c };
}
const all = async (t: Terminal) => (await t.read()).text;

for (const shell of findShells()) {
  const ps = shell.kind === 'powershell';
  /** a node program from a file, so no shell has to quote it */
  const program = (dir: string, name: string, code: string) => { writeFileSync(join(dir, name), code); return `${ps ? '& ' : ''}"${node}" ${name}`; };

  test(`${shell.name}: folder and environment go on from command to command`, async () => {
    const { t, dir } = await terminal(shell);
    mkdirSync(join(dir, 'sub dir'));
    assert.equal(t.cwd, resolve(dir));
    assert.equal((await run(t, 'cd "sub dir"')).code, 0);
    assert.equal(t.cwd, join(dir, 'sub dir'));
    assert.equal(t.info().title, 'sub dir');
    const said = program(join(dir, 'sub dir'), 'env.cjs', 'console.log(process.cwd() + "|" + process.env.FOO + "|" + Object.keys(process.env).some((k) => k.startsWith("ATLAS_")))');
    const value = `a 'b' "c" $x ä`;
    await run(t, ps ? `$env:FOO = @'\n${value}\n'@` : `export FOO='${value.replaceAll("'", `'\\''`)}'`);
    assert.equal((await run(t, said)).text.trim(), `${join(dir, 'sub dir')}|${value}|false`);
    // a command that fails, and one that leaves the shell, keep both
    assert.notEqual((await run(t, 'cd nowhere')).code, 0);
    await run(t, 'cd ..; exit 3');
    assert.equal(t.cwd, resolve(dir));
    await run(t, ps ? 'Remove-Item env:FOO' : 'unset FOO');
    assert.match((await run(t, `cd "sub dir"; ${said}`)).text, /\|undefined\|/);
  });

  test(`${shell.name}: exit codes, errors, text the shell cannot read`, async () => {
    const { t, dir } = await terminal(shell);
    assert.deepEqual([(await run(t, 'echo "ä€"')).text, (await run(t, 'echo hi # done')).code], ['ä€\n', 0]);
    assert.equal((await run(t, 'exit 3')).code, 3);
    const five = await run(t, program(dir, 'five.cjs', 'console.error("no luck"); process.exitCode = 5'));
    assert.deepEqual([five.code, five.text], [5, 'no luck\n']);
    const unread = await run(t, ps ? 'if (' : 'if [');
    assert.notEqual(unread.code, 0);
    assert.ok(unread.text.length > 5 && !unread.text.includes('__atlas'), unread.text);
    assert.notEqual((await run(t, 'surely-no-such-program')).code, 0);
    assert.ok(!(await all(t)).includes('[atlas:'), 'the note between the marks is never shown');
  });

  test(`${shell.name}: output arrives while the command runs, and input reaches it`, async () => {
    const { t, dir } = await terminal(shell);
    const c = t.run(program(dir, 'ask.cjs', 'process.stdout.write("name? "); process.stdin.once("data", (d) => { console.log("hello " + String(d).trim()); process.stdin.once("end", () => console.log("done")).resume(); })'));
    const first = await t.read();
    assert.equal(first.info!.running!.id, c.id);
    // the question has no line end and is there all the same; nobody has to ask twice for it
    let r = first;
    while (!r.text.includes('name? ')) r = await t.read({ from: 0, rev: r.rev, wait: 10_000 });
    assert.throws(() => t.run('echo second'), /still running/);
    t.input('Ada');
    await until('greeting', async () => (await all(t)).includes('hello Ada'));
    t.input('', true);
    await until('end', () => !t.busy);
    assert.equal(c.code, 0);
    assert.match(await all(t), /name\? Ada\n(?:.*\n)?hello Ada\r?\ndone/);
    assert.throws(() => t.input('late'), /Nothing is running/);
  });

  test(`${shell.name}: Ctrl+C ends the whole tree, and the terminal goes on`, async () => {
    const { t, dir } = await terminal(shell);
    writeFileSync(join(dir, 'child.cjs'), 'require("fs").writeFileSync("child.pid", String(process.pid)); setInterval(() => {}, 1000)');
    const c = t.run(program(dir, 'parent.cjs', 'require("child_process").spawn(process.execPath, ["child.cjs"], { stdio: "inherit" }); setInterval(() => {}, 1000)'));
    const file = join(dir, 'child.pid');
    await until('the child', () => existsSync(file) && !!readFileSync(file, 'utf8'));
    const pid = Number(readFileSync(file, 'utf8'));
    assert.ok(pidAlive(pid));
    assert.equal(await t.interrupt(), true);
    await until('the child to end', () => !pidAlive(pid));
    assert.equal(t.busy, false);
    assert.equal(c.stopped, true);
    assert.match((await run(t, 'echo again')).text, /^again/);
    assert.equal(await t.interrupt(), false, 'nothing to end');
  });

  test(`${shell.name}: what a command leaves in the background is named and ends with the terminal`, async () => {
    const { t, dir } = await terminal(shell);
    writeFileSync(join(dir, 'left.cjs'), 'require("fs").writeFileSync("left.pid", String(process.pid)); setInterval(() => {}, 1000)');
    await run(t, ps ? `Start-Process -NoNewWindow "${node}" left.cjs` : `"${node}" left.cjs &`);
    await until('it to be found', () => t.background > 0);
    const file = join(dir, 'left.pid');
    await until('its pid', () => existsSync(file) && !!readFileSync(file, 'utf8'));
    const pid = Number(readFileSync(file, 'utf8'));
    assert.ok(pidAlive(pid));
    await t.close();
    await until('it to end', () => !pidAlive(pid));
    assert.equal((await t.read()).gone, true);
  });

  test(`${shell.name}: megabytes of output are cut at the front, and positions stay right`, async () => {
    const { t, dir } = await terminal(shell);
    await run(t, 'echo early');
    const { c } = await run(t, program(dir, 'much.cjs', 'const l = "x".repeat(99); let s = ""; for (let i = 0; i < 50000; i++) s += l + "\\n"; process.stdout.write(s + "the end\\n")'));
    assert.equal(c.code, 0);
    const last = await t.read();
    assert.match(last.text, /the end\r?\n$/);
    assert.ok(last.kept > 4_000_000, `${last.kept}`);
    assert.ok(last.next - last.kept <= KEEP_CHARS * 1.5);
    const old = await t.read({ from: 0 });
    assert.equal(old.from, last.kept, 'an old position is moved up to what is kept');
    assert.equal(old.rev, 0, 'there is more to fetch');
    let text = old.text, next = old.next;
    while (next < last.next) { const r = await t.read({ from: next }); assert.equal(r.from, next); text += r.text; next = r.next; }
    assert.ok(text.endsWith(last.text.slice(-1000)));
    assert.match((await run(t, 'echo after')).text, /^after/);
  });

  test(`${shell.name}: a folder that was deleted does not end the terminal`, async () => {
    const { t, dir } = await terminal(shell);
    mkdirSync(join(dir, 'gone'));
    await run(t, 'cd gone');
    rmdirSync(join(dir, 'gone'));
    const r = await run(t, 'echo still');
    assert.match(r.text, /is gone; this runs in .*\n?still/s);
    assert.equal(t.cwd, resolve(dir));
  });
}

test('a shell that does not start says so', async () => {
  const t = new Terminal({ id: 'x', shell: { id: 'sh', name: 'nothing', exe: join(tempDir(), 'no-such-shell'), kind: 'posix' }, cwd: tempDir() });
  await assert.rejects(t.begin(), /could not be started/);
});

test('waiting ends when the time is up, when the device is signed out and when the terminal ends', async () => {
  const { t } = await terminal(findShells()[0]);
  const { rev, next } = await t.read();
  const at = Date.now();
  await t.read({ from: next, rev, wait: 150 });
  assert.ok(Date.now() - at >= 140);
  const long = t.read({ from: next, rev, wait: 20_000, device: 'phone' });
  t.forget('phone');
  await long;
  const other = t.read({ from: next, rev, wait: 20_000 });
  await t.close();
  assert.equal((await other).gone, true);
  assert.ok(Date.now() - at < 10_000);
});
