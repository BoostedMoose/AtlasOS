import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { extractPdf, glyphToChar } from './pdf.ts';
import { extractOffice } from './office.ts';
import { decodeText } from './extract.ts';
import { fold, parseQuery, snippet, words, nameWords } from './text.ts';
import { ContentIndex } from './store.ts';
import { plan } from './engine.ts';
import { makeEncryptedPdf, makePdf, makeZip } from './fixtures.ts';
import { tempDir } from '../../testing/temp.ts';

const long = (s: string) => `${s} ${'Dies ist ein Beispieltext mit genügend Buchstaben für die Prüfung. '.repeat(2)}`;

test('pdf: uncompressed, simple font, umlauts', async () => {
  const r = await extractPdf(makePdf({ pages: [[long('Rechnung März'), 'Straße 12']] }));
  assert.equal(r.reason, undefined);
  assert.match(r.text, /Rechnung März/);
  assert.match(r.text, /Straße 12/);
  assert.match(r.text, /\n/);
});

test('pdf: compressed with several pages', async () => {
  const r = await extractPdf(makePdf({ compress: true, pages: [[long('Seite eins')], [long('Seite zwei')]] }));
  assert.equal(r.pages, 2);
  assert.match(r.text, /Seite eins/);
  assert.match(r.text, /Seite zwei/);
});

test('pdf: page tree and font inside a compressed object stream', async () => {
  const r = await extractPdf(makePdf({ compress: true, objStm: true, pages: [[long('Objektstrom')]] }));
  assert.match(r.text, /Objektstrom/);
});

test('pdf: Type0 font decoded through ToUnicode', async () => {
  const r = await extractPdf(makePdf({ compress: true, type0: true, pages: [[long('Glyph Test Größe')]] }));
  assert.match(r.text, /Glyph Test Größe/);
});

test('pdf: encrypted, damaged and empty files say why', async () => {
  const enc = Buffer.from('%PDF-1.4\n1 0 obj\n<< >>\nendobj\ntrailer\n<< /Encrypt 5 0 R /Root 1 0 R >>\n');
  assert.equal((await extractPdf(enc)).reason, 'encrypted');
  assert.equal((await extractPdf(Buffer.from('not a pdf'))).reason, 'damaged');
  assert.equal((await extractPdf(makePdf({ pages: [['']] }))).reason, 'no text');
});

test('pdf: a Type0 font without ToUnicode is reported as not decodable', async () => {
  const pdf = makePdf({ type0: true, pages: [[long('abc')]] }).toString('latin1').replace('/ToUnicode 7000 0 R', '');
  assert.equal((await extractPdf(Buffer.from(pdf, 'latin1'))).reason, 'unreadable fonts');
});

test('pdf: glyph names', () => {
  assert.equal(glyphToChar('adieresis'), 'ä');
  assert.equal(glyphToChar('Udieresis'), 'Ü');
  assert.equal(glyphToChar('germandbls'), 'ß');
  assert.equal(glyphToChar('uni20AC'), '€');
});

