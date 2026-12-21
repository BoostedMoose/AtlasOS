// Lenient validation: turns what an agent wrote into the shapes the renderers expect.
// Accepts the small deviations models make (missing optional fields, numbers as strings, a single object
// where a list belongs, synonyms for field names) and reports each repair as a warning. Fails only when
// nothing sensible can be drawn, with an error message written for the owner.
import type { SheetTemplate } from '@atlas/protocol';
import type {
  Block, BlockContent, BlockGroup, Cell, Chart, ChartContent, ChartSeries, ChartType, ContentByTemplate, DecisionContent,
  DecisionOption, FlowContent, FlowEdge, FlowKind, FlowNode, Normalised, NotesContent, Status, StructureContent, StructureItem,
  TableContent, TimelineContent, TimelineItem,
} from './types.ts';

export const TEMPLATES: SheetTemplate[] = ['notes', 'table', 'timeline', 'flowchart', 'block', 'structure', 'chart', 'decision'];

const TEMPLATE_ALIASES: Record<string, SheetTemplate> = {
  note: 'notes', markdown: 'notes', md: 'notes', text: 'notes',
  tables: 'table', grid: 'table',
  roadmap: 'timeline', milestones: 'timeline',
  flow: 'flowchart', 'flow chart': 'flowchart', 'flow-chart': 'flowchart',
  'block diagram': 'block', 'block-diagram': 'block', blockdiagram: 'block', blocks: 'block', diagram: 'block', architecture: 'block',
  tree: 'structure', 'file tree': 'structure',
  graph: 'chart', plot: 'chart', bar: 'chart', line: 'chart',
  choice: 'decision', question: 'decision',
};

/** The template a name stands for, accepting a version suffix ("flowchart@1") and common synonyms. */
export function templateOf(name: unknown): SheetTemplate | null {
  const s = typeof name === 'string' ? name.trim().toLowerCase().replace(/@\d+$/, '') : '';
  if ((TEMPLATES as string[]).includes(s)) return s as SheetTemplate;
  return TEMPLATE_ALIASES[s] ?? null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** First defined value among aliases. */
function pick(o: Obj, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
}

function str(v: unknown): string | undefined {
  if (typeof v === 'string') return v.trim() || undefined;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'boolean') return String(v);
  return undefined;
}

/** A number from a number or a numeric string ("1,234", "40 %", "3.5k" stays NaN → null). */
export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/[\s%]/g, '').replace(/,(?=\d{3}\b)/g, '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return null;
  return Number(s);
}

function list(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (v === undefined || v === null || v === '') return [];
  return [v];
}

function strList(v: unknown): string[] {
  if (typeof v === 'string' && v.includes('\n')) return v.split('\n').map((x) => x.replace(/^\s*[-*•+]\s*/, '').trim()).filter(Boolean);
  return list(v).map(str).filter((x): x is string => !!x);
}

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'x';
}

/** Ensures unique, non-empty ids; returns the id actually used. */
function idMaker() {
  const used = new Set<string>();
  return (want: string | undefined, label: string, i: number) => {
    let id = want || slug(label) || `n${i + 1}`;
    if (used.has(id)) { let k = 2; while (used.has(`${id}-${k}`)) k++; id = `${id}-${k}`; }
    used.add(id);
    return id;
  };
}

const STATUS: Record<string, Status> = {
  done: 'done', complete: 'done', completed: 'done', finished: 'done', ok: 'done', shipped: 'done', merged: 'done', closed: 'done', yes: 'done', true: 'done', '✓': 'done', '✔': 'done', x: 'done',
  now: 'now', current: 'now', active: 'now', 'in progress': 'now', 'in-progress': 'now', in_progress: 'now', wip: 'now', doing: 'now', running: 'now', ongoing: 'now', started: 'now',
  next: 'next', todo: 'next', 'to do': 'next', planned: 'next', open: 'next', later: 'next', pending: 'next', future: 'next', waiting: 'next', blocked: 'next', no: 'next', false: 'next',
};
function status(v: unknown): Status | undefined {
  const s = str(v)?.toLowerCase();
  return s ? STATUS[s] : undefined;
}

