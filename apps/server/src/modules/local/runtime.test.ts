import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXE, buildsFor, cudaOf, findLlama, pickBuilds } from './runtime.ts';
import type { Release } from './runtime.ts';
import { tempDir } from '../../testing/temp.ts';

const release = (tag: string, names: string[]): Release => ({ tag_name: tag, assets: names.map((name) => ({ name, size: 1, digest: null, browser_download_url: `https://x/${name}`, state: 'uploaded' })) });
const full = release('b20', [
  'cudart-llama-b20-bin-ubuntu-cuda-12.8-x64.tar.gz', 'cudart-llama-bin-win-cuda-12.4-x64.zip', 'cudart-llama-bin-win-cuda-13.5-arm64.zip', 'cudart-llama-bin-win-cuda-13.5-x64.zip',
  'llama-b20-bin-android-arm64.tar.gz', 'llama-b20-bin-ubuntu-arm64.tar.gz', 'llama-b20-bin-ubuntu-cuda-12.8-x64.tar.gz', 'llama-b20-bin-ubuntu-openvino-2026.5.1-x64.tar.gz',
  'llama-b20-bin-ubuntu-vulkan-x64.tar.gz', 'llama-b20-bin-ubuntu-x64.tar.gz', 'llama-b20-bin-win-cpu-x64.zip', 'llama-b20-bin-win-cuda-12.4-x64.zip',
  'llama-b20-bin-win-cuda-13.5-arm64.zip', 'llama-b20-bin-win-cuda-13.5-x64.zip', 'llama-b20-bin-win-vulkan-x64.zip',
]);
const names = (r: Release, platform: string, arch: string, cuda?: string) => buildsFor(r, { platform, arch, cuda }).map((b) => [b.backend, ...b.files.map((f) => f.name)]);

test('the CUDA version is read from both forms of nvidia-smi', () => {
  assert.equal(cudaOf('| NVIDIA-SMI 610.88   KMD Version: 610.88   CUDA UMD Version: 13.3     |'), '13.3');
  assert.equal(cudaOf('| NVIDIA-SMI 550.54   Driver Version: 550.54   CUDA Version: 12.4     |'), '12.4');
  assert.equal(cudaOf('command not found'), undefined);
});

test('the newest CUDA build the driver can run comes first, then Vulkan, then the processor', () => {
  assert.deepEqual(names(full, 'win32', 'x64', '13.3'), [
    ['cuda', 'llama-b20-bin-win-cuda-12.4-x64.zip', 'cudart-llama-bin-win-cuda-12.4-x64.zip'],
    ['vulkan', 'llama-b20-bin-win-vulkan-x64.zip'], ['cpu', 'llama-b20-bin-win-cpu-x64.zip'],
  ]);
  assert.equal(names(full, 'win32', 'x64', '13.5')[0][1], 'llama-b20-bin-win-cuda-13.5-x64.zip');
  assert.equal(names(full, 'win32', 'x64', '11.8')[0][0], 'vulkan');
  assert.deepEqual(names(full, 'linux', 'x64', '13.3').map((b) => b[1]), [
    'llama-b20-bin-ubuntu-cuda-12.8-x64.tar.gz', 'llama-b20-bin-ubuntu-vulkan-x64.tar.gz', 'llama-b20-bin-ubuntu-x64.tar.gz',
  ]);
  assert.deepEqual(names(full, 'win32', 'x64').map((b) => b[0]), ['vulkan', 'cpu']);
  assert.deepEqual(names(full, 'darwin', 'arm64'), []);
});

test('a release still being uploaded does not lead to a worse build', () => {
  const half = release('b21', ['llama-b21-bin-win-cuda-12.4-x64.zip', 'llama-b21-bin-win-vulkan-x64.zip']);
  const on = { platform: 'win32', arch: 'x64', cuda: '13.3' };
  assert.equal(pickBuilds([half, full], on)[0].tag, 'b20');
  assert.equal(pickBuilds([half, full], { ...on, cuda: undefined })[0].tag, 'b21');
  assert.deepEqual(pickBuilds([], on), []);
});

test('the version in use is the one current.json names, if it is there', () => {
  const root = tempDir('llama-');
  assert.equal(findLlama(root), undefined);
  writeFileSync(join(root, 'current.json'), JSON.stringify({ dir: 'b20-cuda', tag: 'b20', backend: 'cuda' }));
  assert.equal(findLlama(root), undefined, 'the folder is gone');
  mkdirSync(join(root, 'b20-cuda'));
  writeFileSync(join(root, 'b20-cuda', EXE), '');
  assert.equal(findLlama(root)?.path, join(root, 'b20-cuda', EXE));
  writeFileSync(join(root, 'current.json'), JSON.stringify({ dir: '../elsewhere', tag: 'b20', backend: 'cuda' }));
  assert.equal(findLlama(root), undefined);
});
