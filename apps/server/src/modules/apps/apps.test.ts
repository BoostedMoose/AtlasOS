import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { optionValue, splitCommand } from './cmdline.ts';
import { combineGpus, parseNvidiaSmi } from './stats.ts';
import { descendants, parseNetstat, parseSs, sameImage } from './runner.ts';
import { explain, healthOf, healthTarget, isLoopbackUrl, probe, tcpReach } from './health.ts';
import { comfyCommandFromBat } from './detect.ts';
import { previousLog, rotateIfBig, tailLines } from './logs.ts';
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../testing/temp.ts';

// ── command lines ──

test('splitCommand: Windows paths keep their backslashes', () => {
  assert.deepEqual(
    splitCommand('.\\python_embeded\\python.exe -s ComfyUI\\main.py --windows-standalone-build', 'win32'),
    ['.\\python_embeded\\python.exe', '-s', 'ComfyUI\\main.py', '--windows-standalone-build'],
  );
});

test('splitCommand: Windows quotes group, \\" is a quote, single quotes are plain', () => {
  assert.deepEqual(splitCommand('"C:\\Program Files\\llama\\llama-server.exe" -m "D:\\models\\q 4.gguf" --port 9931', 'win32'),
    ['C:\\Program Files\\llama\\llama-server.exe', '-m', 'D:\\models\\q 4.gguf', '--port', '9931']);
  assert.deepEqual(splitCommand('echo \\"hi\\" \'x y\'', 'win32'), ['echo', '"hi"', "'x", "y'"]);
  assert.deepEqual(splitCommand('app ""', 'win32'), ['app', '']);
});

test('splitCommand: Windows shell syntax needs cmd', () => {
  assert.equal(splitCommand('run.bat && pause', 'win32'), null);
  assert.equal(splitCommand('server > out.txt', 'win32'), null);
  assert.equal(splitCommand('%USERPROFILE%\\app.exe', 'win32'), null);
  assert.deepEqual(splitCommand('app "a & b"', 'win32'), ['app', 'a & b'], 'inside quotes it is text');
});

test('splitCommand: POSIX quoting and escapes', () => {
  assert.deepEqual(splitCommand("python3 main.py --listen 0.0.0.0 --port 8188", 'linux'), ['python3', 'main.py', '--listen', '0.0.0.0', '--port', '8188']);
  assert.deepEqual(splitCommand(`'/opt/my app/run' "a \\"b\\" c" d\\ e`, 'linux'), ['/opt/my app/run', 'a "b" c', 'd e']);
  assert.deepEqual(splitCommand('  spaced\t  out  ', 'linux'), ['spaced', 'out']);
});

test('splitCommand: POSIX shell syntax needs sh', () => {
  for (const line of ['a | b', 'a && b', 'a; b', 'echo $HOME', 'ls *.py', 'FOO=1 app', 'cd x && ./run.sh', 'a > log', '~/bin/app']) {
    assert.equal(splitCommand(line, 'linux'), null, line);
  }
  assert.equal(splitCommand('"unterminated', 'linux'), null);
  assert.equal(splitCommand('   ', 'linux'), null);
});

test('optionValue reads --name value and --name=value', () => {
  assert.equal(optionValue(['main.py', '--port', '8190'], '--port'), '8190');
  assert.equal(optionValue(['main.py', '--port=8191'], '--port'), '8191');
  assert.equal(optionValue(['main.py'], '--port'), undefined);
});

// ── nvidia-smi ──

test('parseNvidiaSmi: one GPU, nounits', () => {
  assert.deepEqual(parseNvidiaSmi('NVIDIA GeForce RTX 1000, 84, 14411, 16376\r\n'), [
    { name: 'NVIDIA GeForce RTX 1000', utilPct: 84, vramUsedGb: 14.1, vramTotalGb: 16 },
  ]);
});