/** Content as an object: parses a JSON string, unwraps `{ content: … }` written twice. */
function asObject(content: unknown, warnings: string[]): Obj | null {
  let c = content;
  if (typeof c === 'string') {
    try { c = JSON.parse(c); warnings.push('content was a JSON string; read it as JSON'); } catch { return null; }
  }
  if (Array.isArray(c)) return null;
  if (isObj(c) && isObj(c.content) && Object.keys(c).every((k) => ['content', 'template', 'title', 'author', 'thing', 'id'].includes(k))) {
    warnings.push('content was wrapped in a second "content"');
    c = c.content;
  }
  return isObj(c) ? c : null;
}

const fail = (error: string, warnings: string[]) => ({ ok: false as const, error, warnings });
const done = <T>(value: T, warnings: string[]) => ({ ok: true as const, value, warnings });

// ───────────────────────── notes ─────────────────────────

export function normaliseNotes(content: unknown): Normalised<NotesContent> {
  const w: string[] = [];
  if (typeof content === 'string') return content.trim() ? done({ markdown: content }, w) : fail('The notes are empty.', w);
  if (Array.isArray(content)) {
    const parts = content.map((x) => (typeof x === 'string' ? x : isObj(x) ? str(pick(x, 'markdown', 'text', 'body', 'md')) : undefined)).filter(Boolean);
    if (parts.length) { w.push('notes were a list; joined them'); return done({ markdown: parts.join('\n\n') }, w); }
  }
  if (isObj(content)) {
    const md = pick(content, 'markdown', 'text', 'body', 'md', 'content', 'notes');
    if (typeof md === 'string' && md.trim()) return done({ markdown: md }, w);
    if (Array.isArray(md)) return normaliseNotes(md);
  }
  return fail('Notes need Markdown text: "content": "## Heading\\n\\nText …".', w);
}

// ───────────────────────── table ─────────────────────────

export function normaliseTable(content: unknown): Normalised<TableContent> {
  const w: string[] = [];
  let o = asObject(content, w);
  if (!o && Array.isArray(content)) { o = { rows: content }; w.push('content was a list of rows'); }
  if (!o) return fail('A table needs "columns" and "rows".', w);
  let columns = strList(pick(o, 'columns', 'cols', 'headers', 'header', 'head'));
  const rawRows = list(pick(o, 'rows', 'data', 'items', 'body'));
  const rows: Cell[][] = [];
  const rowRefs: (string | undefined)[] = [];
  const cell = (v: unknown): Cell => (v === undefined || v === null ? null : typeof v === 'number' ? v : typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => str(x) ?? '').join(', ') : isObj(v) ? str(pick(v, 'text', 'value', 'label')) ?? JSON.stringify(v) : String(v));
  for (const r of rawRows) {
    if (Array.isArray(r)) { rows.push(r.map(cell)); rowRefs.push(undefined); continue; }
    if (isObj(r)) {
      const cells = isObj(r) && Array.isArray(r.cells) ? r.cells : null;
      if (cells) { rows.push(cells.map(cell)); rowRefs.push(str(r.ref)); continue; }
      const keys = Object.keys(r).filter((k) => k !== 'ref');
      if (!columns.length) { columns = keys; w.push('columns taken from the first row'); }
      for (const k of keys) if (!columns.includes(k)) { columns.push(k); w.push(`column "${k}" added`); }
      rows.push(columns.map((c) => cell(r[c] ?? r[c.toLowerCase()])));
      rowRefs.push(str(r.ref));
      continue;
    }
    rows.push([cell(r)]);
    rowRefs.push(undefined);
  }
  const width = Math.max(columns.length, ...rows.map((r) => r.length));
  if (!width || !rows.length) return fail(columns.length ? 'The table has a header but no rows.' : 'The table has no columns and no rows.', w);
  if (columns.length < width) { w.push('some rows are wider than the header'); while (columns.length < width) columns.push(''); }
  for (const r of rows) while (r.length < width) r.push(null);
  const colIndex = (v: unknown, fallback: RegExp) => {
    if (typeof v === 'number') return v >= 0 && v < width ? v : -1;
    const s = str(v)?.toLowerCase();
    if (s) return columns.findIndex((c) => c.toLowerCase() === s);
    return columns.findIndex((c) => fallback.test(c));
  };
  const statusCol = colIndex(pick(o, 'status', 'statusColumn'), /^(status|state)$/i);
  const refCol = colIndex(pick(o, 'ref', 'refColumn', 'refs'), /^$a/);
  return done({ columns, rows, statusCol, refCol, rowRefs }, w);
}

