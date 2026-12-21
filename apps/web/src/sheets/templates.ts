// What each template is called and what it is for, as shown in headers, lists and the gallery.
import type { SheetTemplate } from '@atlas/protocol';

export const TEMPLATE_INFO: Record<SheetTemplate, { name: string; glyph: string; about: string }> = {
  flowchart: { name: 'Flowchart', glyph: 'F', about: 'Steps, branches and where the work is right now' },
  decision: { name: 'Decision', glyph: '?', about: 'A question for you: options, consequences, effort, a recommendation' },
  block: { name: 'Block diagram', glyph: 'B', about: 'Components and connections, linked to areas on the map' },
  structure: { name: 'Structure', glyph: 'S', about: 'How the project is organised, one line per part' },
  chart: { name: 'Chart', glyph: 'C', about: 'A metric over time or a comparison' },
  notes: { name: 'Notes', glyph: 'N', about: 'Headings, checklists and callouts' },
  timeline: { name: 'Timeline', glyph: 'T', about: 'Milestones: done, now, next' },
  table: { name: 'Table', glyph: '#', about: 'Rows and columns with status, e.g. requirements' },
};

export const GALLERY_ORDER: SheetTemplate[] = ['flowchart', 'decision', 'block', 'structure', 'chart', 'notes', 'timeline', 'table'];

export function templateInfo(t: string) {
  return TEMPLATE_INFO[t as SheetTemplate] ?? { name: t || 'Sheet', glyph: '·', about: '' };
}

/** "21 min ago", "2 h ago", "3 d ago", or a date. */
export function ago(ts: number | undefined, now = Date.now()): string {
  if (!ts) return '';
  const s = Math.max(0, (now - ts) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 14) return `${Math.round(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