test('parseNvidiaSmi: units, N/A, header, warnings and commas in names', () => {
  const text = [
    'name, utilization.gpu [%], memory.used [MiB], memory.total [MiB]',
    'WARNING: infoROM is corrupted at gpu 0000:01:00.0',
    'NVIDIA RTX A2000, Laptop GPU, [N/A], 512 MiB, 4096 MiB',
    'Tesla T4, 7 %, 1024 MiB, 15360 MiB',
    'Broken line',
    '',
  ].join('\n');
  assert.deepEqual(parseNvidiaSmi(text), [
    { name: 'NVIDIA RTX A2000, Laptop GPU', utilPct: 0, vramUsedGb: 0.5, vramTotalGb: 4 },
    { name: 'Tesla T4', utilPct: 7, vramUsedGb: 1, vramTotalGb: 15 },
  ]);
});

test('parseNvidiaSmi: error output gives nothing', () => {
  assert.deepEqual(parseNvidiaSmi('NVIDIA-SMI has failed because it couldn\'t communicate with the NVIDIA driver.'), []);
  assert.deepEqual(parseNvidiaSmi('No devices were found'), []);
});

test('combineGpus sums memory and takes the highest load', () => {
  const g = combineGpus([
    { name: 'A', utilPct: 10, vramUsedGb: 1, vramTotalGb: 8 },
    { name: 'A', utilPct: 60, vramUsedGb: 2.5, vramTotalGb: 8 },
  ]);
  assert.deepEqual(g, { name: 'A ×2', utilPct: 60, vramUsedGb: 3.5, vramTotalGb: 16 });
  assert.equal(combineGpus([]), undefined);
});

// ── processes and ports ──

test('parseNetstat finds the listening pid for a port', () => {
  const text = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1234
  TCP    127.0.0.1:9931         0.0.0.0:0              LISTENING       35200
  TCP    127.0.0.1:9931         127.0.0.1:50122        ESTABLISHED     35200
  TCP    127.0.0.1:50122        127.0.0.1:9931         ESTABLISHED     777
  TCP    [::]:8188              [::]:0                 LISTENING       4242
`;
  assert.equal(parseNetstat(text, 9931), 35200);
  assert.equal(parseNetstat(text, 8188), 4242);
  assert.equal(parseNetstat(text, 50122), undefined, 'only listening sockets');
  assert.equal(parseNetstat(text, 993), undefined, 'port must match exactly');
  const german = '  TCP    127.0.0.1:4811         0.0.0.0:0              ABH\u00d6REN         33920\n  TCP    127.0.0.1:4811         127.0.0.1:51236        WARTEND         0';
  assert.equal(parseNetstat(german, 4811), 33920, 'translated state names');
});

test('parseSs finds the listening pid for a port', () => {
  const text = [
    'LISTEN 0      4096       0.0.0.0:9931      0.0.0.0:*    users:(("llama-server",pid=2211,fd=3))',
    'LISTEN 0      511           [::]:8188         [::]:*    users:(("python3",pid=3300,fd=12))',
    'LISTEN 0      128     127.0.0.53%lo:53     0.0.0.0:*',
  ].join('\n');
  assert.equal(parseSs(text, 9931), 2211);
  assert.equal(parseSs(text, 8188), 3300);
  assert.equal(parseSs(text, 53), undefined, 'no pid shown');
});

test('descendants follows parent links', () => {
  const list = [
    { pid: 1, ppid: 0, name: 'init' }, { pid: 10, ppid: 1, name: 'cmd.exe' }, { pid: 11, ppid: 10, name: 'python.exe' },
    { pid: 12, ppid: 11, name: 'git.exe' }, { pid: 20, ppid: 1, name: 'other' }, { pid: 30, ppid: 99, name: 'orphan' },
  ];
  assert.deepEqual(descendants([10], list).map((p) => p.pid).sort(), [10, 11, 12]);
  assert.deepEqual(descendants([99, 11], list).map((p) => p.pid).sort(), [11, 12, 30], 'a dead root still finds its children');
});

test('sameImage ignores path, extension and case', () => {
  assert.ok(sameImage('C:\\x\\Node.EXE', 'node.exe'));
  assert.ok(sameImage('/usr/bin/python3', 'python3'));
  assert.ok(sameImage('llama-server-cuda-x', 'llama-server-cu'), 'Linux truncates names to 15 characters');
  assert.ok(!sameImage('node.exe', 'python.exe'));
});

// ── health ──

test('healthTarget joins url and health path', () => {
  assert.equal(healthTarget('http://127.0.0.1:9931', '/health'), 'http://127.0.0.1:9931/health');
  assert.equal(healthTarget('http://host:8188/', '/system_stats'), 'http://host:8188/system_stats');
  assert.equal(healthTarget('http://host/app', 'status'), 'http://host/app/status');
  assert.equal(healthTarget('http://host:1/', undefined), 'http://host:1/');
});

test('isLoopbackUrl', () => {
  assert.ok(isLoopbackUrl('http://localhost:8188'));
  assert.ok(isLoopbackUrl('http://127.0.0.1:9931/v1'));
  assert.ok(isLoopbackUrl('http://[::1]:80'));
  assert.ok(!isLoopbackUrl('http://192.168.1.20:8188'));
  assert.ok(!isLoopbackUrl('not a url'));
});

test('probe: up, not ready, refused, bad url', async () => {
  const server = createServer((req, res) => {
    res.statusCode = req.url === '/loading' ? 503 : req.url === '/missing' ? 404 : 200;
    res.end('x');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const up = await probe(`http://127.0.0.1:${port}/`);
    assert.equal(up.status, 200);
    assert.equal(healthOf(up), 'up');
    assert.match(explain('Test', up), /HTTP 200/);
    const loading = await probe(`http://127.0.0.1:${port}/loading`);
    assert.equal(healthOf(loading), 'down');
    assert.ok(loading.answered);
    assert.match(explain('Test', loading), /not ready/);
    const missing = await probe(`http://127.0.0.1:${port}/missing`);
    assert.equal(healthOf(missing), 'up', 'a 404 still means it answers');
  } finally {
    server.close();
  }
  const refused = await probe(`http://127.0.0.1:${port}/`, 1500);
  assert.equal(refused.answered, false);
  assert.equal(healthOf(refused), 'down');
  assert.match(explain('Test', refused), /Nothing is listening|could not be reached|No answer/);
  const bad = await probe('ftp://x');
  assert.equal(bad.code, 'BAD_URL');
  assert.equal(healthOf(undefined), 'unknown');
});

