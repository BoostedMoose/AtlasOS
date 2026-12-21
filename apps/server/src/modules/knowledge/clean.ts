// Article HTML from a Kiwix archive to clean plain text: headings and paragraphs stay; navigation, references,
// scripts, styles, link boxes and tables of little value go. No dependencies: a small tokenizer with a stack.

export interface Cleaned {
  title: string;
  /** paragraphs, headings (`## Name`) and list items, in reading order */
  blocks: string[];
}

const VOID = new Set(['br', 'img', 'hr', 'meta', 'link', 'input', 'wbr', 'source', 'col', 'area', 'base', 'embed', 'param', 'track']);
const RAW = new Set(['script', 'style']);
const ALWAYS_SKIP = new Set(['script', 'style', 'noscript', 'head', 'nav', 'template', 'svg', 'select', 'button', 'form', 'figure', 'audio', 'video', 'iframe', 'object', 'canvas', 'footer', 'aside']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'blockquote', 'dl', 'dt', 'dd', 'ul', 'ol', 'li', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'details', 'summary', 'figcaption', 'address', 'center', 'caption', 'body']);
/** class names whose whole subtree is dropped */
const SKIP_CLASS = new Set([
  'reference', 'references', 'reflist', 'mw-references-wrap', 'refbegin', 'mw-cite-backlink', 'mw-editsection', 'mw-editsection-bracket',
  'navbox', 'navbox-inner', 'navbox-styles', 'vertical-navbox', 'sidebar', 'navbar', 'metadata', 'ambox', 'mbox-small', 'side-box', 'sistersitebox',
  'hatnote', 'dablink', 'rellink', 'toc', 'tocright', 'thumb', 'gallery', 'noprint', 'printfooter', 'catlinks', 'mw-empty-elt', 'zim-footer',
  'shortdescription', 'authority-control', 'portalbox', 'mw-jump-link', 'sr-only', 'mw-indicators', 'noviewer', 'mw-collapsible-toggle',
]);
/** headings after which the section is dropped (up to the next heading of the same or a higher level) */
const DROP_SECTIONS = new Set(['references', 'notes', 'footnotes', 'citations', 'external links', 'further reading', 'bibliography', 'sources', 'see also', 'notes and references', 'references and notes']);
const DATA_TABLE_ROWS = 40;
const CELL_CHARS = 300;

const ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', hellip: '…', times: '×', minus: '−', middot: '·', bull: '•',
  rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', deg: '°', copy: '©', reg: '®', laquo: '«', raquo: '»', thinsp: ' ', ensp: ' ', emsp: ' ', shy: '',
  plusmn: '±', frac12: '½', micro: 'µ', euro: '€', pound: '£', sect: '§', para: '¶', larr: '←', rarr: '→', harr: '↔', infin: '∞', ne: '≠', le: '≤', ge: '≥',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return code === 0xad ? '' : String.fromCodePoint(code); } catch { return m; }
    }
    return e in ENTITIES ? ENTITIES[e] : m;
  });
}

function attrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

interface Frame { tag: string; heading?: number }
interface Table { rows: string[][]; row: string[] | null; cell: string | null; infobox: boolean }

