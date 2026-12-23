import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDrawing } from './drawing.ts';
import { viewLine } from '../core/prompt.ts';

const bad = (t: string, c: never) => (checkDrawing(t, c) as { problem?: string }).problem ?? '';

test('a drawing is checked before the owner sees it', () => {
  const flow = { nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }] };
  assert.deepEqual(checkDrawing('flowchart', flow), { content: flow });
  assert.deepEqual(checkDrawing('flowchart', JSON.stringify(flow)), { content: flow });
  assert.match(bad('flowchart', { nodes: [] } as never), /"nodes" is missing or empty.*nodes:\[/);
  assert.match(bad('flowchart', { ...flow, edges: [{ from: 'a', to: 'z' }] } as never), /points to "z"/);
  assert.match(bad('table', { columns: ['a'] } as never), /"rows"/);
  assert.match(bad('decision', {} as never), /must be one of/);
  assert.deepEqual(checkDrawing('notes', { text: 'Hallo' }), { content: 'Hallo' });
});

test('Atlas is told what is open in front of the owner', () => {
  assert.equal(viewLine(undefined), undefined);
  assert.equal(viewLine({ kind: 'file' }), undefined);
  const l = viewLine({ kind: 'file', path: 'C:\\x\\a.md', unsaved: true, selected: 'zwei\nZeilen', proposal: 'discarded' })!;
  assert.match(l, /C:\\x\\a\.md/); assert.match(l, /not saved/); assert.match(l, /"""zwei\nZeilen"""/); assert.match(l, /discarded/);
  assert.match(viewLine({ kind: 'article', title: 'Entropie', url: '/api/knowledge/kiwix/content/w/Entropie' })!, /knowledge_read ref/);
});
