// Text files as the artifact tile reads and saves them: the text with plain line ends, and a version, so that a save
// never goes over somebody else's change unseen. Line ends and a byte order mark stay as they were in the file.
import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { decodeText } from '../documents/extract.ts';

/** larger files are for a real editor */
export const TEXT_MAX = 2_000_000;

export interface TextFile {
  text: string;
  version: string;
  size: number;
  modified: number;
  /** why it cannot be saved from here, although it can be shown */
  fixed?: string;
}
export type Unreadable = { reason: string; size: number; modified: number };

const versionOf = (buf: Buffer) => createHash('sha256').update(buf).digest('hex').slice(0, 24);
const BOM = '\uFEFF';

/** UTF-8, byte for byte the same when written back; undefined for anything else */
function utf8(buf: Buffer): string | undefined {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { return undefined; }
}

export async function readText(file: string): Promise<TextFile | Unreadable> {
  const st = await stat(file);
  const facts = { size: st.size, modified: Math.round(st.mtimeMs) };
  if (st.size > TEXT_MAX) return { ...facts, reason: 'The file is too large to show here. Open it in the editor.' };
  const buf = await readFile(file);
  const exact = utf8(buf);
  const raw = exact ?? decodeText(buf);
  if (raw === undefined || raw.includes('\0')) return { ...facts, reason: 'This is not a text file.' };
  const plain = raw.startsWith(BOM) ? raw.slice(1) : raw;
  return {
    ...facts, version: versionOf(buf), text: plain.replace(/\r\n?/g, '\n'),
    ...(exact === undefined ? { fixed: 'The file is not UTF-8 text; saving it here could damage special characters.' } : {}),
  };
}

/** `text` (plain line ends) as the file has to hold it: lines that did not change keep the line end they had. */
export function withLineEnds(old: string, text: string): string {
  const bom = old.startsWith(BOM) ? BOM : '';
  const was = [...old.slice(bom.length).matchAll(/([^\r\n]*)(\r\n|\n|\r|$)/g)].map((m) => ({ line: m[1], end: m[2] }));
  // the pattern matches once more, empty, behind a last line without a line end
  if (was.length > 1 && !was[was.length - 1].line && !was[was.length - 1].end && !was[was.length - 2].end) was.pop();
  const ends = was.filter((w) => w.end);
  const usual = ends.filter((w) => w.end === '\r\n').length * 2 > ends.length ? '\r\n' : '\n';
  const now = text.split('\n');
  let head = 0;
  while (head < now.length && head < was.length && now[head] === was[head].line) head++;
  let tail = 0;
  while (tail < now.length - head && tail < was.length - head && now[now.length - 1 - tail] === was[was.length - 1 - tail].line) tail++;
  return bom + now.map((line, i) => {
    if (i === now.length - 1) return line;
    const from = i < head ? was[i] : i >= now.length - tail ? was[was.length - (now.length - i)] : undefined;
    return line + (from?.end || usual);
  }).join('');
}

/** Save, unless the file is not the one that was read (`version`). */
export async function writeText(file: string, text: string, version: string): Promise<{ saved: true; version: string; size: number; modified: number } | { saved: false; version: string }> {
  const buf = await readFile(file);
  const now = versionOf(buf);
  if (now !== version) return { saved: false, version: now };
  const old = utf8(buf);
  if (old === undefined) throw new Error('not UTF-8');
  const out = Buffer.from(withLineEnds(old, text), 'utf8');
  // in place, not by way of a second file: rights, links and whoever watches the file stay as they are
  if (!out.equals(buf)) await writeFile(file, out);
  const st = await stat(file);
  return { saved: true, version: versionOf(out), size: st.size, modified: Math.round(st.mtimeMs) };
}

/** Whole lines from line `from` (1 = first), at most `chars` characters, for a reader with little room. */
export function part(text: string, from: number, chars: number): { text: string; from: number; to: number; lines: number; more: boolean } {
  const all = text.split('\n');
  const start = Math.min(Math.max(1, Math.floor(from) || 1), all.length);
  let end = start - 1, n = 0;
  while (end < all.length && (end < start || n + all[end].length + 1 <= chars)) { n += all[end].length + 1; end++; }
  return { text: all.slice(start - 1, end).join('\n').slice(0, chars), from: start, to: end, lines: all.length, more: end < all.length };
}