// ───────────────────────── timeline ─────────────────────────

export function normaliseTimeline(content: unknown): Normalised<TimelineContent> {
  const w: string[] = [];
  const o = asObject(content, w);
  const raw = o ? list(pick(o, 'items', 'milestones', 'events', 'steps', 'entries')) : Array.isArray(content) ? content : [];
  if (!o && Array.isArray(content)) w.push('content was a list of items');
  const items: TimelineItem[] = [];
  for (const r of raw) {
    if (typeof r === 'string') { items.push({ title: r, status: 'next' }); continue; }
    if (!isObj(r)) continue;
    const title = str(pick(r, 'title', 'label', 'name', 't', 'text', 'milestone'));
    if (!title) { w.push('an item without a title was left out'); continue; }
    let st = status(pick(r, 'status', 'state', 'st'));
    if (!st && r.done === true) st = 'done';
    if (!st) st = 'next';
    items.push({ title, when: str(pick(r, 'when', 'date', 'time', 'w', 'at')), status: st, note: str(pick(r, 'note', 'detail', 'description')), ref: str(r.ref) });
  }
  if (!items.length) return fail('A timeline needs "items": [{ "title", "when", "status" }].', w);
  return done({ items }, w);
}

// ───────────────────────── flowchart ─────────────────────────

const KIND: Record<string, FlowKind> = {
  start: 'start', begin: 'start', entry: 'start', terminal: 'end', end: 'end', stop: 'end', finish: 'end', exit: 'end',
  step: 'step', process: 'step', action: 'step', task: 'step', node: 'step', box: 'step',
  decision: 'decision', dec: 'decision', choice: 'decision', question: 'decision', condition: 'decision', if: 'decision', branch: 'decision',
};

/** Parses edges in any of the accepted shapes: {from,to,label}, [from,to,label], "a -> b: label". */
function parseEdges(raw: unknown[], w: string[]): FlowEdge[] {
  const out: FlowEdge[] = [];
  for (const e of raw) {
    if (Array.isArray(e) && e.length >= 2) { out.push({ from: str(e[0]) ?? '', to: str(e[1]) ?? '', label: str(e[2]) }); continue; }
    if (typeof e === 'string') {
      const m = e.match(/^\s*(.+?)\s*(?:-+>|→|=>)\s*(.+?)\s*(?::\s*(.+))?$/);
      if (m) { out.push({ from: m[1], to: m[2], label: m[3]?.trim() || undefined }); continue; }
    }
    if (isObj(e)) {
      const from = str(pick(e, 'from', 'source', 'a', 'start', 'src')), to = str(pick(e, 'to', 'target', 'b', 'end', 'dst'));
      if (from && to) { out.push({ from, to, label: str(pick(e, 'label', 'text', 'name', 'when', 'condition')) }); continue; }
    }
    w.push(`an edge was not understood: ${JSON.stringify(e).slice(0, 60)}`);
  }
  return out.filter((e) => e.from && e.to);
}

/** Maps edge ends to node ids: an id, else a label; unknown ends become new nodes. */
function bindEdges<N extends { id: string; label: string }>(nodes: N[], edges: FlowEdge[], make: (label: string, id: string) => N, w: string[]) {
  const ids = new Set(nodes.map((n) => n.id));
  const byLabel = new Map(nodes.map((n) => [n.label.toLowerCase(), n.id]));
  const lower = new Map(nodes.map((n) => [n.id.toLowerCase(), n.id]));
  const res = (end: string) => {
    if (ids.has(end)) return end;
    const l = lower.get(end.toLowerCase()) ?? byLabel.get(end.toLowerCase());
    if (l) return l;
    w.push(`"${end}" is not a node id; added it as a node`);
    const n = make(end, end);
    nodes.push(n); ids.add(end); lower.set(end.toLowerCase(), end);
    return end;
  };
  return edges.map((e) => ({ ...e, from: res(e.from), to: res(e.to) }));
}

