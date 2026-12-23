import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lenientJson, normalizeKind, parseAnswer } from './parse.ts';
import type { AnswerContext } from './parse.ts';

const ctx: AnswerContext = {
  self: 'project:vinet-hub',
  name: 'vinet-hub',
  wantAreas: true,
  resolve: (n) => ({ 'vinet-arm': 'project:vinet-arm', 'kt-billing': 'project:kt-billing', 'vinet-hub': 'project:vinet-hub' } as Record<string, string>)[n.toLowerCase()],
  pathExists: (p) => ['src', 'src/can', 'src/dt', 'tools', 'docs', 'README.md'].includes(p),
};

test('plain JSON', () => {
  const a = parseAnswer(JSON.stringify({
    summary: 'A small hub with two fast channels and its device tree overlay',
    areas: [{ name: 'CAN driver', paths: ['src/can'] }, { name: 'Device tree', paths: ['src/dt'], summary: 'overlay' }],
    relations: [{ to: 'vinet-arm', kind: 'protocol', why: 'both speak the vinet CAN protocol' }],
  }), ctx);
  assert.equal(a.summary, 'A small hub with two fast channels and its device tree overlay');
  assert.equal(a.areas?.length, 2);
  assert.deepEqual(a.relations, [{ to: 'project:vinet-arm', kind: 'protocol', why: 'both speak the vinet CAN protocol' }]);
  assert.deepEqual(a.dropped, []);
});

test('almost-JSON: prose, fences, single quotes, trailing commas, Python literals, comments', () => {
  const raw = `Sure! Here is the analysis:
\`\`\`json
{
  'summary': 'Test bench that flashes and drives the ARM over CAN',  // short
  areas: None,
  "relations": [
    {"to": "vinet-arm", "kind": "tests", "why": "flashes the arm program",},
  ],
}
\`\`\`
Hope this helps.`;
  const a = parseAnswer(raw, { ...ctx, wantAreas: false });
  assert.equal(a.summary, 'Test bench that flashes and drives the ARM over CAN');
  assert.equal(a.areas, null);
  assert.deepEqual(a.relations.map((r) => [r.to, r.kind]), [['project:vinet-arm', 'tests']]);
});

test('a thinking block before the answer is skipped', () => {
  const a = parseAnswer('<think>The user wants {json}. Let me think.</think>\n{"summary": "Logs KTM ride data from the bike\'s CAN bus", "relations": []}', ctx);
  assert.equal(a.summary, "Logs KTM ride data from the bike's CAN bus");
});

test('an answer cut off at the token limit keeps what is whole', () => {
  const raw = '{"summary": "Raspberry Pi CAN HUB", "areas": null, "relations": [{"to": "vinet-arm", "kind": "hardware", "why": "same MCP2518 controller"}, {"to": "kt-billing", "kind": "prot';
  const a = parseAnswer(raw, ctx);
  assert.equal(a.summary, 'Raspberry Pi CAN HUB');
  assert.deepEqual(a.relations.map((r) => r.to), ['project:vinet-arm']);
  const v = lenientJson('{"summary": "half a sente');
  assert.deepEqual(v, {});
  assert.deepEqual(lenientJson('{"a": [1, 2, {"b": tr'), { a: [1, 2, {}] });
});

test('nothing usable', () => {
  assert.equal(lenientJson('I cannot help with that.'), null);
  const a = parseAnswer('no json here', ctx);
  assert.equal(a.summary, null);
  assert.deepEqual(a.dropped, ['the answer held no JSON object']);
});

test('what does not fit the project is dropped with a reason', () => {
  const a = parseAnswer(JSON.stringify({
    summary: 'vinet-hub is a Raspberry Pi HUB for CAN',
    areas: [{ name: 'Code', paths: ['src/can', 'lib/missing'] }, { name: 'Ghost', paths: ['nowhere'] }, { name: 'Docs', path: 'docs/' }],
    relations: [
      { to: 'unknown-project', kind: 'uses', why: 'x' },
      { to: 'vinet-arm', kind: 'uses' },
      { to: 'vinet-hub', kind: 'related', why: 'itself' },
      { to: 'VINET-ARM', kind: 'firmware_for', why: 'the hub runs the arm program' },
    ],
  }), ctx);
  assert.equal(a.summary, 'A Raspberry Pi HUB for CAN', 'the project name at the start is removed');
  assert.deepEqual(a.areas, [{ name: 'Code', paths: ['src/can'] }, { name: 'Docs', paths: ['docs'] }]);
  assert.deepEqual(a.relations, [{ to: 'project:vinet-arm', kind: 'tests', why: 'the hub runs the arm program', reverse: true }]);
  assert.ok(a.dropped.includes('area path lib/missing does not exist'));
  assert.ok(a.dropped.includes('relation to unknown-project without a reason') || a.dropped.some((d) => d.includes('unknown project "unknown-project"')));
  assert.ok(a.dropped.includes('relation to vinet-arm without a reason'));
});

test('areas that were not asked for are ignored; one area is no split', () => {
  assert.equal(parseAnswer('{"summary":"x y z w v","areas":[{"name":"A","paths":["src"]},{"name":"B","paths":["tools"]}]}', { ...ctx, wantAreas: false }).areas, null);
  assert.equal(parseAnswer('{"summary":"x y z w v","areas":[{"name":"A","paths":["src"]}]}', ctx).areas, null);
});

test('relation kinds: synonyms and direction', () => {
  assert.deepEqual(normalizeKind('same hardware'), { kind: 'hardware' });
  assert.deepEqual(normalizeKind('tested_by'), { kind: 'tests', reverse: true });
  assert.deepEqual(normalizeKind('Uses'), { kind: 'uses' });
  assert.deepEqual(normalizeKind('protocol|hardware'), { kind: 'protocol' });
  assert.deepEqual(normalizeKind('friendship'), { kind: 'related' });
});
