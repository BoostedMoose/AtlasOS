// Folding and querying: one fold is applied to indexed text and to search words, so "strasse" finds "Straße".

const DE: Record<string, string> = { 'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'đ': 'd', 'ł': 'l' };

/** Lower case, German umlauts and ß spelled out (ä → ae), every other accent removed. */
export function fold(text: string): string {
  const lower = text.toLowerCase();
  let out = '';
  for (const ch of lower) {
    out += DE[ch] ?? ch;
  }
  return out.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const WORD = /[\p{L}\p{N}]+/gu;

/** Words of a text after folding. */
export function words(text: string): string[] {
  return fold(text).match(WORD) ?? [];
}

/** File name as indexed words: "Rechnung_2024-03.pdf" → "rechnung 2024 03 pdf". */
export function nameWords(name: string): string {
  return words(name.replace(/([a-zäöüß])([A-ZÄÖÜ])/g, '$1 $2')).join(' ');
}

/** Words that carry no meaning in a query: they are dropped when other words remain. */
const STOP = new Set(['der', 'die', 'das', 'und', 'oder', 'ein', 'eine', 'the', 'and', 'or', 'a', 'an', 'of', 'to', 'in', 'is', 'ist', 'von', 'mit', 'for']);

export interface Query {
  terms: string[];
  /** FTS5 expression where every word must occur */
  all: string;
  /** FTS5 expression where any word may occur (fallback when nothing has all) */
  any: string;
}

/** Words of a user query become quoted prefix terms; nothing the user types can break the FTS syntax. */
export function parseQuery(input: string): Query | undefined {
  let terms = [...new Set(words(input))];
  if (!terms.length) return undefined;
  const meaningful = terms.filter((t) => !STOP.has(t));
  if (meaningful.length) terms = meaningful;
  const q = terms.map((t) => `"${t}"${t.length >= 3 ? '*' : ''}`);
  return { terms, all: q.join(' AND '), any: q.join(' OR ') };
}

/** A window of the original text around the densest cluster of query words, with the hits in «». */
export function snippet(text: string, terms: string[], width = 180): string {
  if (!text) return '';
  const hits: { at: number; end: number }[] = [];
  const re = /[\p{L}\p{N}]+/gu;
  let m: RegExpExecArray | null;
  const wanted = new Set(terms);
  while ((m = re.exec(text))) {
    const w = fold(m[0]);
    if (wanted.has(w) || terms.some((t) => t.length >= 3 && w.startsWith(t))) hits.push({ at: m.index, end: m.index + m[0].length });
    if (hits.length > 4000) break;
  }
  if (!hits.length) return clean(text.slice(0, width)) + (text.length > width ? '…' : '');
  let best = 0;
  let bestCount = 0;
  for (let i = 0, j = 0; i < hits.length; i++) {
    while (hits[i].end - hits[j].at > width) j++;
    if (i - j + 1 > bestCount) { bestCount = i - j + 1; best = j; }
  }
  const first = hits[best];
  const start = Math.max(0, first.at - Math.floor((width - (first.end - first.at)) / 3));
  const stop = Math.min(text.length, start + width);
  let out = '';
  let pos = start;
  for (const h of hits) {
    if (h.end <= start || h.at >= stop) continue;
    out += text.slice(pos, Math.max(pos, h.at)) + '«' + text.slice(Math.max(h.at, start), Math.min(h.end, stop)) + '»';
    pos = Math.min(h.end, stop);
  }
  out += text.slice(pos, stop);
  return (start > 0 ? '…' : '') + clean(out) + (stop < text.length ? '…' : '');
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
