import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { splitCommand } from '../apps/cmdline.ts';
import { findModels, launchOf, modelFolders, projectorFor } from './managed.ts';
import { tempDir } from '../../testing/temp.ts';

const dir = tempDir('models ');
const put = (path: string, bytes = 100_000_000) => { const p = join(dir, path); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, Buffer.alloc(bytes)); return p; };
const split = put('repo/big-00001-of-00002.gguf');
put('repo/big-00002-of-00002.gguf');
put('repo/mmproj-BF16.gguf', 10);
const eyes = put('repo/mmproj-F16.gguf', 10);
const plain = put('plain/small.gguf');
put('half/broken-00001-of-00003.gguf', 10);
put('plain/readme.txt', 10);

test('models are found with their parts as one; projectors and unfinished downloads are no models', async () => {
  assert.deepEqual(await findModels([dir, join(dir, 'nowhere')]), [
    { path: split, name: 'big', sizeGb: 0.2, vision: true },
    { path: plain, name: 'small', sizeGb: 0.1, vision: false },
  ]);
});

test('the command line names program, file, eyes, port and context, and splits back into its parts', () => {
  const exe = join(dir, 'llama-server');
  const l = launchOf({ file: `"${split}"`, baseUrl: 'http://127.0.0.1:9940/v1', contextTokens: 16384, args: '--reasoning-budget 0' }, exe);
  assert.deepEqual(splitCommand(l.command!), [
    exe, '-m', split, '--mmproj', eyes, '--host', '127.0.0.1', '--port', '9940', '-c', '16384', '--jinja', '--load-mode', 'none', '--reasoning-budget', '0',
  ]);
  assert.equal(projectorFor(plain), undefined);
  assert.doesNotMatch(launchOf({ file: split, args: '--no-mmproj' }, exe).command!, /mmproj-F16/);
});

test('without a file AtlasOS runs nothing; what is missing is said', () => {
  assert.deepEqual(launchOf(undefined), { managed: false });
  assert.deepEqual(launchOf({ file: ' ', start: 'ollama serve' }), { managed: false });
  assert.match(launchOf({ file: join(dir, 'gone.gguf') }, 'x').problem!, /does not exist/);
  const l = launchOf({ file: plain }, '');
  assert.equal(l.missingTool, true);
  assert.equal(l.command, undefined);
});

test('the folder of the model in use is searched, above the repository in a Hugging Face cache', () => {
  assert.ok(modelFolders(join(dir, 'models--a--b', 'snapshots', 'c', 'm.gguf')).includes(dir));
  assert.ok(modelFolders(plain).includes(join(dir, 'plain')));
});

test('the model is read into memory in one go, unless the arguments say how to load it', () => {
  const file = join(tempDir('mode-'), 'm.gguf');
  writeFileSync(file, 'x');
  const modes = (args: string) => launchOf({ file, args }, 'llama-server').command!.match(/(-lm|--load-mode|--mlock|--no-mmap)\b/g);
  assert.deepEqual(modes(''), ['--load-mode']);
  assert.deepEqual(modes('--threads 8'), ['--load-mode']);
  assert.deepEqual(modes('--load-mode mmap'), ['--load-mode']);
  assert.deepEqual(modes('-lm dio'), ['-lm']);
  assert.deepEqual(modes('--mlock'), ['--mlock']);
});
