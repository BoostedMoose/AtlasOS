import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { actOf, changedLines, commandPaths, commandWords, patchLines, verbFor } from './act.ts';

const cwd = resolve('/dev-demo');
const at = (...p: string[]) => join(cwd, ...p);

test('the kind of a call, whichever provider makes it', () => {
  const verbs = Object.fromEntries(['Read', 'Edit', 'Write', 'Bash', 'PowerShell', 'Grep', 'Glob', 'WebFetch', 'Agent', 'Task', 'TaskCreate', 'TaskOutput', 'TodoWrite', 'ToolSearch', 'apply_patch', 'shell', 'write_stdin', 'read_file', 'run_command', 'agent.spawnAgent', 'agent.wait', 'mcp__github__search_code', 'playwright.browser_click'].map((t) => [t, verbFor(t)]));
  assert.deepEqual(verbs, {
    Read: 'read', Edit: 'edit', Write: 'edit', Bash: 'run', PowerShell: 'run', Grep: 'search', Glob: 'search', WebFetch: 'web', Agent: 'delegate', Task: 'delegate',
    TaskCreate: 'other', TaskOutput: 'other', TodoWrite: 'other', ToolSearch: 'other', apply_patch: 'edit', shell: 'run', write_stdin: 'run', read_file: 'read', run_command: 'run',
    'agent.spawnAgent': 'delegate', 'agent.wait': 'other', mcp__github__search_code: 'search', 'playwright.browser_click': 'web',
  });
});

test('a command is told by its program and a known subcommand', () => {
  const said: [string, string][] = [
    ['npm test', 'npm test'],
    ['cd apps/web && npm run build -- --watch', 'npm run build'], ['npm run my-own', 'npm run'], ['npm --prefix apps/web test', 'npm test'], ['npm install left-pad', 'npm install'],
    ['node --test "apps/**/*.test.ts" 2>&1 | tail -5', 'node --test'],
    ['git -C C:/dev/x commit -m "fix: the secret plan"', 'git commit'], ['git --no-pager stash list', 'git stash list'], ['git -C status', 'git'],
    ['python3 -m pytest -k x', 'python3 -m pytest'], ['docker compose -f a.yml up -d', 'docker compose up'], ['west build -b nrf52', 'west build'], ['cmake --build out', 'cmake --build'], ['go mod tidy', 'go mod tidy'],
    ['curl -s http://localhost:4780/api | jq .x', 'curl'], ['Get-ChildItem -Path src | Select-Object -First 3', 'Get-ChildItem'], ['& "C:\\Tools\\My App\\west.exe" flash', 'west flash'],
    ['(cd src && make all)', 'make all'], ['cd src', 'cd'], ['constructor x', 'constructor'],
    ['"C:\\Program Files\\nodejs\\node.exe" scripts/build.mjs', 'node'],
    ['bash -lc \'cargo check --all\'', 'cargo check'],
    ['export PATH="$PWD/.tools:$PATH"; pytest tests/test_can.py', 'pytest'],
    ['cat <<EOF > notes.txt\npassword: hunter2\nEOF', 'cat'],
    ['# look around\nls src', 'ls'],
  ];
  for (const [command, words] of said) assert.equal(commandWords(command), words, command);
});

