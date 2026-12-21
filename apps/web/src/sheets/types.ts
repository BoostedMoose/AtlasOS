// Normalised sheet content: what the renderers receive after the lenient normaliser (normalise.ts)
// has turned whatever an agent wrote into these shapes. The published formats are in harness/sheets/.

export type Status = 'done' | 'now' | 'next';

export interface NotesContent { markdown: string }

export type Cell = string | number | null;
export interface TableContent {
  columns: string[];
  rows: Cell[][];
  /** column rendered as status pills, -1 for none */
  statusCol: number;
  /** column whose cells are refs to the map, -1 for none */
  refCol: number;
  /** a ref per row (from row objects), parallel to rows */
  rowRefs: (string | undefined)[];
}

export interface TimelineItem { title: string; when?: string; status: Status; note?: string; ref?: string }
export interface TimelineContent { items: TimelineItem[] }

export type FlowKind = 'start' | 'step' | 'decision' | 'end';
export interface FlowNode { id: string; label: string; kind: FlowKind; status?: Status; note?: string; ref?: string }
export interface FlowEdge { from: string; to: string; label?: string }
export interface FlowContent { nodes: FlowNode[]; edges: FlowEdge[] }

export interface BlockGroup { id: string; label: string }
export interface Block { id: string; label: string; detail?: string; group?: string; now?: boolean; external?: boolean; ref?: string }
export interface BlockContent { groups: BlockGroup[]; blocks: Block[]; links: FlowEdge[] }

export interface StructureItem { path: string; note?: string; size?: string | number; ref?: string }
export interface StructureContent { root?: string; items: StructureItem[] }

export type ChartType = 'line' | 'bar' | 'stacked';
export interface ChartSeries { name: string; values: (number | null)[]; ref?: string }
export interface Chart { type: ChartType; title?: string; x: string[]; series: ChartSeries[]; unit?: string }
export interface ChartContent { charts: Chart[] }

export interface DecisionOption { id: string; title: string; pros: string[]; cons: string[]; effort?: string; refs: string[] }
export interface DecisionContent {
  question: string;
  context?: string;
  options: DecisionOption[];
  recommend?: string;
  why?: string;
}

export interface ContentByTemplate {
  notes: NotesContent;
  table: TableContent;
  timeline: TimelineContent;
  flowchart: FlowContent;
  block: BlockContent;
  structure: StructureContent;
  chart: ChartContent;
  decision: DecisionContent;
}

export type Normalised<T> =
  | { ok: true; value: T; warnings: string[] }
  | { ok: false; error: string; warnings: string[] };