export function normaliseFlowchart(content: unknown): Normalised<FlowContent> {
  const w: string[] = [];
  const o = asObject(content, w);
  if (!o) return fail('A flowchart needs "nodes" and "edges".', w);
  const id = idMaker();
  const nodes: FlowNode[] = [];
  const extra: FlowEdge[] = [];
  const rawNodes = list(pick(o, 'nodes', 'steps', 'items'));
  rawNodes.forEach((r, i) => {
    if (typeof r === 'string') { nodes.push({ id: id(undefined, r, i), label: r, kind: 'step' }); return; }
    if (!isObj(r)) return;
    const label = str(pick(r, 'label', 'title', 'text', 'name', 't')) ?? str(r.id);
    if (!label) { w.push('a node without a label was left out'); return; }
    const kindRaw = str(pick(r, 'kind', 'type', 'shape'))?.toLowerCase();
    const kind = (kindRaw && KIND[kindRaw]) || 'step';
    if (kindRaw && !KIND[kindRaw]) w.push(`node kind "${kindRaw}" read as "step"`);
    const nid = id(str(r.id), label, i);
    nodes.push({ id: nid, label, kind, status: status(pick(r, 'status', 'state', 'st')), note: str(pick(r, 'note', 'badge', 'tag')), ref: str(r.ref) });
    for (const n of list(pick(r, 'next', 'to', 'then'))) {
      if (typeof n === 'string') extra.push({ from: nid, to: n });
      else if (isObj(n)) { const to = str(pick(n, 'to', 'id', 'node')); if (to) extra.push({ from: nid, to, label: str(pick(n, 'label', 'when')) }); }
    }
  });
  if (!nodes.length) return fail('The flowchart has no nodes.', w);
  const edges = bindEdges(nodes, [...parseEdges(list(pick(o, 'edges', 'links', 'connections', 'arrows')), w), ...extra], (label, nid) => ({ id: nid, label, kind: 'step' as FlowKind }), w);
  return done({ nodes, edges }, w);
}

// ───────────────────────── block diagram ─────────────────────────

export function normaliseBlock(content: unknown): Normalised<BlockContent> {
  const w: string[] = [];
  const o = asObject(content, w);
  if (!o) return fail('A block diagram needs "blocks" and "links".', w);
  const gid = idMaker();
  const groups: BlockGroup[] = [];
  list(pick(o, 'groups', 'clusters', 'boundaries')).forEach((g, i) => {
    if (typeof g === 'string') { groups.push({ id: gid(undefined, g, i), label: g }); return; }
    if (!isObj(g)) return;
    const label = str(pick(g, 'label', 'title', 'name', 't')) ?? str(g.id);
    if (label) groups.push({ id: gid(str(g.id), label, i), label });
  });
  const bid = idMaker();
  const blocks: Block[] = [];
  list(pick(o, 'blocks', 'nodes', 'components', 'boxes')).forEach((b, i) => {
    if (typeof b === 'string') { blocks.push({ id: bid(undefined, b, i), label: b }); return; }
    if (!isObj(b)) return;
    const label = str(pick(b, 'label', 'title', 'name', 't')) ?? str(b.id);
    if (!label) { w.push('a block without a label was left out'); return; }
    let group = str(pick(b, 'group', 'in', 'parent', 'cluster'));
    if (group && !groups.some((g) => g.id === group)) {
      const byLabel = groups.find((g) => g.label.toLowerCase() === group!.toLowerCase());
      if (byLabel) group = byLabel.id;
      else { groups.push({ id: group, label: group }); w.push(`group "${group}" added`); }
    }
    const st = str(pick(b, 'status', 'state'))?.toLowerCase();
    blocks.push({
      id: bid(str(b.id), label, i), label, detail: str(pick(b, 'detail', 'sub', 'subtitle', 'description', 's', 'note')), group,
      now: b.now === true || st === 'now' || status(st) === 'now', external: b.external === true || b.ext === true || st === 'external', ref: str(b.ref),
    });
  });
  if (!blocks.length) return fail('The block diagram has no blocks.', w);
  const links = bindEdges(blocks, parseEdges(list(pick(o, 'links', 'edges', 'connections', 'arrows')), w), (label, id) => ({ id, label }), w);
  return done({ groups: groups.filter((g) => blocks.some((b) => b.group === g.id)), blocks, links }, w);
}

// ───────────────────────── structure ─────────────────────────

