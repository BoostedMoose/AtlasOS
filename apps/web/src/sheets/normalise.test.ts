import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalise, normaliseBlock, normaliseChart, normaliseDecision, normaliseFlowchart, normaliseNotes, normaliseStructure, normaliseTable, normaliseTimeline, templateOf, TEMPLATES } from './normalise.ts';
import { buildTree } from './tree.ts';
import { niceTicks, stack, valueRange } from './chart.ts';
import { resolveRef } from './refs.ts';
import { wrap, textWidth } from './measure.ts';
import type { Thing } from '@atlas/protocol';

const harness = new URL('../../../../harness/sheets/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, harness), 'utf8');

// ── a small JSON-schema checker (the subset the sheet schemas use) ──
type S = Record<string, unknown>;
function check(schema: S, v: unknown, path = '$'): string[] {
  const errs: string[] = [];
  if (schema.anyOf) {
    const ok = (schema.anyOf as S[]).some((s) => check(s, v, path).length === 0);
    return ok ? [] : [`${path}: matches none of anyOf`];
  }
  if ('const' in schema && v !== schema.const) errs.push(`${path}: must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !(schema.enum as unknown[]).includes(v)) errs.push(`${path}: not one of ${(schema.enum as unknown[]).join(', ')}`);
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
    if (!types.includes(actual) && !(types.includes('integer') && Number.isInteger(v))) return [`${path}: is ${actual}, wants ${types.join('|')}`];
  }
  if (typeof v === 'string' && typeof schema.minLength === 'number' && v.length < schema.minLength) errs.push(`${path}: too short`);
  if (Array.isArray(v)) {
    if (typeof schema.minItems === 'number' && v.length < schema.minItems) errs.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.items) v.forEach((x, i) => errs.push(...check(schema.items as S, x, `${path}[${i}]`)));
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as S, props = (schema.properties ?? {}) as Record<string, S>;
    for (const r of (schema.required ?? []) as string[]) if (!(r in o)) errs.push(`${path}: missing "${r}"`);
    for (const [k, x] of Object.entries(o)) {
      if (props[k]) errs.push(...check(props[k], x, `${path}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${path}: unknown field "${k}"`);
    }
  }
  return errs;
}

test('every template has a schema, and the README has an example for each', () => {
  const readme = read('README.md');
  for (const t of TEMPLATES) {
    const schema = JSON.parse(read(`${t}.schema.json`));
    assert.equal(schema.properties.template.const, t);
    assert.match(readme, new RegExp(`## ${t}\\n`));
  }
});

test('README examples pass their schema and need no repairs', () => {
  const readme = read('README.md');
  const blocks = [...readme.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(blocks.length >= 9, `found ${blocks.length} examples`);
  for (const b of blocks) {
    const sheet = JSON.parse(b);
    const t = templateOf(sheet.template);
    assert.ok(t, `example has a known template: ${sheet.template}`);
    const schema = JSON.parse(read(`${t}.schema.json`));
    assert.deepEqual(check(schema, sheet), [], `${t} example fits its schema`);
    const r = normalise(t!, sheet.content);
    assert.ok(r.ok, `${t} example normalises`);
    assert.deepEqual(r.warnings, [], `${t} example needs no repairs`);
  }
});

test('template names are read leniently', () => {
  assert.equal(templateOf('flowchart@1'), 'flowchart');
  assert.equal(templateOf('Flow'), 'flowchart');
  assert.equal(templateOf('block diagram'), 'block');
  assert.equal(templateOf('tree'), 'structure');
  assert.equal(templateOf('gantt'), null);
  assert.equal(templateOf(42), null);
});

test('notes: string, object or list of strings', () => {
  assert.ok(normaliseNotes('# Hi').ok);
  const o = normaliseNotes({ markdown: 'text' });
  assert.ok(o.ok && o.value.markdown === 'text');
  const l = normaliseNotes(['a', 'b']);
  assert.ok(l.ok && l.value.markdown === 'a\n\nb');
  assert.equal(normaliseNotes('   ').ok, false);
  assert.equal(normaliseNotes(12).ok, false);
});

test('table: rows as objects, short rows, numbers kept', () => {
  const r = normaliseTable({ rows: [{ ID: 'R1', Status: 'met', Score: 3 }, { ID: 'R2', Status: 'open' }] });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.value.columns, ['ID', 'Status', 'Score']);
  assert.deepEqual(r.value.rows[1], ['R2', 'open', null]);
  assert.equal(r.value.statusCol, 1);
  const s = normaliseTable({ columns: ['a', 'b', 'c'], rows: [['x'], ['y', 'z', 'w', 'extra']] });
  assert.ok(s.ok && s.value.rows.every((row) => row.length === 4) && s.value.columns.length === 4);
  assert.equal(normaliseTable({ columns: ['a'] }).ok, false, 'header without rows');
  assert.equal(normaliseTable('nonsense').ok, false);
});