test('nothing secret of a command gets out', () => {
  for (const c of [
    'curl -H "Authorization: Bearer hunter2secret" https://api.example.com/v1?key=hunter2secret',
    'curl https://owner:hunter2secret@example.com/x',
    'API_KEY=hunter2secret npm run deploy', 'API_KEY="hunter2secret; x" npm run deploy', '$env:TOKEN="hunter2secret"; npm run deploy',
    'mysql -phunter2secret db', 'gh auth login --with-token hunter2secret', 'echo hunter2secret | docker login', 'sshpass -p hunter2secret ssh pi',
    'deploy sk-hunter2secret00', 'login owner:hunter2secret@host', 'set-token aZ3hunter2secret9876543210',
    'echo "unclosed hunter2secret',
    'setx DB_PASSWORD hunter2secret', 'redis-cli auth hunter2secret', 'bw unlock hunter2secret', 'openssl passwd hunter2secret', 'cmdkey /pass:hunter2secret', 'vault login hvs.hunter2secret',
    'npm hunter2secret', 'npm run hunter2secret', 'git hunter2secret', 'git -c http.extraHeader=hunter2secret fetch', 'python -m hunter2secret', 'docker login -p hunter2secret', 'node hunter2secret',
    'TOKEN=hunter2secret cmd', 'TOKEN=hunter2secret; mytool', 'cd x && TOKEN="a hunter2secret b" cmd', 'export TOKEN=hunter2secret && npm test', 'set TOKEN=hunter2secret&& npm test', 'env TOKEN=hunter2secret npm test',
    'npm test | grep hunter2secret', 'grep -rn hunter2secret src', 'rg -e hunter2secret src', 'sed -i s/x/hunter2secret/ a.ts', 'npm test && vault login hunter2secret', 'cat a.ts | docker login --password-stdin hunter2secret',
    'PASS=(hunter2secret b)', 'X=`cat a hunter2secret b` npm test', 'export X="$(vault read "a hunter2secret b")"', "X=$'it\\'s hunter2secret' npm test", 'X=${Y:-a hunter2secret b} npm test', "export K=\"it's\" L=(a\nhunter2secret\n)", 'cat <<< hunter2secret', 'vault login <hunter2secret>',
    '"hunter2secret" | docker login --password-stdin', "$p = 'hunter2secret'; Connect-Box $p", '$p = ConvertTo-SecureString "hunter2secret" -AsPlainText', "$x = @'\nit's\nhunter2secret\n'@", '$x = "a`"; hunter2secret b"; npm test', 'Connect-Box -Password `\r\n hunter2secret', '[Net.Cred]::new("a", "hunter2secret")',
    'powershell -Command "$env:T=\'hunter2secret\'; npm test"', 'cmd /c setx T hunter2secret', "pwsh -c \"'hunter2secret' | Set-Clipboard\"", 'https://x.example/hunter2secret', 'owner:hunter2secret@host',
    'sqlcmd --db="C:/a.mdb;Password=hunter2secret"', 'psql postgres://owner:hunter2secret@host/db',
  ]) {
    const act = actOf({ name: 'Bash', input: { command: c }, cwd });
    assert.ok(!JSON.stringify(act).includes('hunter2secret'), `${c} → ${act.text}`);
  }
  const say = (name: string, input: object) => actOf({ name, input, files: name === 'Grep' ? [cwd] : [], cwd }).text;
  const web = (url: string) => say('WebFetch', { url });
  assert.deepEqual(['https://owner:p@ssw0rd@host/x?key=y#z', 'https://owner@host:8443', 'https://owner:p/w0rd@host/x', 'https://owner:p?w@host', 'hunter2'].map(web), ['WebFetch host', 'WebFetch host', 'WebFetch', 'WebFetch', 'WebFetch']);
  assert.deepEqual([say('Grep', { pattern: 'Sommer2024!' }), say('Glob', { pattern: '**/Sommer2024*' }), say('WebSearch', { query: 'Sommer2024' }), say('shell', { command: ['bw', 'unlock', 'Sommer2024'] })], ['Grep dev-demo', 'Glob', 'WebSearch', 'Run bw']);
});

test('files of a command: only what is certain', () => {
  const other = resolve(process.platform === 'win32' ? 'C:/data/other/x.csv' : '/data/other/x.csv');
  assert.deepEqual(commandPaths('npm test', cwd), []);
  assert.deepEqual(commandPaths('ls test', cwd), [at('test')]);
  assert.deepEqual(commandPaths('node src/a.ts --out=src/b.ts other/c.ts', cwd), [at('src', 'a.ts')], 'what a program makes of its words is not known');
  assert.deepEqual(commandPaths('node --test src/a.ts', cwd), [at('src', 'a.ts')]);
  assert.deepEqual(commandPaths('cd src && cat a.ts b.ts', cwd), [at('src', 'a.ts'), at('src', 'b.ts')]);
  assert.deepEqual(commandPaths('(cd src && cat a.ts); cat b.ts', cwd), [at('src', 'a.ts')], 'where it is afterwards is left open');
  assert.deepEqual(commandPaths('head -n 5 a.ts; Get-Content -Raw b.ts -Encoding utf8; rm -rf dist; tail -c x c.ts', cwd), ['a.ts', 'b.ts', 'dist', 'c.ts'].map((f) => at(f)));
  assert.deepEqual(commandPaths('grep -rn needle src/a.ts lib; rg -g x needle src; sed -n 1,5p b.ts; find test -name x', cwd), [at('src', 'a.ts'), at('lib'), at('b.ts'), at('test')]);
  assert.deepEqual(commandPaths('npm test > out/log.txt 2>&1; echo a/b > $null; ssh pi cat /etc/x', cwd), [at('out', 'log.txt')]);
  assert.deepEqual(commandPaths('cat ~/x %TEMP%/y -', cwd), []);
  assert.deepEqual(commandPaths('cd src && npm test', cwd), [at('src')]);
  assert.deepEqual(commandPaths(`python "${other}" *.csv $HOME/x`, cwd), [other]);
  assert.deepEqual(commandPaths('cat a.ts', undefined), []);
  assert.deepEqual(commandPaths('git commit -m "see src/a.ts for more"', cwd), []);
  assert.deepEqual(commandPaths('cat <<EOF\nsrc/a.ts\nEOF', cwd), []);
  if (process.platform === 'win32') assert.deepEqual(commandPaths('cat /c/dev/x.txt', cwd), ['C:\\dev\\x.txt']);
});

