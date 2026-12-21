// Text size estimates for SVG layout without a DOM (node:test runs this too).
// Widths are per character averages of the house fonts; good enough to size boxes and never clip.

const NARROW = /[iljtfrI.,:;'|!()[\]{} ]/;
const WIDE = /[mwMWOQGDHNU@%]/;

/** Estimated width of a line of text in the sans font. */
export function textWidth(s: string, size = 12): number {
  let w = 0;
  for (const ch of s) w += NARROW.test(ch) ? 0.33 : WIDE.test(ch) ? 0.82 : /[A-Z]/.test(ch) ? 0.66 : 0.55;
  return w * size;
}

/** Width of a line in the monospace font. */
export function monoWidth(s: string, size = 11): number {
  return [...s].length * size * 0.6;
}

/** Splits text into lines no wider than maxW; long words are cut. At most maxLines, the last one ends in an ellipsis. */
export function wrap(text: string, maxW: number, size = 12, maxLines = 4): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let cur = '';
  const push = (s: string) => { lines.push(s); };
  for (let word of words) {
    while (textWidth(word, size) > maxW) {
      let cut = word.length - 1;
      while (cut > 1 && textWidth(word.slice(0, cut) + '-', size) > maxW) cut--;
      if (cur) { push(cur); cur = ''; }
      push(word.slice(0, cut) + '-');
      word = word.slice(cut);
    }
    const next = cur ? `${cur} ${word}` : word;
    if (textWidth(next, size) <= maxW) cur = next;
    else { push(cur); cur = word; }
  }
  if (cur) push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 1 && textWidth(last + '…', size) > maxW) last = last.slice(0, -1);
    kept[maxLines - 1] = last.replace(/[\s-]+$/, '') + '…';
    return kept;
  }
  return lines.length ? lines : [''];
}
