import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { RESOURCES_DIR, resourceFolders } from '../../kernel/config.ts';
import { tempDir } from '../../testing/temp.ts';
import { fetchPart, Hopeless } from './download.ts';
import { createJobs } from './jobs.ts';
import type { Job } from './jobs.ts';
import { archivePart, familyOf, parseLibraryFeed, STANDARD, variantsOf } from './sources.ts';
import type { Part } from './sources.ts';

const data = randomBytes(300_000);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
type Serve = (start: number, res: ServerResponse) => void;

/** A server for one file; `serve` may misbehave. Remembers where each request began. */
async function site(serve?: Serve) {
  const from: number[] = [];
  const server = createServer((req, res) => {
    const start = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
    from.push(start);
    if (serve) return serve(start, res);
    res.writeHead(start ? 206 : 200, { 'content-length': data.length - start, ...(start ? { 'content-range': `bytes ${start}-${data.length - 1}/${data.length}` } : {}) });
    res.end(data.subarray(start));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/file`;
  return { from, part: { name: 'file.zim', url, size: data.length, sha256: sha(data) } as Part, close: () => { server.closeAllConnections(); server.close(); } };
}
const quick = { got: () => {}, wait: () => 1 };
const never = new AbortController().signal;

test('a broken connection goes on where it stopped', async () => {
  let n = 0;
  const s = await site((start, res) => {
    res.writeHead(start ? 206 : 200, { 'content-length': data.length - start, ...(start ? { 'content-range': `bytes ${start}-${data.length - 1}/${data.length}` } : {}) });
    if (n++ < 3) res.write(data.subarray(start, start + 50_000), () => setTimeout(() => res.destroy(), 20)); else res.end(data.subarray(start));
  });
  const dir = tempDir();
  try {
    assert.equal(await fetchPart(s.part, dir, { ...quick, signal: never }), true);
    assert.deepEqual(readFileSync(join(dir, 'file.zim')), data);
    assert.ok(!existsSync(join(dir, 'file.zim.part')));
    assert.ok(s.from.length === 4 && s.from.slice(1).every((x, i) => x > s.from[i]), `began at ${s.from}`);
  } finally { s.close(); }
});

test('it goes on from a .part file; a server that cannot continue starts anew', async () => {
  for (const ranges of [true, false]) {
    const s = await site(ranges ? undefined : (_start, res) => { res.writeHead(200, { 'content-length': data.length }); res.end(data); });
    const dir = tempDir();
    writeFileSync(join(dir, 'file.zim.part'), data.subarray(0, 120_000));
    try {
      await fetchPart(s.part, dir, { ...quick, signal: never });
      assert.deepEqual(readFileSync(join(dir, 'file.zim')), data);
      assert.deepEqual(s.from, [120_000]);
    } finally { s.close(); }
  }
});

test('nothing wrong is kept: another checksum, more bytes than published, a file of the owner\'s', async () => {
  const s = await site();
  const dir = tempDir();
  try {
    await assert.rejects(fetchPart({ ...s.part, sha256: '0'.repeat(64) }, dir, { ...quick, signal: never }), /checksum/);
    await assert.rejects(fetchPart({ ...s.part, size: 1000 }, dir, { ...quick, signal: never }), /larger than published/);
    assert.ok(!existsSync(join(dir, 'file.zim')));
    writeFileSync(join(dir, 'file.zim'), 'mine');
    await assert.rejects(fetchPart(s.part, dir, { ...quick, signal: never }), Hopeless);
    assert.equal(readFileSync(join(dir, 'file.zim'), 'utf8'), 'mine');
  } finally { s.close(); }
});

test('a file that is gone is not asked for again; a silent server is given up', async () => {
  const gone = await site((_s, res) => { res.writeHead(404); res.end(); });
  const silent = await site((_s, res) => { res.writeHead(200, { 'content-length': data.length }); res.write(data.subarray(0, 10)); });
  try {
    await assert.rejects(fetchPart(gone.part, tempDir(), { ...quick, signal: never }), /not available any more/);
    assert.equal(gone.from.length, 1);
    await assert.rejects(fetchPart(silent.part, tempDir(), { ...quick, signal: never, stallMs: 30 }), /failed 8 times/);
  } finally { gone.close(); silent.close(); }
});

/** the list of downloads with a server that holds back the end until `go` */
async function world() {
  let go = () => {};
  const open = new Promise<void>((r) => { go = r; });
  const s = await site((start, res) => {
    res.writeHead(start ? 206 : 200, { 'content-length': data.length - start, ...(start ? { 'content-range': `bytes ${start}-${data.length - 1}/${data.length}` } : {}) });
    if (start < 100_000) res.write(data.subarray(start, 100_000));
    void open.then(() => res.end(data.subarray(Math.max(start, 100_000))));
  });
  const folder = tempDir();
  const ended: string[] = [];
  let done = () => {};
  const over = new Promise<void>((r) => { done = r; });
  const make = (free = 1e12) => createJobs({ file: join(folder, 'list.json'), free: async () => free, fetching: quick, done: (j) => { ended.push(`done ${j.title}`); done(); }, failed: (j) => { ended.push(`failed ${j.reason}`); done(); } });
  const want: Pick<Job, 'kind' | 'title' | 'folder' | 'dir' | 'parts'> = { kind: 'model', title: 'Tiny', folder, dir: join(folder, 'models', 'maker', 'tiny'), parts: [{ ...s.part, name: 'tiny.gguf' }] };
  const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok()); };
  return { s, folder, ended, over, make, want, until, go };
}

test('pause, restart of AtlasOS, go on, done', async () => {
  const w = await world();
  try {
    let jobs = w.make();
    const { id } = await jobs.start(w.want);
    await w.until(() => jobs.list()[0].got === 100_000);
    await assert.rejects(jobs.start(w.want), /already/);
    await jobs.pause(id);
    assert.deepEqual([jobs.list()[0].state, jobs.list()[0].got], ['paused', 100_000]);
    await jobs.resume(id);
    await jobs.stop();
    // the next start of the server
    jobs = w.make();
    assert.equal(jobs.list()[0].state, 'running');
    jobs.begin();
    w.go();
    await w.over;
    assert.deepEqual(w.ended, ['done Tiny']);
    assert.deepEqual(readFileSync(join(w.want.dir, 'tiny.gguf')), data);
    await assert.rejects(jobs.start(w.want), /there already/);
    await jobs.cancel(id);
    assert.ok(existsSync(join(w.want.dir, 'tiny.gguf')), 'a finished one only leaves the list');
    assert.equal(w.make().list().length, 0);
  } finally { w.s.close(); }
});

test('cancelling removes what was fetched, and nothing else', async () => {
  const w = await world();
  try {
    const jobs = w.make();
    const { id } = await jobs.start(w.want);
    await w.until(() => jobs.list()[0].got === 100_000);
    writeFileSync(join(w.want.dir, 'note.txt'), 'mine');
    await jobs.cancel(id);
    assert.ok(!existsSync(join(w.want.dir, 'tiny.gguf.part')));
    assert.ok(existsSync(join(w.want.dir, 'note.txt')));
    assert.deepEqual([jobs.list(), w.ended], [[], []]);
  } finally { w.s.close(); }
});

test('without room nothing starts', async () => {
  const w = await world();
  try {
    await assert.rejects(w.make(5e9).start(w.want), /Not enough space/);
    assert.ok(!existsSync(w.want.dir));
  } finally { w.s.close(); }
});

test('a repository: the parts of a split model are one, with its eyes; unfinished and helper files are left out', () => {
  const file = (rfilename: string, size: number) => ({ rfilename, size, lfs: { sha256: 'a'.repeat(64), size } });
  const list = variantsOf('maker/tiny', 'b'.repeat(40), [
    file('Q8/tiny-Q8-00002-of-00002.gguf', 30), file('Q8/tiny-Q8-00001-of-00002.gguf', 50), file('tiny-Q4.gguf', 40), file('BF16/tiny-BF16-00001-of-00003.gguf', 90),
    file('mmproj-BF16.gguf', 6), file('mmproj-F16.gguf', 5), file('MTP/mtp-tiny.gguf', 3), { rfilename: 'README.md', size: 1 }, { rfilename: 'plain.gguf', size: 9 },
  ]);
  assert.deepEqual(list.map((v) => [v.id, v.bytes, v.parts.map((p) => p.name)]), [
    ['tiny-Q4', 45, ['mmproj-F16.gguf', 'tiny-Q4.gguf']],
    ['tiny-Q8', 85, ['mmproj-F16.gguf', 'tiny-Q8-00001-of-00002.gguf', 'tiny-Q8-00002-of-00002.gguf']],
  ]);
  assert.equal(list[1].parts[1].url, `https://huggingface.co/maker/tiny/resolve/${'b'.repeat(40)}/Q8/tiny-Q8-00001-of-00002.gguf`);
});

test('the Kiwix library', async () => {
  const entry = (href: string) => `<entry><title>Wikipedia</title><summary>Die freie &amp; offene</summary><language>deu</language><name>wikipedia_de_all</name><flavour>maxi</flavour><articleCount>5774556</articleCount>
    <link type="text/html" href="https://x/content/a" /><author><name>Someone</name></author>
    <link rel="http://opds-spec.org/acquisition/open-access" type="application/x-zim" href="${href}" length="50179759187" /></entry>`;
  const [a, ...rest] = parseLibraryFeed(`<feed>${entry('https://lb.x/zim/wikipedia/wikipedia_de_all_maxi_2026-12.zim')}${entry('https://lb.x/zim/../secret.zim')}</feed>`);
  assert.deepEqual(a, { file: 'wikipedia/wikipedia_de_all_maxi_2026-12.zim', bytes: 50179759187, title: 'Wikipedia', summary: 'Die freie & offene', language: 'deu', flavour: 'maxi', date: '2026-12', articles: 5774556 });
  assert.equal(rest.length, 0);
  await assert.rejects(archivePart('../x.zim'), /category\/name/);
  await assert.rejects(archivePart('https://elsewhere/x.zim'), /category\/name/);
  assert.equal(familyOf('D:\\a\\wikipedia_en_all_maxi_2026-08.zim'), familyOf('/b/wikipedia_en_all_maxi_2026-12.zim'));
  assert.notEqual(familyOf('wikipedia_en_all_maxi_2026-08.zim'), familyOf('wikipedia_en_all_nopic_2026-08.zim'));
});

test('the standard model comes from one fixed version', () => {
  for (const p of STANDARD.parts) assert.match(`${p.url} ${p.sha256}`, new RegExp(`^https://huggingface\\.co/${STANDARD.repo}/resolve/[0-9a-f]{40}/${p.name.replace(/\./g, '\\.')} [0-9a-f]{64}$`));
});

test('one folder for models and archives: the chosen one first, AtlasOS\'s own is still read', () => {
  assert.deepEqual(resourceFolders({ resources: { folder: '' } }), [RESOURCES_DIR]);
  assert.deepEqual(resourceFolders({ resources: { folder: 'not/absolute' } }), [RESOURCES_DIR]);
  assert.deepEqual(resourceFolders({}), [RESOURCES_DIR]);
  const other = tempDir();
  assert.deepEqual(resourceFolders({ resources: { folder: other } }), [resolve(other), RESOURCES_DIR]);
});

test('what runs on the same drive takes its space, whatever folder it goes into', async () => {
  const w = await world();
  try {
    const jobs = w.make(5e9 + data.length + 10); // room for this one alone
    await jobs.start(w.want);
    await w.until(() => jobs.list()[0].got === 100_000);
    assert.match((await jobs.short(join(w.folder, 'elsewhere'), data.length)) ?? '', /free/);
    w.go();
    await w.over;
    assert.equal(await jobs.short(join(w.folder, 'elsewhere'), data.length), undefined);
  } finally { w.go(); await w.s.close(); }
});