export function cleanArticle(html: string): Cleaned {
  const blocks: string[] = [];
  const infoboxes: string[] = [];
  const stack: Frame[] = [];
  const tables: Table[] = [];
  let skipAt = -1;
  let inline = '';
  let pre = 0;
  let title = '';
  let inTitle = false;
  let headingLevel = 0;
  let headingText = '';
  let dropLevel = 0; // >0: inside a dropped section opened by a heading of this level
  let listDepth = 0;
  const listStack: string[] = [];

  const sink = (text: string) => {
    const t = tables[tables.length - 1];
    if (t) { if (t.cell !== null) t.cell += text; } else inline += text;
  };

  const flush = () => {
    let prefix = '';
    const marker = pre ? null : /^( *)(- |1\. )/.exec(inline);
    if (marker) { prefix = marker[0]; inline = inline.slice(prefix.length); }
    const text = pre ? inline.replace(/^\n+|\s+$/g, '') : squash(inline);
    inline = '';
    if (!text || dropLevel) return;
    blocks.push(prefix + text);
  };

  const endTable = () => {
    const t = tables.pop()!;
    if (t.row) t.rows.push(t.row);
    const rows = t.rows.filter((r) => r.some((c) => c));
    if (!rows.length) return;
    const lines: string[] = [];
    for (const r of rows.slice(0, DATA_TABLE_ROWS)) {
      const cells = r.map((c) => c.slice(0, CELL_CHARS));
      lines.push(t.infobox && cells.length === 2 ? `${cells[0]}: ${cells[1]}` : cells.filter(Boolean).join(' | '));
    }
    if (rows.length > DATA_TABLE_ROWS) lines.push(`(… ${rows.length - DATA_TABLE_ROWS} more rows)`);
    const parent = tables[tables.length - 1];
    if (parent) {
      if (parent.cell !== null) parent.cell += ' ' + lines.join('; ') + ' ';
      return;
    }
    flush();
    if (dropLevel) return;
    if (t.infobox) infoboxes.push('Infobox:\n' + lines.join('\n'));
    else blocks.push(lines.join('\n'));
  };

  const closeFrame = (f: Frame) => {
    if (f.heading) {
      const text = squash(headingText);
      headingText = '';
      headingLevel = 0;
      if (f.heading <= (dropLevel || 9)) dropLevel = 0;
      if (text && !(f.heading === 1 && !blocks.length && text === title)) {
        if (DROP_SECTIONS.has(text.toLowerCase().replace(/\[.*?\]/g, '').trim())) dropLevel = f.heading;
        else if (!dropLevel) blocks.push('#'.repeat(Math.min(f.heading, 6)) + ' ' + text);
      }
      return;
    }
    if (f.tag === 'ul' || f.tag === 'ol') { listDepth = Math.max(0, listDepth - 1); listStack.pop(); }
    if (BLOCK.has(f.tag) && !tables.length) flush();
    if (f.tag === 'pre') pre = Math.max(0, pre - 1);
  };

  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|[^<]+|</g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const [token, closing, rawName, rawAttrs] = m;
    if (!rawName) {
      if (token.startsWith('<!') || token === '<') continue;
      if (inTitle) { title += token; continue; }
      if (skipAt >= 0) continue;
      if (headingLevel) { headingText += decodeEntities(token); continue; }
      sink(decodeEntities(pre ? token : token.replace(/\s+/g, ' ')));
      continue;
    }
    const name = rawName.toLowerCase();

    if (closing) {
      if (name === 'title' && inTitle) { inTitle = false; title = squash(decodeEntities(title)); continue; }
      let i = stack.length - 1;
      while (i >= 0 && stack[i].tag !== name) i--;
      if (i < 0) continue;
      const closed = stack.splice(i);
      const skipFrom = skipAt;
      if (skipAt >= i) skipAt = -1;
      for (let j = closed.length - 1; j >= 0; j--) {
        if (skipFrom >= 0 && i + j >= skipFrom) continue;
        const f = closed[j];
        if (f.tag === 'table') endTable();
        else if (f.tag === 'tr') { const t = tables[tables.length - 1]; if (t?.row) { t.rows.push(t.row); t.row = null; } }
        else if (f.tag === 'td' || f.tag === 'th') { const t = tables[tables.length - 1]; if (t && t.cell !== null) { (t.row ??= []).push(squash(t.cell)); t.cell = null; } }
        else {
          if (tables.length && BLOCK.has(f.tag)) sink(' ');
          closeFrame(f);
        }
      }
      continue;
    }

    if (name === 'title' && !title) { inTitle = true; continue; }
    if (VOID.has(name)) {
      if (skipAt < 0 && name === 'br') { if (tables.length) sink(' '); else if (headingLevel) headingText += ' '; else inline += '\n'; }
      continue;
    }
    if (RAW.has(name)) {
      const end = html.toLowerCase().indexOf(`</${name}`, re.lastIndex);
      if (end < 0) break;
      const close = html.indexOf('>', end);
      re.lastIndex = close < 0 ? html.length : close + 1;
      continue;
    }

    const a = attrs(rawAttrs);
    const classes = (a.class ?? '').split(/\s+/);
    const frame: Frame = { tag: name };
    const idx = stack.length;
    stack.push(frame);
    if (skipAt >= 0) continue;

    const hidden = /display\s*:\s*none/i.test(a.style ?? '') || a.hidden !== undefined || a['aria-hidden'] === 'true' && name !== 'span';
    if (ALWAYS_SKIP.has(name) || hidden || classes.some((c) => SKIP_CLASS.has(c)) || (name === 'ol' && classes.includes('references')) || a.id === 'toc' || a.role === 'navigation') {
      skipAt = idx;
      continue;
    }
    if (name === 'math') {
      const alt = (a.alttext ?? '').replace(/^\{\\displaystyle\s*([\s\S]*)\}$/, '$1').replace(/^\{\\textstyle\s*([\s\S]*)\}$/, '$1');
      if (alt) sink(' ' + decodeEntities(alt) + ' ');
      skipAt = idx;
      continue;
    }
    if (name === 'sup' && /^cite_ref|^reference$/.test(a.id ?? '')) { skipAt = idx; continue; }

    if (name === 'table') {
      const bad = classes.some((c) => /^(navbox|vertical-navbox|sidebar|metadata|ambox|mbox|navigation-not-searchable)/.test(c));
      if (bad) { skipAt = idx; continue; }
      if (!tables.length) flush();
      tables.push({ rows: [], row: null, cell: null, infobox: classes.some((c) => c.startsWith('infobox')) });
      continue;
    }
    if (name === 'tr') { const t = tables[tables.length - 1]; if (t) { if (t.row) t.rows.push(t.row); t.row = []; } continue; }
    if (name === 'td' || name === 'th') { const t = tables[tables.length - 1]; if (t) { if (t.cell !== null) (t.row ??= []).push(squash(t.cell)); t.cell = ''; } continue; }
    if (name === 'caption') continue;

    const h = /^h([1-6])$/.exec(name);
    if (h && !tables.length) {
      flush();
      frame.heading = Number(h[1]);
      headingLevel = frame.heading;
      headingText = '';
      continue;
    }
    if (name === 'ul' || name === 'ol') {
      if (!tables.length) flush();
      listDepth++;
      listStack.push(name);
      continue;
    }
    if (name === 'li' && !tables.length) {
      flush();
      inline = '  '.repeat(Math.max(0, listDepth - 1)) + (listStack[listStack.length - 1] === 'ol' ? '1. ' : '- ');
      continue;
    }
    if (name === 'pre') { if (!tables.length) flush(); pre++; continue; }
    if (BLOCK.has(name)) { if (tables.length) sink(' '); else flush(); }
  }
  flush();

  // list markers with nothing after them, and headings with nothing under them
  const kept: string[] = [];
  for (const b of blocks) {
    if (/^\s*(?:-|1\.)$/.test(b)) continue;
    kept.push(b);
  }
  const out: string[] = [];
  for (let i = 0; i < kept.length; i++) {
    const hm = /^(#+) /.exec(kept[i]);
    if (hm) {
      const next = kept[i + 1];
      const nm = next ? /^(#+) /.exec(next) : null;
      if (!next || (nm && nm[1].length <= hm[1].length)) continue;
    }
    out.push(kept[i]);
  }
  // the infobox comes after the opening paragraphs, so a short cut keeps the article's own words
  if (infoboxes.length) {
    const at = out.findIndex((b) => /^#+ /.test(b));
    out.splice(at < 0 ? out.length : at, 0, ...infoboxes);
  }
  return { title, blocks: out };
}

/** Join blocks: list items stay on consecutive lines, everything else is separated by a blank line. */
export function joinBlocks(blocks: string[]): string {
  let out = '';
  let prevList = false;
  for (const b of blocks) {
    const list = /^\s*(?:-|\d+\.) /.test(b);
    out += out ? (list && prevList ? '\n' : '\n\n') : '';
    out += b;
    prevList = list;
  }
  return out;
}

export interface Fitted {
  text: string;
  cut: boolean;
  totalChars: number;
}

/** The text cut at a paragraph boundary at or below maxChars. A first paragraph longer than the limit is cut at a sentence or word. */
export function fit(blocks: string[], maxChars: number): Fitted {
  const full = joinBlocks(blocks);
  if (full.length <= maxChars) return { text: full, cut: false, totalChars: full.length };
  let count = 0;
  let size = 0;
  for (const b of blocks) {
    const add = (count ? 2 : 0) + b.length;
    if (size + add > maxChars) break;
    size += add;
    count++;
  }
  if (count > 0) {
    // do not end on a heading with nothing under it
    while (count > 1 && /^#+ /.test(blocks[count - 1])) count--;
    return { text: joinBlocks(blocks.slice(0, count)), cut: true, totalChars: full.length };
  }
  const head = blocks[0].slice(0, maxChars);
  const stop = Math.max(head.lastIndexOf('. '), head.lastIndexOf(' '));
  return { text: (stop > maxChars / 2 ? head.slice(0, stop + 1) : head).trimEnd(), cut: true, totalChars: full.length };
}
