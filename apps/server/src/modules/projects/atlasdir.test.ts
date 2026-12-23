import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkSheet, cleanAtlasFile, LimitError, markdownSheet, parseFrontMatter, readAtlasFile, readBriefing, readSheets,
  sheetJson, updateAtlasFile, writeBriefing,
} from './atlasdir.ts';
import { tempDir } from '../../testing/temp.ts';

const scratch = () => tempDir('atlas-projects-');
const T = ['notes', 'table', 'decision'];

test('briefing: written with a header, read back with author and time', async () => {
  const dir = scratch();
  try {
    const at = Date.parse('2026-12-21T10:00:00.000Z');
    await writeBriefing(dir, 'state', '# State\n\nBoard routed.\n\n', 'claude (s-1)', 100, at);
    const text = readFileSync(join(dir, '.atlas', 'briefing', 'state.md'), 'utf8');
    assert.equal(text, '---\nauthor: claude (s-1)\nupdated: 2026-12-21T10:00:00.000Z\n---\n\n# State\n\nBoard routed.\n');
    const all = await readBriefing(dir);
    assert.deepEqual(all, { state: { text: '# State\n\nBoard routed.', author: 'claude (s-1)', updatedAt: at } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('briefing: a file an agent wrote without header still reads, time from the file', async () => {
  const dir = scratch();
  try {
    mkdirSync(join(dir, '.atlas', 'briefing'), { recursive: true });
    writeFileSync(join(dir, '.atlas', 'briefing', 'todos.md'), '- [ ] order parts\n');
    const { todos } = await readBriefing(dir, 'todos');
    assert.equal(todos.text, '- [ ] order parts');
    assert.equal(todos.author, null);
    assert.ok(todos.updatedAt > 0);
    assert.deepEqual(await readBriefing(dir, 'ideas'), {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('briefing: the size limit is enforced with a plain message; bad names are refused; empty text removes', async () => {
  const dir = scratch();
  try {
    await assert.rejects(writeBriefing(dir, 'state', 'x'.repeat(101), 'me', 100), (e: Error) => e instanceof LimitError && /101 characters long; the limit is 100/.test(e.message));
    await assert.rejects(writeBriefing(dir, '../evil', 'x', 'me', 100), LimitError);
    await writeBriefing(dir, 'ideas', 'one', 'me', 100);
    await writeBriefing(dir, 'ideas', '   ', 'me', 100);
    assert.deepEqual(readdirSync(join(dir, '.atlas', 'briefing')), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('front matter: parsed when present, body untouched when absent', () => {
  assert.deepEqual(parseFrontMatter('---\nAuthor: "codex"\nupdated: 2026-01-01\n---\nbody\n'), { meta: { author: 'codex', updated: '2026-01-01' }, body: 'body\n' });
  assert.deepEqual(parseFrontMatter('no header\n---\n'), { meta: {}, body: 'no header\n---\n' });
});

test('sheet envelope: template, title and content are checked, content is kept as given', () => {
  const ok = checkSheet({ template: 'decision', title: ' Pick a CAN chip ', content: { options: [{ id: 'a' }], anything: [1, 2] } }, { id: 'can', thing: 'project:x', templates: T, mtime: 5 });
  assert.deepEqual(ok.sheet, { id: 'can', template: 'decision', title: 'Pick a CAN chip', thing: 'project:x', updatedAt: 5, content: { options: [{ id: 'a' }], anything: [1, 2] } });
  assert.match(checkSheet({ template: 'poster', title: 't', content: 1 }, { id: 'a', thing: 'p', templates: T, mtime: 0 }).problem!, /template/);
  assert.match(checkSheet({ template: 'notes', content: 1 }, { id: 'a', thing: 'p', templates: T, mtime: 0 }).problem!, /title/);
  assert.match(checkSheet({ template: 'notes', title: 't' }, { id: 'a', thing: 'p', templates: T, mtime: 0 }).problem!, /content/);
  assert.match(checkSheet([], { id: 'a', thing: 'p', templates: T, mtime: 0 }).problem!, /object/);
  assert.match(checkSheet({ template: 'notes', title: 't', content: '' }, { id: '../x', thing: 'p', templates: T, mtime: 0 }).problem!, /sheet id/);
  const decided = checkSheet({ template: 'decision', title: 't', content: {}, decision: { option: 'b', at: 9 } }, { id: 'd', thing: 'p', templates: T, mtime: 0 });
  assert.deepEqual(decided.sheet!.decision, { option: 'b', at: 9 });
});

test('sheets folder: JSON and Markdown sheets are read, invalid ones come back with a problem', async () => {
  const dir = scratch();
  try {
    const sheets = join(dir, '.atlas', 'sheets');
    mkdirSync(sheets, { recursive: true });
    writeFileSync(join(sheets, 'parts.json'), sheetJson({ id: 'ignored', template: 'table', title: 'Parts', thing: 'area:x/kicad', updatedAt: 7, content: { rows: [] } }));
    writeFileSync(join(sheets, 'notes.md'), '---\nauthor: codex\n---\n# Why LS-CAN\n\nBecause.\n');
    writeFileSync(join(sheets, 'broken.json'), '{ nope');
    writeFileSync(join(sheets, 'readme.txt'), 'not a sheet');
    const out = await readSheets(dir, { thing: 'project:x', templates: [...T, 'table'] });
    assert.equal(out.length, 3);
    const byName = Object.fromEntries(out.map((f) => [f.file.slice(sheets.length + 1), f]));
    assert.equal(byName['broken.json'].problem?.startsWith('not valid JSON'), true);
    assert.deepEqual(byName['parts.json'].sheet, { id: 'parts', template: 'table', title: 'Parts', thing: 'area:x/kicad', updatedAt: 7, content: { rows: [] } });
    const md = byName['notes.md'].sheet!;
    assert.equal(md.template, 'notes');
    assert.equal(md.title, 'Why LS-CAN');
    assert.equal(md.author, 'codex');
    assert.equal(md.thing, 'project:x');
    assert.equal(md.content, '# Why LS-CAN\n\nBecause.\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('markdown sheet title falls back to the id', () => {
  assert.equal(markdownSheet('plain text', { id: 'scratch', thing: 'p', mtime: 1 }).title, 'scratch');
});

test('atlas.json: areas and links are cleaned, unknown keys survive an update', async () => {
  const dir = scratch();
  try {
    mkdirSync(join(dir, '.atlas'));
    writeFileSync(join(dir, '.atlas', 'atlas.json'), JSON.stringify({
      areas: [{ name: 'Firmware', paths: ['fw', 'boot'] }, { path: 'kicad' }, { nothing: true }],
      links: [{ to: 'vinet-hub', kind: 'depends' }, { kind: 'x' }],
      metrics: [{ name: 'tests', command: 'npm test' }],
    }));
    const read = await readAtlasFile(dir);
    assert.equal(read.exists, true);
    assert.deepEqual(read.data.areas, [{ name: 'Firmware', paths: ['fw', 'boot'] }, { name: 'kicad', paths: ['kicad'] }]);
    assert.deepEqual(read.data.links, [{ to: 'vinet-hub', kind: 'depends' }]);
    assert.equal(read.problems.length, 2);
    await updateAtlasFile(dir, (d) => { d.dismissed = [{ to: 'kt-billing', kind: 'references' }]; });
    const raw = JSON.parse(readFileSync(join(dir, '.atlas', 'atlas.json'), 'utf8'));
    assert.deepEqual(raw.metrics, [{ name: 'tests', command: 'npm test' }]);
    assert.deepEqual(raw.dismissed, [{ to: 'kt-billing', kind: 'references' }]);
    assert.deepEqual(readdirSync(join(dir, '.atlas')), ['atlas.json'], 'no temporary file is left behind');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('atlas.json: an unreadable file is reported and never overwritten', async () => {
  const dir = scratch();
  try {
    mkdirSync(join(dir, '.atlas'));
    writeFileSync(join(dir, '.atlas', 'atlas.json'), '{ "areas": [ ');
    const read = await readAtlasFile(dir);
    assert.match(read.problems[0], /not valid JSON/);
    await assert.rejects(updateAtlasFile(dir, (d) => { d.links = []; }), /fix or remove it first/);
    assert.equal(readFileSync(join(dir, '.atlas', 'atlas.json'), 'utf8'), '{ "areas": [ ');
    assert.deepEqual((await readAtlasFile(join(dir, 'missing'))).exists, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('atlas.json: aliases and agent defaults are read; what is not understood is reported and left out', () => {
  const ok = cleanAtlasFile({ aliases: ['AtlasOS', ' Atlas ', 'AtlasOS'], agent: { provider: 'codex', model: 'gpt-5', effort: 'high', instructions: ' Answer in German. ' } });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.data.aliases, ['AtlasOS', 'Atlas']);
  assert.deepEqual(ok.data.agent, { provider: 'codex', model: 'gpt-5', effort: 'high', instructions: 'Answer in German.' });
  assert.equal(cleanAtlasFile({ agent: { provider: 'auto' } }).data.agent, undefined, 'auto is the same as no default');
  const bad = cleanAtlasFile({ aliases: 'AtlasOS', agent: { provider: 'gpt', effort: 'hard', model: 3, instructions: 'Keep it short.' } });
  assert.equal(bad.data.aliases, undefined);
  assert.deepEqual(bad.data.agent, { instructions: 'Keep it short.' });
  assert.equal(bad.problems.length, 4);
  assert.match(bad.problems.join('\n'), /"agent.provider" must be one of: claude, codex, local/);
  assert.deepEqual(cleanAtlasFile({ agent: 'claude' }).problems, ['"agent" must be an object: { provider?, model?, effort?, instructions? }']);
});

test('cleanAtlasFile refuses a non-object', () => {
  assert.deepEqual(cleanAtlasFile([1]).problems, ['atlas.json must contain one JSON object']);
});
