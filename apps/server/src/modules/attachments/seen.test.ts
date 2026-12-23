// Pictures tools showed an agent: found in live results, transcripts and Codex items, kept once per content, bound to the run.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Item } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import { Db } from '../../kernel/db.ts';
import { Store } from '../../kernel/store.ts';
import { Observer, observedId } from '../claude/observer.ts';
import { parseLine } from '../claude/transcript.ts';
import type { Step } from '../claude/transcript.ts';
import { codexImages, imageViewPath } from '../codex/map.ts';
import { imagesIn, pictureName, showImages, TOOL_IMAGES } from './seen.ts';
import { AttachmentStore, MAX_BYTES } from './store.ts';
import { tempDir } from '../../testing/temp.ts';

const base = tempDir('atlas-seen-');
const db = new Db(join(base, 'atlas.db'));
mkdirSync(join(base, 'files'));
const files = new AttachmentStore(db, join(base, 'files'));
after(() => { db.raw.close(); rmSync(base, { recursive: true, force: true }); });

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const PNG2 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC';
const claude = (data: string, mime = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type: mime, data } });

test('pictures are found in every form a tool returns them, at most four, none too large', () => {
  assert.deepEqual(imagesIn([{ type: 'text', text: 'x' }, claude(PNG)]), [{ mime: 'image/png', data: PNG }]);
  assert.deepEqual(imagesIn([{ type: 'image', data: PNG, mimeType: 'image/jpeg' }]), [{ mime: 'image/jpeg', data: PNG }], 'MCP');
  assert.deepEqual(imagesIn([{ type: 'inputImage', imageUrl: `data:image/png;base64,${PNG}` }, { type: 'input_image', image_url: 'https://x/y.png' }]), [{ mime: 'image/png', data: PNG }], 'Codex; a link is no picture of its own');
  assert.deepEqual(imagesIn([{ type: 'tool_result', content: [claude(PNG)] }]).length, 1, 'nested');
  assert.equal(imagesIn(Array.from({ length: 6 }, () => claude(PNG))).length, TOOL_IMAGES);
  assert.equal(imagesIn([claude('A'.repeat(Math.ceil(MAX_BYTES / 0.75) + 4))]).length, 0);
  assert.deepEqual([imagesIn('text'), imagesIn(undefined), imagesIn([null, 1, { type: 'image' }])], [[], [], []]);
  assert.equal(pictureName('Read', 'C:\\shots\\screen.jpeg', 'image/png', 0, 1), 'screen.png');
  assert.equal(pictureName('browser.screenshot', undefined, 'image/jpeg', 1, 2), 'browser.screenshot picture 2.jpg');
});

test('the store keeps a picture once per content and for as long as a run uses it', async () => {
  const one = await files.picture(Buffer.from(PNG, 'base64'), 'a.png', 'session:s1');
  const again = await files.picture(Buffer.from(PNG, 'base64'), 'b.png', 'session:s2');
  assert.ok(one && again);
  assert.equal(again.id, one.id);
  assert.deepEqual([one.kind, one.mime], ['image', 'image/png']);
  // the same one arriving twice at once
  const [x, y] = await Promise.all([files.picture(Buffer.from(PNG2, 'base64'), 'c.png', 'session:s1'), files.picture(Buffer.from(PNG2, 'base64'), 'c.png', 'session:s1')]);
  assert.equal(x!.id, y!.id);
  assert.equal(await files.picture(Buffer.from('<svg onload="x"/>'), 'x.png', 'session:s1'), undefined, 'only real pictures');
  assert.equal(await files.picture(Buffer.alloc(0), 'x.png', 'session:s1'), undefined);
  assert.equal(await files.sweep(Date.now() + 2 * 86_400_000), 0, 'bound pictures are not swept');
  files.release('session:s1');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(files.get(one.id), 'the other run still shows it');
  assert.equal(files.get(x!.id), undefined);
  files.release('session:s2');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(files.get(one.id), undefined);
  assert.equal(readdirSync(join(base, 'files')).filter((f) => f.startsWith(one.id)).length, 0);
});