test('nothing is looked for on the disk: a share that is gone would hold up the whole server', (t) => {
  const touched: string[] = [];
  for (const f of ['existsSync', 'statSync', 'lstatSync', 'accessSync', 'readdirSync', 'realpathSync'] as const) t.mock.method(fs, f, (p: unknown) => { touched.push(String(p)); throw new Error('asked the disk'); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const root = process.platform === 'win32' ? 'Z:\\proj' : '/mnt/nas';
  assert.deepEqual(actOf({ name: 'Bash', input: { command: `cd ${root} && cat notes.txt` }, cwd }).files, [join(root, 'notes.txt')]);
  assert.deepEqual(actOf({ name: 'Bash', input: { command: 'cat notes.txt' }, cwd: root }).files, [join(root, 'notes.txt')]);
  assert.deepEqual(touched, []);
});

test('a shell that runs somewhere else than the agent works says so; its own folder is no news', () => {
  assert.deepEqual(actOf({ name: 'shell', input: { command: 'make', cwd: at('src') }, cwd }).files, [at('src')]);
  assert.deepEqual(actOf({ name: 'shell', input: { command: 'make', cwd }, cwd }).files, []);
});

test('lines of an edit', () => {
  assert.deepEqual(changedLines('a\nb\nc', 'a\nB\nB2\nc'), { add: 2, del: 1 });
  assert.deepEqual(changedLines('a\nx\nb\ny\nc', 'a\nX\nb\nY\nc'), { add: 2, del: 2 }, 'what stays in between does not count');
  assert.deepEqual(changedLines('', 'one\ntwo\n'), { add: 2, del: 0 });
  assert.deepEqual(patchLines('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n same\n-old\n+new\n+more'), { add: 2, del: 1 });
  assert.deepEqual(patchLines('*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+new\n*** End Patch'), { add: 1, del: 1 });
  const lines = (name: string, input: object) => { const { add, del } = actOf({ name, input, cwd }); return [add, del]; };
  assert.deepEqual(lines('Edit', { old_string: 'a', new_string: 'b\nc' }), [2, 1]);
  assert.deepEqual(lines('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: '' }] }), [1, 2]);
  assert.deepEqual(lines('Write', { content: 'a\nb\n' }), [2, undefined], 'what was there before is not known');
  assert.deepEqual(lines('edit_file', { old_text: 'a', new_text: 'b' }), [1, 1]);
  assert.deepEqual(lines('apply_patch', { changes: [{ add: 3, del: 1 }, { add: 0, del: 2 }] }), [3, 3]);
  assert.deepEqual(lines('Read', { file_path: 'a' }), [undefined, undefined]);
});

test('a step in few words', () => {
  const say = (name: string, input: object, files?: string[]) => actOf({ name, input, files, cwd }).text;
  assert.equal(say('Edit', {}, [at('src', 'a.ts')]), 'Edit a.ts');
  assert.equal(say('apply_patch', {}, ['src/a.ts']), 'Edit a.ts');
  assert.equal(say('shell', { command: ['bash', '-lc', 'npm test'] }), 'Run npm test');
  assert.equal(say('Grep', { pattern: 'labels' }, [cwd]), 'Grep dev-demo');
  assert.equal(say('WebFetch', { url: 'https://docs.python.org/3/?q=1' }), 'WebFetch docs.python.org');
  assert.equal(say('Agent', { description: 'Check labels', prompt: 'long' }), 'Agent Check labels');
  assert.equal(say('TodoWrite', { todos: [] }), 'TodoWrite');
});