test('table: ref column by name', () => {
  const r = normaliseTable({ columns: ['ID', 'Area'], ref: 'area', rows: [['R1', 'src/bus']] });
  assert.ok(r.ok && r.value.refCol === 1);
});

test('timeline: synonyms, a single item, strings', () => {
  const r = normaliseTimeline({ milestones: { name: 'Ship', date: 'Jan', state: 'In Progress' } });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.value.items[0], { title: 'Ship', when: 'Jan', status: 'now', note: undefined, ref: undefined });
  const s = normaliseTimeline(['one', 'two']);
  assert.ok(s.ok && s.value.items.length === 2 && s.value.items[0].status === 'next');
  assert.equal(normaliseTimeline({ items: [] }).ok, false);
});

test('flowchart: edges as arrays, strings and next; unknown ends become nodes; labels as ends', () => {
  const r = normaliseFlowchart({
    nodes: [{ id: 'a', label: 'Start', type: 'begin' }, { id: 'b', text: 'Check?', shape: 'diamond-ish' }, { label: 'Done', next: 'a' }, 'Loose step'],
    edges: [['a', 'b', 'go'], 'b -> done: yes', { source: 'b', target: 'ghost' }, { from: 'Start', to: 'Loose step' }],
  });
  assert.ok(r.ok);
  if (!r.ok) return;
  const ids = r.value.nodes.map((n) => n.id);
  assert.deepEqual(ids, ['a', 'b', 'done', 'loose-step', 'ghost']);
  assert.equal(r.value.nodes[0].kind, 'start');
  assert.equal(r.value.nodes[1].kind, 'step');
  assert.ok(r.warnings.some((w) => w.includes('ghost')));
  assert.deepEqual(r.value.edges.map((e) => `${e.from}>${e.to}${e.label ? ':' + e.label : ''}`).sort(), ['a>b:go', 'a>loose-step', 'b>done:yes', 'b>ghost', 'done>a'].sort());
});

test('flowchart: duplicate ids are made unique; no nodes is an error', () => {
  const r = normaliseFlowchart({ nodes: [{ id: 'x', label: 'One' }, { id: 'x', label: 'Two' }], edges: [] });
  assert.ok(r.ok && r.value.nodes[1].id === 'x-2');
  assert.equal(normaliseFlowchart({ nodes: [], edges: [] }).ok, false);
  assert.equal(normaliseFlowchart(null).ok, false);
});

test('block: group by label, unknown group added, ext and status now', () => {
  const r = normaliseBlock({ groups: ['Bench'], blocks: [{ id: 'a', name: 'board', group: 'bench', ext: true }, { id: 'b', title: 'Driver', group: 'Firmware', status: 'now' }], links: [['a', 'b']] });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.value.blocks[0].group, 'bench');
  assert.ok(r.value.blocks[0].external);
  assert.ok(r.value.blocks[1].now);
  assert.ok(r.value.groups.some((g) => g.id === 'Firmware'));
});

test('structure: nested children are flattened into paths, sizes as strings become numbers', () => {
  const r = normaliseStructure({ tree: [{ name: 'src', children: [{ name: 'bus', size: '1,840', children: ['motion.c'] }] }] });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.value.items.map((i) => i.path), ['src', 'src/bus', 'src/bus/motion.c']);
  assert.equal(r.value.items[1].size, 1840);
});

test('chart: numbers as strings, one series object, series as a map, points', () => {
  const a = normaliseChart({ x: ['a', 'b'], series: { name: 'n', values: ['1', '2.5'] } });
  assert.ok(a.ok && a.value.charts[0].series[0].values[1] === 2.5);
  const b = normaliseChart({ type: 'stacked bar', x: ['a', 'b'], series: { claude: [1, 2], codex: [3, 4] } });
  assert.ok(b.ok && b.value.charts[0].type === 'stacked' && b.value.charts[0].series.length === 2);
  const c = normaliseChart({ series: [{ name: 's', data: [{ x: 'Mon', y: 3 }, { x: 'Tue', y: 'n/a' }] }] });
  assert.ok(c.ok);
  if (c.ok) { assert.deepEqual(c.value.charts[0].x, ['Mon', 'Tue']); assert.deepEqual(c.value.charts[0].series[0].values, [3, null]); }
  const d = normaliseChart({ x: ['a', 'b', 'c'], series: [{ name: 's', values: [1] }] });
  assert.ok(d.ok && d.value.charts[0].series[0].values.length === 3);
  assert.equal(normaliseChart({ x: ['a'] }).ok, false);
});

