// Edit a text by exact string replacement. Pure, so it can be tested without files.
// The model sees files through read_file (numbered lines, LF); the file on disk may use CRLF and a BOM.
// Small, safe repairs are made silently (line endings, copied line numbers, trailing spaces);
// anything that could change meaning fails with a message that tells the model what to do instead.

export type EditResult =
  | { ok: true; content: string; count: number; firstLine: number; lastLine: number; note?: string }
  | { ok: false; error: string };

const NUMBERED = /^\s*\d+\| ?/;

/** Text as the model sees it: LF line ends, no BOM. */
export function normalise(content: string): { text: string; crlf: boolean; bom: boolean } {
  const bom = content.startsWith('\uFEFF');
  const body = bom ? content.slice(1) : content;
  const crlf = body.includes('\r\n');
  return { text: crlf ? body.replace(/\r\n/g, '\n') : body, crlf, bom };
}

export function restore(text: string, form: { crlf: boolean; bom: boolean }): string {
  const body = form.crlf ? text.replace(/\r?\n/g, '\r\n') : text;
  return form.bom ? '\uFEFF' + body : body;
}

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

function allIndexes(hay: string, needle: string): number[] {
  const out: number[] = [];
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) out.push(i);
  return out;
}

/** Lines i..j (1-based, inclusive) with numbers, as read_file shows them. */
export function numbered(text: string, from: number, to: number): string {
  const lines = text.split('\n');
  const a = Math.max(1, from);
  const b = Math.min(lines.length, to);
  const out: string[] = [];
  for (let n = a; n <= b; n++) out.push(`${n}| ${lines[n - 1]}`);
  return out.join('\n');
}

/** Windows of whole lines that equal oldLines under a comparison. */
function lineWindows(fileLines: string[], oldLines: string[], same: (a: string, b: string) => boolean): number[] {
  const hits: number[] = [];
  outer: for (let i = 0; i + oldLines.length <= fileLines.length; i++) {
    for (let k = 0; k < oldLines.length; k++) if (!same(fileLines[i + k], oldLines[k])) continue outer;
    hits.push(i);
  }
  return hits;
}

/**
 * Replace oldText by newText in content (content already normalised to LF).
 * Fails when oldText is missing or not unique (unless replaceAll).
 */
export function applyEdit(content: string, oldText: string, newText: string, replaceAll = false): EditResult {
  let oldT = oldText.replace(/\r\n/g, '\n');
  let newT = newText.replace(/\r\n/g, '\n');
  if (!oldT) return { ok: false, error: 'old_text is empty. To create a file use write_file. To insert text, use an existing line as old_text and repeat it in new_text together with the addition.' };
  if (oldT === newT) return { ok: false, error: 'old_text and new_text are identical; nothing would change.' };

  let note: string | undefined;
  let hits = allIndexes(content, oldT);

  // line numbers copied from read_file output
  if (!hits.length) {
    const oldLines = oldT.split('\n');
    const nonEmpty = oldLines.filter((l) => l.length);
    if (nonEmpty.length && nonEmpty.every((l) => NUMBERED.test(l))) {
      const stripped = oldLines.map((l) => l.replace(NUMBERED, '')).join('\n');
      const strippedHits = allIndexes(content, stripped);
      if (strippedHits.length) {
        oldT = stripped;
        const newLines = newT.split('\n');
        if (newLines.filter((l) => l.length).every((l) => NUMBERED.test(l))) newT = newLines.map((l) => l.replace(NUMBERED, '')).join('\n');
        hits = strippedHits;
        note = 'The line-number prefixes ("12| ") you copied from read_file were removed; they are not part of the file. Leave them out next time.';
      }
    }
  }

  // same lines, different trailing whitespace: safe to replace those whole lines
  if (!hits.length) {
    const fileLines = content.split('\n');
    const oldLines = oldT.replace(/\n$/, '').split('\n');
    const windows = lineWindows(fileLines, oldLines, (a, b) => a.trimEnd() === b.trimEnd());
    if (windows.length === 1) {
      const start = windows[0];
      const before = fileLines.slice(0, start).join('\n');
      const startIndex = start === 0 ? 0 : before.length + 1;
      const span = fileLines.slice(start, start + oldLines.length).join('\n');
      if (oldT.endsWith('\n') && content[startIndex + span.length] === '\n') {
        oldT = span + '\n';
      } else {
        oldT = span;
        newT = newT.replace(/\n$/, '');
      }
      hits = [startIndex];
      note = 'Matched after ignoring trailing whitespace.';
    }
  }

  if (!hits.length) return { ok: false, error: notFound(content, oldT) };

  if (hits.length > 1 && !replaceAll) {
    const lines = hits.slice(0, 8).map((i) => lineOf(content, i));
    return {
      ok: false,
      error: `old_text occurs ${hits.length} times (at lines ${lines.join(', ')}${hits.length > 8 ? ', …' : ''}). Include one or two neighbouring lines so it is unique, or set replace_all to true to change every occurrence.`,
    };
  }

  const firstLine = lineOf(content, hits[0]);
  const out = replaceAll ? content.split(oldT).join(newT) : content.slice(0, hits[0]) + newT + content.slice(hits[0] + oldT.length);
  const lastLine = firstLine + Math.max(0, newT.split('\n').length - 1);
  return { ok: true, content: out, count: replaceAll ? hits.length : 1, firstLine, lastLine, note };
}

/** Explain a miss and point at the likely place, so the model can copy the real text. */
function notFound(content: string, oldT: string): string {
  const fileLines = content.split('\n');
  const oldLines = oldT.replace(/\n$/, '').split('\n');
  // same text with different indentation
  const loose = lineWindows(fileLines, oldLines, (a, b) => a.trim() === b.trim());
  if (loose.length === 1) {
    const at = loose[0] + 1;
    return `old_text was not found exactly; the same lines exist at ${at}-${at + oldLines.length - 1} with different indentation:\n${numbered(content, at, at + oldLines.length - 1)}\nCopy the text exactly as shown (without the "N| " prefix) and try again.`;
  }
  // locate the first distinctive line
  const anchor = oldLines.map((l) => l.trim()).filter((l) => l.length >= 6).sort((a, b) => b.length - a.length)[0];
  if (anchor) {
    const at = fileLines.findIndex((l) => l.includes(anchor));
    if (at >= 0) {
      const from = Math.max(1, at + 1 - 3);
      return `old_text was not found exactly. A line from it appears at line ${at + 1}; the file there reads:\n${numbered(content, from, at + 1 + Math.max(3, oldLines.length))}\nCopy the text exactly (without the "N| " prefix) and try again.`;
    }
  }
  return 'old_text was not found in the file. The file may differ from what you remember: read the relevant lines again with read_file and copy the text exactly, without the "N| " line prefix.';
}