export function normaliseStructure(content: unknown): Normalised<StructureContent> {
  const w: string[] = [];
  const o = asObject(content, w);
  const raw = o ? list(pick(o, 'items', 'paths', 'entries', 'tree', 'children', 'nodes')) : Array.isArray(content) ? content : [];
  if (!o && Array.isArray(content)) w.push('content was a list of items');
  const items: StructureItem[] = [];
  const walk = (r: unknown, prefix: string) => {
    if (typeof r === 'string') { items.push({ path: join(prefix, r) }); return; }
    if (!isObj(r)) return;
    const p = str(pick(r, 'path', 'name', 'label', 'title', 'id'));
    if (!p) { w.push('an item without a path was left out'); return; }
    const path = join(prefix, p);
    const size = pick(r, 'size', 'files', 'lines', 'count');
    items.push({ path, note: str(pick(r, 'note', 'description', 'purpose', 'text', 'detail')), size: typeof size === 'number' ? size : num(size) ?? str(size), ref: str(r.ref) });
    const kids = list(r.children);
    if (kids.length) { if (prefix === '' && !w.includes('nested children read as paths')) w.push('nested children read as paths'); for (const k of kids) walk(k, path); }
  };
  for (const r of raw) walk(r, '');
  if (!items.length) return fail('A structure needs "items": [{ "path", "note" }].', w);
  return done({ root: o ? str(pick(o, 'root', 'name', 'title')) : undefined, items }, w);
}