test('decision: missing ids become letters, consequences in pairs, recommendation by title', () => {
  const r = normaliseDecision({
    q: 'Which?',
    options: [{ title: 'options.cmake', consequences: [['+', 'fast'], ['−', 'upload']] }, { title: 'store', pros: 'tunable', cons: '- new command\n- more tests' }],
    recommendation: 'options.cmake',
  });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.value.options.map((o) => o.id), ['A', 'B']);
  assert.deepEqual(r.value.options[0].pros, ['fast']);
  assert.deepEqual(r.value.options[0].cons, ['upload']);
  assert.deepEqual(r.value.options[1].cons, ['new command', 'more tests']);
  assert.equal(r.value.recommend, 'A');
  const bad = normaliseDecision({ question: 'x', options: [{ title: 'a' }], recommend: 'Z' });
  assert.ok(bad.ok && bad.value.recommend === undefined && bad.warnings.length === 1);
});

test('content as a JSON string and content wrapped twice', () => {
  const r = normalise('timeline', JSON.stringify({ items: [{ title: 'x' }] }));
  assert.ok(r.ok && r.warnings.length === 1);
  const w = normalise('timeline', { content: { items: [{ title: 'x' }] } });
  assert.ok(w.ok);
});

test('nothing an agent writes makes the normaliser throw', () => {
  const junk: unknown[] = [null, undefined, 0, -1, '', 'x', true, [], [null], {}, { nodes: 'a' }, { nodes: [null, 1, []], edges: [[], [1], {}] }, { items: [{ path: {} }] }, { series: [[]] }, { options: [{}] }, { rows: [[{ a: 1 }]] }, { charts: [null] }];
  for (const t of TEMPLATES) for (const j of junk) {
    const r = normalise(t, j);
    assert.ok(typeof r.ok === 'boolean');
    if (!r.ok) assert.ok(r.error.length > 10, `${t}: readable error`);
  }
});

test('tree: parents added, order kept, root stripped', () => {
  const t = buildTree([{ path: 'robot-arm/src/bus/motion.c', note: 'x' }, { path: 'src/lock/' }, { path: 'package.yml' }], 'robot-arm');
  assert.deepEqual(t.map((n) => n.name), ['src', 'package.yml']);
  assert.ok(t[0].implicit && t[0].dir);
  assert.deepEqual(t[0].children.map((n) => n.name), ['bus', 'lock']);
  assert.equal(t[0].children[0].children[0].note, 'x');
});

test('chart math: nice ticks, ranges and stacks', () => {
  assert.deepEqual(niceTicks(0, 47).ticks, [0, 20, 40, 60].filter((v) => v <= 60));
  const i = niceTicks(37, 47, 4, true);
  assert.ok(i.ticks.every((v) => Number.isInteger(v)));
  const t = niceTicks(5, 5);
  assert.ok(t.max > t.min);
  const c = { type: 'stacked' as const, x: ['a', 'b'], series: [{ name: 'p', values: [1, 2] }, { name: 'q', values: [3, null] }] };
  assert.deepEqual(valueRange(c), [0, 4]);
  assert.deepEqual(stack(c)[1], [{ y0: 1, y1: 4 }, { y0: 2, y1: 2 }]);
});

test('refs resolve to areas, files fall back to their area, ids and names work', () => {
  const T = (id: string, kind: string, name: string, parent?: string, path?: string): Thing => ({ id, kind, name, parent, attrs: path ? { path } : {}, source: 't', updatedAt: 0 });
  const things = Object.fromEntries([
    T('project:robot-arm', 'project', 'robot-arm', undefined, 'C:\\Dev\\robot-arm'),
    T('area:bus', 'area', 'src/bus', 'project:robot-arm', 'C:\\Dev\\robot-arm\\src\\bus'),
    T('agent:s-91c2', 'agent', 'arm-motion', 'project:robot-arm'),
    T('project:sensor-board', 'project', 'sensor-board', undefined, 'C:\\Dev\\sensor-board'),
  ].map((t) => [t.id, t]));
  assert.equal(resolveRef('src/bus', 'project:robot-arm', things), 'area:bus');
  assert.equal(resolveRef('./src/bus/', 'area:bus', things), 'area:bus');
  assert.equal(resolveRef('src/bus/motion.c', 'project:robot-arm', things), 'area:bus');
  assert.equal(resolveRef('docs/x.md', 'project:robot-arm', things), 'project:robot-arm');
  assert.equal(resolveRef('agent:arm-motion', 'project:robot-arm', things), 'agent:s-91c2');
  assert.equal(resolveRef('project:sensor-board', undefined, things), 'project:sensor-board');
  assert.equal(resolveRef('sensor-board', undefined, things), 'project:sensor-board');
  assert.equal(resolveRef(undefined, 'project:robot-arm', things), null);
});

test('text wrapping keeps to the width and the line limit', () => {
  const lines = wrap('Send first frame, start T_ACK and wait for the flow control frame from the tester', 120, 12, 3);
  assert.ok(lines.length <= 3);
  assert.ok(lines.every((l) => textWidth(l) <= 121));
  assert.ok(lines[2].endsWith('…'));
});
