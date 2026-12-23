import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areasNeeded, blurbOf, buildPrompt, cleanReadme, fingerprint, LIMITS } from './prompt.ts';
import type { ProjectInput } from './prompt.ts';

const input = (over: Partial<ProjectInput> = {}): ProjectInput => ({
  id: 'project:vinet-hub', name: 'vinet-hub', languages: ['C', 'Python'], remote: 'github.com/owner/vinet-hub',
  dirs: [{ name: 'src', files: 30 }, { name: 'tools', files: 12 }, { name: 'docs', files: 5 }],
  files: ['README.md', 'Makefile'], inside: {}, readme: '# vinet-hub\n\nA small hub with two fast channels.\n', briefing: '', known: [], declaredAreas: false,
  ...over,
});

test('areas are asked for only where the folders say little', () => {
  assert.equal(areasNeeded(input()), null);
  assert.match(areasNeeded(input({ dirs: [{ name: 'src', files: 90 }, { name: 'docs', files: 5 }] }))!, /95% of the files are in src\//);
  assert.match(areasNeeded(input({ dirs: [{ name: 'src', files: 60 }] }))!, /all files are in one folder/);
  assert.match(areasNeeded(input({ dirs: [{ name: 'misc', files: 30 }, { name: 'stuff', files: 25 }, { name: 'docs', files: 20 }] }))!, /say little/);
  assert.match(areasNeeded(input({ dirs: Array.from({ length: 14 }, (_, i) => ({ name: `part${i}`, files: 5 })) }))!, /14 top-level folders/);
  assert.equal(areasNeeded(input({ dirs: [{ name: 'src', files: 9 }] })), null, 'too small to split');
  assert.equal(areasNeeded(input({ dirs: [{ name: 'src', files: 90 }], declaredAreas: true })), null, 'the owner already declared areas');
});

test('the prompt holds the README start, the listing, the other projects and the rules', () => {
  const p = buildPrompt(input({ inside: { src: ['can/', 'dt/', 'main.c'] }, briefing: 'The slow channel works; the fast one is open.', known: ['depends on vinet-common'] }),
    [{ name: 'vinet-hub', blurb: 'self' }, { name: 'vinet-arm', blurb: 'arm program for the vinet bus' }, { name: 'kt-billing', blurb: '' }], 'all files are in one folder (src/)');
  assert.match(p, /^Project: vinet-hub/);
  assert.match(p, /Top level: src\/ \(30 files\), tools\/ \(12 files\), docs\/ \(5 files\), README.md, Makefile/);
  assert.match(p, /Inside src\/: can\/, dt\/, main.c/);
  assert.match(p, /A small hub with two fast channels/);
  assert.match(p, /the fast one is open/);
  assert.match(p, /Relations already known: depends on vinet-common/);
  assert.match(p, /- vinet-arm: arm program for the vinet bus\n- kt-billing\n/);
  assert.doesNotMatch(p, /- vinet-hub/, 'the project itself is not in the list of others');
  assert.match(p, /"areas": 3 to 7 parts of the project, because all files are in one folder/);
  assert.match(p, /tests\|uses\|depends\|hardware\|protocol\|related/);
  const noAreas = buildPrompt(input(), [], null);
  assert.match(noAreas, /"areas": null/);
  assert.match(noAreas, /Other projects on this machine: none/);
});

test('the prompt stays compact however long the README and the machine', () => {
  const p = buildPrompt(input({ readme: 'word '.repeat(20_000), briefing: 'state '.repeat(5000), files: Array.from({ length: 200 }, (_, i) => `f${i}.c`) }),
    Array.from({ length: 300 }, (_, i) => ({ name: `project-${i}`, blurb: 'a project that does many things '.repeat(10) })), 'reason');
  assert.ok(p.length < 12_000, `prompt has ${p.length} characters`);
  assert.equal((p.match(/^- project-/gm) ?? []).length, LIMITS.catalogue);
});

test('fingerprint: changes with what the model sees of the project, not with the other projects', () => {
  const a = fingerprint(input(), null);
  assert.equal(fingerprint(input({ known: ['uses x'] }), null), a);
  assert.notEqual(fingerprint(input({ readme: '# vinet-hub\n\nNow with LIN.' }), null), a);
  assert.notEqual(fingerprint(input({ dirs: [{ name: 'src', files: 30 }, { name: 'hw', files: 3 }] }), null), a);
  assert.equal(fingerprint(input({ dirs: [{ name: 'src', files: 31 }, { name: 'tools', files: 12 }, { name: 'docs', files: 5 }] }), null), a, 'file counts alone do not matter');
});

test('README cleaning and the one-line blurb', () => {
  const readme = '<p align="center"><img src="logo.png"></p>\n\n# KT Tracker\n\n[![build](https://x/badge.svg)](https://x)\n\nLogs **KTM** ride data from the CAN bus to an SD card. Uses an ESP32.\n\n## Install\n';
  assert.doesNotMatch(cleanReadme(readme), /badge|<img/);
  assert.equal(blurbOf(readme), 'Logs KTM ride data from the CAN bus to an SD card.');
  assert.equal(blurbOf('# Only a heading'), 'Only a heading');
  assert.ok(blurbOf('This sentence goes on and on '.repeat(10)).length <= LIMITS.blurb);
});