function join(prefix: string, p: string) {
  const clean = p.replace(/\\/g, '/').replace(/^\.\//, '');
  return prefix ? `${prefix.replace(/\/$/, '')}/${clean}` : clean;
}

// ───────────────────────── chart ─────────────────────────

const CHART_TYPE: Record<string, ChartType> = { line: 'line', lines: 'line', area: 'line', bar: 'bar', bars: 'bar', column: 'bar', columns: 'bar', stacked: 'stacked', 'stacked bar': 'stacked', 'stacked-bar': 'stacked', stack: 'stacked', stackedbar: 'stacked' };

function normaliseOneChart(o: Obj, w: string[], i: number): Chart | null {
  const typeRaw = str(pick(o, 'type', 'kind', 'chart'))?.toLowerCase();
  let type: ChartType = (typeRaw && CHART_TYPE[typeRaw]) || 'line';
  if (typeRaw && !CHART_TYPE[typeRaw]) w.push(`chart type "${typeRaw}" drawn as a line chart`);
  if (o.stacked === true && type === 'bar') type = 'stacked';
  let x = list(pick(o, 'x', 'labels', 'categories', 'xLabels')).map((v) => str(v) ?? '');
  const series: ChartSeries[] = [];
  const rawSeries = pick(o, 'series', 'data', 'datasets');
  if (isObj(rawSeries) && !('values' in rawSeries) && !('data' in rawSeries)) {
    for (const [name, vals] of Object.entries(rawSeries)) series.push({ name, values: list(vals).map(num) });
    w.push('series given as an object of name → values');
  } else {
    list(rawSeries).forEach((s, k) => {
      if (Array.isArray(s)) { series.push({ name: `series ${k + 1}`, values: s.map(num) }); return; }
      if (!isObj(s)) return;
      const vals = list(pick(s, 'values', 'data', 'v', 'y', 'points'));
      const values = vals.map((v) => (isObj(v) ? num(pick(v, 'y', 'value', 'v')) : num(v)));
      if (!x.length && vals.length && vals.every((v) => isObj(v) && v.x !== undefined)) x = vals.map((v) => str((v as Obj).x) ?? '');
      series.push({ name: str(pick(s, 'name', 'label', 'n', 'title')) ?? `series ${k + 1}`, values, ref: str(s.ref) });
    });
  }
  if (!series.length) {
    const vals = list(pick(o, 'values', 'y'));
    if (vals.length) series.push({ name: str(o.name) ?? 'value', values: vals.map(num) });
  }
  if (!series.length) return null;
  const n = Math.max(x.length, ...series.map((s) => s.values.length));
  if (x.length < n) { if (x.length) w.push('fewer x labels than values'); while (x.length < n) x.push(String(x.length + 1)); }
  for (const s of series) while (s.values.length < n) s.values.push(null);
  if (series.some((s) => s.values.every((v) => v === null))) w.push('a series has no numbers');
  return { type, title: str(pick(o, 'title', 'name', 't')) ?? (i > 0 ? `Chart ${i + 1}` : undefined), x, series, unit: str(pick(o, 'unit', 'u', 'suffix')) };
}

export function normaliseChart(content: unknown): Normalised<ChartContent> {
  const w: string[] = [];
  const o = asObject(content, w);
  const raw = o ? (Array.isArray(pick(o, 'charts', 'panels')) ? list(pick(o, 'charts', 'panels')) : [o]) : Array.isArray(content) ? content : [];
  const charts = raw.filter(isObj).map((c, i) => normaliseOneChart(c, w, i)).filter((c): c is Chart => !!c);
  if (!charts.length) return fail('A chart needs "x" labels and "series": [{ "name", "values" }].', w);
  return done({ charts }, w);
}

// ───────────────────────── decision ─────────────────────────

export function normaliseDecision(content: unknown): Normalised<DecisionContent> {
  const w: string[] = [];
  const o = asObject(content, w);
  if (!o) return fail('A decision needs a "question" and "options".', w);
  const letters = 'ABCDEFGHIJ';
  const options: DecisionOption[] = [];
  const used = new Set<string>();
  list(pick(o, 'options', 'choices', 'alternatives')).forEach((r, i) => {
    let opt: DecisionOption;
    if (typeof r === 'string') opt = { id: '', title: r, pros: [], cons: [], refs: [] };
    else if (isObj(r)) {
      const title = str(pick(r, 'title', 'label', 'name', 't', 'text'));
      if (!title) { w.push('an option without a title was left out'); return; }
      const pros = strList(pick(r, 'pros', 'pro', 'plus', 'benefits', 'advantages'));
      const cons = strList(pick(r, 'cons', 'con', 'minus', 'costs', 'drawbacks', 'risks'));
      for (const c of list(pick(r, 'consequences'))) {
        if (Array.isArray(c) && c.length >= 2) (String(c[0]).trim() === '+' ? pros : cons).push(String(c[1]));
        else if (typeof c === 'string') (/^\s*\+/.test(c) ? pros : cons).push(c.replace(/^\s*[-+−]\s*/, ''));
      }
      opt = { id: str(r.id) ?? '', title, pros, cons, effort: str(pick(r, 'effort', 'cost', 'size')), refs: strList(pick(r, 'refs', 'ref', 'touches', 'areas')) };
    } else return;
    let id = opt.id.toUpperCase().slice(0, 12) || letters[i] || String(i + 1);
    if (used.has(id)) id = letters.split('').find((l) => !used.has(l)) ?? `${id}${i}`;
    used.add(id);
    options.push({ ...opt, id });
  });
  if (!options.length) return fail('The decision has no options to choose from.', w);
  const question = str(pick(o, 'question', 'q', 'title', 'ask')) ?? '';
  let recommend = str(pick(o, 'recommend', 'recommendation', 'recommended', 'rec'));
  if (recommend) {
    const r = recommend.toUpperCase();
    const hit = options.find((x) => x.id === r) ?? options.find((x) => x.title.toLowerCase() === recommend!.toLowerCase());
    if (hit) recommend = hit.id;
    else { w.push(`recommended option "${recommend}" is not among the options`); recommend = undefined; }
  }
  return done({ question, context: str(pick(o, 'context', 'ctx', 'background', 'detail')), options, recommend, why: str(pick(o, 'why', 'reason', 'recWhy', 'rationale')) }, w);
}

// ───────────────────────── dispatch ─────────────────────────

const BY_TEMPLATE: { [K in SheetTemplate]: (c: unknown) => Normalised<ContentByTemplate[K]> } = {
  notes: normaliseNotes, table: normaliseTable, timeline: normaliseTimeline, flowchart: normaliseFlowchart,
  block: normaliseBlock, structure: normaliseStructure, chart: normaliseChart, decision: normaliseDecision,
};

export function normalise<K extends SheetTemplate>(template: K, content: unknown): Normalised<ContentByTemplate[K]> {
  const fn = BY_TEMPLATE[template] as (c: unknown) => Normalised<ContentByTemplate[K]>;
  try {
    return fn(content);
  } catch (e) {
    return { ok: false, error: `The content could not be read (${e instanceof Error ? e.message : String(e)}).`, warnings: [] };
  }
}
