import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareVersions, findKiwixServe, listingFiles, pickBuild } from './tool.ts';
import { parseCatalog, parseSearch } from './index.ts';
import { tempDir } from '../../testing/temp.ts';

const listing = `<pre><a href="../">../</a>
<a href="kiwix-tools_linux-x86_64-3.8.1.tar.gz">x</a> <a href="kiwix-tools_linux-x86_64-3.8.2.tar.gz">x</a> <a href="kiwix-tools_linux-x86_64-3.7.0-2.tar.gz">x</a>
<a href="kiwix-tools_linux-x86_64-musl-3.8.2.tar.gz">x</a> <a href="kiwix-tools_linux-aarch64-3.8.1.tar.gz">x</a> <a href="kiwix-tools_linux-aarch64-3.8.1.tar.gz.md5">x</a>
<a href="kiwix-tools_win-i686-3.7.0.zip">x</a> <a href="kiwix-tools_win-x86_64-3.8.0.zip">x</a> <a href="kiwix-tools_win-x86_64-3.8.1.zip">x</a> <a href="kiwix-tools_win-x86_64-3.8.1.zip.md5">x</a>
<a href="kiwix-tools_macos-arm64-3.8.1.tar.gz">x</a> <a href="feed.xml">feed.xml</a>`;

test('the newest build for the platform is picked from the listing', () => {
  const files = listingFiles(listing);
  assert.equal(pickBuild(files, 'win32', 'x64'), 'kiwix-tools_win-x86_64-3.8.1.zip');
  assert.equal(pickBuild(files, 'linux', 'x64'), 'kiwix-tools_linux-x86_64-3.8.2.tar.gz');
  assert.equal(pickBuild(files, 'linux', 'arm64'), 'kiwix-tools_linux-aarch64-3.8.1.tar.gz');
  assert.equal(pickBuild(files, 'linux', 'riscv64'), undefined);
  assert.equal(pickBuild(files, 'darwin', 'arm64'), undefined);
  assert.equal(pickBuild([], 'win32', 'x64'), undefined);
});

test('versions compare numerically, a build suffix counts', () => {
  assert.ok(compareVersions([3, 10, 0], [3, 9, 0]) > 0);
  assert.ok(compareVersions([3, 7, 0, 2], [3, 7, 0]) > 0);
  assert.equal(compareVersions([3, 8], [3, 8, 0]), 0);
});

test('catalog entries give book name, uuid, title and article count', () => {
  const xml = `<feed><entry><id>urn:uuid:c22094d0-6ad1-6360-36b7-dab953595143</id><title>Wikipedia</title><summary>The free encyclopedia</summary>
    <name>wikipedia_en_all</name><articleCount>19191219</articleCount>
    <link rel="x" href="/api/knowledge/kiwix/catalog/v2/illustration/c2/?size=48" type="image/png"/>
    <link type="text/html" href="/api/knowledge/kiwix/content/wikipedia_en_all_nopic_2026-06" /></entry></feed>`;
  assert.deepEqual(parseCatalog(xml), [{
    uuid: 'c22094d0-6ad1-6360-36b7-dab953595143', name: 'wikipedia_en_all_nopic_2026-06', family: 'wikipedia_en_all',
    title: 'Wikipedia', summary: 'The free encyclopedia', articles: 19191219,
  }]);
});

test('search results lose their markup and keep the text', () => {
  const xml = `<channel><item><title>CAN bus</title><link>/api/knowledge/kiwix/content/b/CAN_bus</link>
    <description><b>CAN</b> <b>bus</b> Controller Area Network &amp; more...... </description><book><title>Wikipedia</title></book></item>
    <item><title>UNI/O</title><link>/api/knowledge/kiwix/content/b/UNI/O</link><description>...<b>bus</b> uses a master</description></item></channel>`;
  assert.deepEqual(parseSearch(xml), [
    { title: 'CAN bus', snippet: 'CAN bus Controller Area Network & more …', link: '/api/knowledge/kiwix/content/b/CAN_bus' },
    { title: 'UNI/O', snippet: '… bus uses a master', link: '/api/knowledge/kiwix/content/b/UNI/O' },
  ]);
});

test('only the copy of AtlasOS is used; without it there is none, whatever the system has', () => {
  const dir = tempDir('kiwix-');
  const own = join(dir, 'kiwix-serve');
  assert.equal(findKiwixServe(own), undefined);
  writeFileSync(own, '');
  assert.equal(findKiwixServe(own), own);
});