test('live: the pictures of a tool result are added to its item once kept', async () => {
  const item: Item = { id: 'i1', session: 's9', turn: 1, ts: 1, type: 'tool', tool: { name: 'Read', status: 'ok', output: '', files: ['C:\\shots\\login.png'] } };
  const updates: Item[] = [];
  const content = [claude(PNG), { type: 'text', text: 'the picture' }];
  await showImages(item, imagesIn(content), files, 'session:s9', (i) => updates.push(structuredClone(i)));
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].tool!.images!.map((a) => [a.name, a.kind]), [['login.png', 'image']]);
  assert.equal(showImages(item, imagesIn([{ type: 'text', text: 'no picture' }]), files, 'session:s9', () => assert.fail()), undefined);
  assert.equal(showImages(item, imagesIn(content), undefined, 'session:s9', () => assert.fail()), undefined, 'without the attachments module');
  files.release('session:s9');
});

test('transcript: a tool result keeps its pictures; watching the session again stores none twice', async () => {
  const meta = {};
  const line = JSON.stringify({ type: 'user', uuid: 'r1', sessionId: 'x', timestamp: '2026-12-21T10:00:03.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [claude(PNG)] }] } });
  const [r] = parseLine(line, meta) as Extract<Step, { kind: 'result' }>[];
  assert.deepEqual([r.kind, r.output, r.images], ['result', '[image]', [{ mime: 'image/png', data: PNG }]]);

  const uuid = '0a1b2c3d-1111-4222-8333-444455556666';
  const root = join(base, 'projects');
  mkdirSync(join(root, 'p'), { recursive: true });
  const L = (type: string, n: number, content: unknown) => JSON.stringify({ type, uuid: `u${n}`, sessionId: uuid, cwd: 'C:/dev/demo', entrypoint: 'cli', timestamp: new Date().toISOString(), message: { role: type, content } });
  writeFileSync(join(root, 'p', `${uuid}.jsonl`), [
    L('user', 1, 'Look at the screenshot'),
    L('assistant', 2, [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'C:/dev/demo/shot.png' } }]),
    L('user', 3, [{ type: 'tool_result', tool_use_id: 't1', content: [claude(PNG2)] }]),
  ].join('\n') + '\n');
  const watch = async () => {
    const store = new Store(db);
    const items = new Map<string, Item>();
    const agents = { observe: (s: never) => s, observeItem: (i: Item) => items.set(i.id, structuredClone(i)) };
    const ctx = { store, use: (n: string) => (n === 'agents' ? agents : n === 'attachments' ? files : undefined), log: { info() {}, warn: (...a: unknown[]) => assert.fail(a.join(' ')), error() {} } } as unknown as ModuleContext;
    const o = new Observer(ctx, root, new Set());
    o.watch(observedId(uuid));
    const tool = () => [...items.values()].find((i) => i.type === 'tool');
    for (let n = 0; n < 100 && !tool()?.tool?.images; n++) await new Promise((r) => setTimeout(r, 10));
    return tool()!.tool!;
  };
  const first = await watch();
  assert.deepEqual([first.status, first.images?.length, first.images?.[0].name], ['ok', 1, 'shot.png']);
  const second = await watch(); // as after a restart
  assert.equal(second.images![0].id, first.images![0].id);
  assert.equal(db.all('SELECT id FROM attachments WHERE hash IS NOT NULL').length, 1);
  files.release(`session:${observedId(uuid)}`);
});

test('codex: pictures of MCP and dynamic tools; view_image names its file', () => {
  assert.equal(codexImages({ type: 'mcpToolCall', id: 'm', result: { content: [{ type: 'image', data: PNG, mimeType: 'image/png' }, { type: 'text', text: 'ok' }] } }).length, 1);
  assert.equal(codexImages({ type: 'dynamicToolCall', id: 'd', contentItems: [{ type: 'inputImage', imageUrl: `data:image/png;base64,${PNG}` }] }).length, 1);
  assert.deepEqual(codexImages({ type: 'commandExecution', id: 'c' }), []);
  assert.equal(imageViewPath({ type: 'imageView', id: 'v', path: 'shots/a.png' }, join(base, 'w')), join(base, 'w', 'shots', 'a.png'));
  assert.equal(imageViewPath({ type: 'imageView', id: 'v' }, base), undefined);
});
