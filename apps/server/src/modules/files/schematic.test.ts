import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findKicad, lighten, Schematics, sheetFiles } from './schematic.ts';
import { tempDir } from '../../testing/temp.ts';

test('finds the sheets inside a schematic', () => {
  const text = '(sheet (property "Sheetname" "MCU") (property "Sheetfile" "mcu.kicad_sch"))\n(sheet\n\t(property "Sheet file" "sub/a \\"b\\".kicad_sch"\n))(property "Sheetfile" "mcu.kicad_sch")';
  assert.deepEqual(sheetFiles(text), ['mcu.kicad_sch', 'sub/a "b".kicad_sch']);
});

test('strokes that follow each other become one element, everything else stays', () => {
  const a = '<path d="M1.0 2.0\nL3.0 4.0\n" />\n', shape = '<path style="fill:none"\nd="M 1,1 2,2 3,1 Z" />\n', tri = '<path d="M1 1\nL2 2\nL3 1\n" />\n';
  assert.equal(lighten(`<g>${a}${a}${shape}${a}${tri}</g>`), `<g><path d="M1.0 2.0 L3.0 4.0M1.0 2.0 L3.0 4.0" />\n${shape}${a}${tri}</g>`);
  assert.equal(lighten('<g><text x="1" opacity="0" stroke-opacity="0">R1</text>\n<desc>R1</desc>\n<text x="1">seen</text></g>'), '<g><text x="1">seen</text></g>');
});

const EMPTY = '(kicad_sch (version 20230121) (generator eeschema) (uuid 7f1c3c55-0d1d-4a8e-9a39-6f0a6a1f0001) (paper "A4") (lib_symbols) (wire (pts (xy 50 50) (xy 80 50)) (stroke (width 0) (type default)) (uuid 7f1c3c55-0d1d-4a8e-9a39-6f0a6a1f0002)) (sheet_instances (path "/" (page "1"))))\n';

test('draws on a copy, once per version of the file', async (t) => {
  if (!(await findKicad(['C:', 'D:']))) return t.skip('KiCad is not installed');
  const dir = tempDir('atlas-sch-');
  try {
    const src = join(dir, 'src'), file = join(src, 'plan.kicad_sch');
    await mkdir(src);
    await writeFile(file, EMPTY);
    const s = new Schematics(join(dir, 'cache'), () => ['C:', 'D:']);
    const [a, b] = await Promise.all([s.draw(file), s.draw(file)]);
    assert.equal(a, b);
    assert.match(await readFile(a, 'utf8'), /<svg/);
    assert.deepEqual(await readdir(src), ['plan.kicad_sch']);
    await writeFile(file, 'no schematic');
    await assert.rejects(s.draw(file), /KiCad could not draw/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('says so when KiCad is missing', { skip: process.platform === 'win32' && 'looks at real program folders' }, async () => {
  const path = process.env.PATH;
  process.env.PATH = '';
  try { assert.equal(await findKicad([]), undefined); } finally { process.env.PATH = path; }
});