test('docx and odt', async () => {
  const dir = tempDir('docs-');
  try {
    const docx = join(dir, 'a.docx');
    writeFileSync(docx, makeZip({ 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Mietvertrag Stra&#223;e</w:t></w:r></w:p><w:p><w:r><w:t>Zweiter &amp; letzter</w:t></w:r></w:p></w:body></w:document>', '[Content_Types].xml': '<x/>' }));
    assert.equal(await extractOffice(docx, 'docx'), 'Mietvertrag Straße\nZweiter & letzter');
    const odt = join(dir, 'a.odt');
    writeFileSync(odt, makeZip({ 'content.xml': '<office:text><text:p>Hallo</text:p><text:p>Welt</text:p></office:text>' }));
    assert.equal(await extractOffice(odt, 'odt'), 'Hallo\nWelt');
    writeFileSync(join(dir, 'bad.docx'), 'nope');
    await assert.rejects(extractOffice(join(dir, 'bad.docx'), 'docx'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('text decoding: utf-8, windows-1252, binary', () => {
  assert.equal(decodeText(Buffer.from('Größe', 'utf8')), 'Größe');
  assert.equal(decodeText(Buffer.from([0x47, 0x72, 0xf6, 0xdf, 0x65])), 'Größe');
  assert.equal(decodeText(Buffer.from([0x41, 0x00, 0x42])), undefined);
});

test('folding: umlauts, ß, accents, case', () => {
  assert.equal(fold('Straße'), 'strasse');
  assert.equal(fold('MÜNCHEN'), 'muenchen');
  assert.equal(fold('Café'), 'cafe');
  assert.deepEqual(words('Müller-Meier, 2024!'), ['mueller', 'meier', '2024']);
  assert.equal(nameWords('RechnungMärz_2024.pdf'), 'rechnung maerz 2024 pdf');
});

test('query: quoted prefix terms, stop words, no syntax injection', () => {
  const q = parseQuery('die Straße "AND" OR (x) NEAR')!;
  assert.deepEqual(q.terms, ['strasse', 'x', 'near']);
  assert.ok(!q.all.includes('('));
  assert.equal(parseQuery('!!! ??'), undefined);
  assert.equal(parseQuery('der die')?.terms.length, 2);
});

test('snippet: window around the hit, original spelling kept', () => {
  const text = `${'Anfang '.repeat(60)}Die Straße in München ist lang. ${'Ende '.repeat(60)}`;
  const s = snippet(text, ['strasse', 'muenchen']);
  assert.match(s, /«Straße»/);
  assert.match(s, /«München»/);
  assert.ok(s.length < 260);
});

test('index: search, German folding, replace, remove, skipped keeps the name', () => {
  const dir = tempDir('idx-');
  const idx = new ContentIndex(join(dir, 'c.db'));
  try {
    idx.putText('p', '/a/rechnung.txt', 'rechnung.txt', 10, 1, 'Die Rechnung für die Straße in München');
    idx.putText('p', '/a/other.md', 'other.md', 10, 1, 'nothing relevant here at all');
    idx.putSkipped('p', '/a/scan-vertrag.pdf', 'scan-vertrag.pdf', 99, 1, 'no text layer');
    assert.deepEqual(idx.search('"strasse"*', ['p'], 5).map((h) => h.path), ['/a/rechnung.txt']);
    assert.deepEqual(idx.search('"muenchen"', ['p'], 5).map((h) => h.path), ['/a/rechnung.txt']);
    assert.deepEqual(idx.search('"rechn"*', ['p'], 5).map((h) => h.path), ['/a/rechnung.txt']);
    assert.deepEqual(idx.search('"vertrag"', ['p'], 5).map((h) => h.path), ['/a/scan-vertrag.pdf']);
    assert.equal(idx.search('"strasse"', ['q'], 5).length, 0);
    idx.putText('p', '/a/rechnung.txt', 'rechnung.txt', 11, 2, 'jetzt ganz anderer Inhalt');
    assert.equal(idx.search('"strasse"', ['p'], 5).length, 0);
    assert.equal(idx.search('"anderer"', ['p'], 5).length, 1);
    assert.deepEqual(idx.counts('p'), { indexed: 2, skipped: 1, reasons: { 'no text layer': 1 } });
    idx.putText('p', '/a/doc.pdf', 'doc.pdf', 5, 1, 'Gespeicherter Text', true);
    const id = idx.one('/a/doc.pdf')!.id;
    assert.equal(idx.storedText(id), 'Gespeicherter Text');
    assert.equal(idx.storedText(idx.one('/a/rechnung.txt')!.id), undefined);
    idx.dropPlace('p');
    assert.equal(idx.storedText(id), undefined);
    assert.equal(idx.search('"anderer"', ['p'], 5).length, 0);
    assert.equal(idx.counts('p').indexed, 0);
  } finally { idx.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('index: ranking prefers more occurrences and name hits', () => {
  const dir = tempDir('idx-');
  const idx = new ContentIndex(join(dir, 'c.db'));
  try {
    idx.putText('p', '/a/one.txt', 'one.txt', 1, 1, 'steuer ' + 'blah '.repeat(50));
    idx.putText('p', '/a/two.txt', 'two.txt', 1, 1, 'steuer steuer steuer steuer ' + 'blah '.repeat(50));
    idx.putText('p', '/a/steuer-2024.txt', 'steuer-2024.txt', 1, 1, 'unrelated ' + 'blah '.repeat(50));
    const order = idx.search('"steuer"', ['p'], 5).map((h) => h.path);
    assert.equal(order[0], '/a/steuer-2024.txt');
    assert.ok(order.indexOf('/a/two.txt') < order.indexOf('/a/one.txt'));
  } finally { idx.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('incremental plan: new and changed are read, vanished are removed, same size and time are left', () => {
  const known = new Map([
    ['/a', { id: 1, size: 10, modified: 100, state: 'ok' }],
    ['/b', { id: 2, size: 10, modified: 100, state: 'ok' }],
    ['/c', { id: 3, size: 10, modified: 100, state: 'skip' }],
  ]);
  const p = plan(known, [
    { path: '/a', size: 10, modified: 100 },
    { path: '/b', size: 11, modified: 100 },
    { path: '/d', size: 1, modified: 1 },
  ]);
  assert.deepEqual(p.todo, ['/b', '/d']);
  assert.deepEqual(p.gone, [3]);
});

test('pdf: RC4-encrypted with the empty password is read, a real password is reported', async () => {
  const r = await extractPdf(makeEncryptedPdf(long('Gehaltsabrechnung Dezember')));
  assert.match(r.text, /Gehaltsabrechnung Dezember/);
  assert.equal((await extractPdf(makeEncryptedPdf(long('Geheim'), true))).reason, 'encrypted');
});

test('busy: waits during an agent run and shortly after Atlas events, not otherwise', async () => {
  const { Busy } = await import('./engine.ts');
  const listeners: { prefix: string; fn: (e: { type: string; data?: unknown }) => void }[] = [];
  const ctx = {
    store: { on: (prefix: string, fn: never) => listeners.push({ prefix, fn }) },
    call: async () => [],
  } as never;
  const busy = new Busy(ctx);
  const emit = (type: string, data?: unknown) => { for (const l of listeners) if (type.startsWith(l.prefix)) l.fn({ type, data }); };
  assert.equal(busy.why(), undefined);
  emit('agent.started', { session: 's1' });
  assert.equal(busy.why(), 'an agent is working');
  emit('agent.finished', { session: 's1' });
  assert.equal(busy.why(), undefined);
  emit('core.action');
  assert.equal(busy.why(), 'Atlas is answering');
});