test('tcpReach: a refused port proves the host is there', async () => {
  const r = await tcpReach('127.0.0.1', 1, 1500);
  assert.equal(r.reachable, true);
});

// ── detect ──

test('comfyCommandFromBat takes the python line', () => {
  const bat = [
    '.\\python_embeded\\python.exe -s ComfyUI\\main.py --windows-standalone-build --reserve-vram 1.5',
    'echo If you see this and ComfyUI did not start try updating your Nvidia Drivers',
    'pause',
  ].join('\r\n');
  assert.equal(comfyCommandFromBat(bat), '.\\python_embeded\\python.exe -s ComfyUI\\main.py --windows-standalone-build --reserve-vram 1.5');
  assert.equal(comfyCommandFromBat('rem python main.py\r\npause'), undefined);
});

// ── logs ──

test('rotateIfBig copies and truncates; tailLines reaches into the rotated file', () => {
  const dir = tempDir('atlas-logs-');
  try {
    const file = join(dir, 'app.log');
    writeFileSync(file, Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\r\n') + '\n');
    assert.equal(rotateIfBig(file, 1_000_000), false, 'small files stay');
    assert.equal(rotateIfBig(file, 100), true);
    assert.equal(readFileSync(file, 'utf8'), '');
    assert.match(readFileSync(previousLog(file), 'utf8'), /line 50/);
    writeFileSync(file, 'new 1\n\x1b[32mnew 2\x1b[0m\n', { flag: 'a' });
    assert.deepEqual(tailLines(file, 4), ['line 49', 'line 50', 'new 1', 'new 2']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
