// file.peek: the start of a document as text, behind the same guard and zones as file.list.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModuleContext } from '../../kernel/module.ts';
import { makePdf, makeZip } from '../documents/fixtures.ts';
import { tempDir } from '../../testing/temp.ts';

const base = tempDir('atlas-peek-');
process.env.ATLAS_DATA = join(base, 'data');
const docs = join(base, 'docs');
const tax = join(base, 'tax');
for (const d of [docs, tax, join(base, 'data')]) mkdirSync(d, { recursive: true });

// the kernel reads its data folder on import
const { Db } = await import('../../kernel/db.ts');
const { Store } = await import('../../kernel/store.ts');
const { Actions } = await import('../../kernel/actions.ts');
const db = new Db(join(base, 'atlas.db'));
const store = new Store(db);
const actions = new Actions(store);
const config = {
  value: { machine: { id: 'ws', name: 'WS' }, editor: '', places: [{ id: 'docs', name: 'Docs', path: docs, kind: 'files', zone: 'work' }, { id: 'tax', name: 'Tax', path: tax, kind: 'files', zone: 'request' }] },
  onChange() {},
};
await (await import('./index.ts')).default.setup({
  id: 'files', db, store, actions, config, log: { info() {}, warn() {}, error() {} }, http: { route() {} },
  action: (d: never) => actions.register('files', d), use: () => undefined, onStop() {}, dataDir: () => join(base, 'data', 'files'),
} as unknown as ModuleContext);
after(() => { db.raw.close(); rmSync(base, { recursive: true, force: true }); });

type Peeked = { name: string; size: number; text?: string; more?: boolean; reason?: string };
const peek = async (path: string, caller: Parameters<typeof actions.call>[2] = { kind: 'owner' }, chars?: number) =>
  (await actions.call('file.peek', { path, ...(chars ? { chars } : {}) }, caller)) as unknown as Peeked;

test('file.peek reads the start of PDF, Word, OpenDocument and text files', async () => {
  writeFileSync(join(docs, 'offer.pdf'), makePdf({ pages: [[`Offer for the new roof ${'with enough words to count as a text layer. '.repeat(3)}`]] }));
  writeFileSync(join(docs, 'letter.docx'), makeZip({ 'word/document.xml': '<w:p><w:r><w:t>Dear reader</w:t></w:r></w:p>' }));
  writeFileSync(join(docs, 'notes.odt'), makeZip({ 'content.xml': '<office:text><text:p>Meeting notes</text:p></office:text>' }));
  writeFileSync(join(docs, 'long.md'), `# Title\n\n\n\n${'Grüße '.repeat(20_000)}`);
  writeFileSync(join(docs, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 5]));
  writeFileSync(join(docs, 'empty.txt'), '');

  const pdf = await peek(join(docs, 'offer.pdf'));
  assert.equal(pdf.name, 'offer.pdf');
  assert.ok(pdf.size > 0);
  assert.match(pdf.text!, /Offer for the new roof/);
  assert.match((await peek(join(docs, 'letter.docx'))).text!, /Dear reader/);
  assert.match((await peek(join(docs, 'notes.odt'))).text!, /Meeting notes/);
  const md = await peek(join(docs, 'long.md'), undefined, 50);
  assert.equal(md.text!.length, 50);
  assert.ok(md.text!.startsWith('# Title\n\nGrüße'), 'blank lines are folded, a cut character does not change the encoding');
  assert.equal(md.more, true);
  assert.equal((await peek(join(docs, 'blob.bin'))).reason, 'binary');
  assert.equal((await peek(join(docs, 'empty.txt'))).reason, 'empty');
  await assert.rejects(peek(docs), /folder, not a file/);
  await assert.rejects(peek(join(docs, 'gone.txt')), /does not exist/);
});

test('file.peek stays inside the places and their zones', async () => {
  writeFileSync(join(base, 'outside.txt'), 'secret');
  writeFileSync(join(tax, 'bill.txt'), 'tax bill');
  writeFileSync(join(base, 'data', 'atlas.txt'), 'x');
  await assert.rejects(peek(join(base, 'outside.txt')), /outside the registered places/);
  await assert.rejects(peek(join(docs, '..', 'outside.txt')), /outside the registered places/);
  await assert.rejects(peek(join(base, 'data', 'atlas.txt')), /belongs to AtlasOS|outside/);
  await assert.rejects(peek('docs/notes.odt'), /full path/);
  assert.equal((await peek(join(tax, 'bill.txt'))).text, 'tax bill', 'the owner may look into an "on request" place');
  for (const caller of [{ kind: 'agent' as const }, { kind: 'core' as const }, { kind: 'owner' as const, via: 'core' as const }]) {
    await assert.rejects(peek(join(tax, 'bill.txt'), caller), /on request/, JSON.stringify(caller));
  }
  assert.equal((await peek(join(docs, 'empty.txt'), { kind: 'agent' })).reason, 'empty', 'an agent may peek into a work place');
});
