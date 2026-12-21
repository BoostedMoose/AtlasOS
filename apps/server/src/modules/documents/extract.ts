// What is read, and how: plain text and source files, PDF, Word and OpenDocument.
import { readFile } from 'node:fs/promises';
import { extractOffice } from './office.ts';
import { extractPdf } from './pdf.ts';

export const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'rst', 'org', 'adoc', 'tex', 'rtf', 'csv', 'tsv', 'log', 'nfo', 'ini', 'cfg', 'conf', 'toml', 'yaml', 'yml', 'json', 'xml', 'html', 'htm',
  'css', 'scss', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte', 'py', 'rb', 'php', 'java', 'kt', 'cs', 'c', 'h', 'cpp', 'hpp', 'cc', 'go', 'rs', 'swift',
  'sh', 'bash', 'ps1', 'bat', 'cmd', 'sql', 'lua', 'r', 'ino', 'gcode', 'scad', 'tex', 'bib', 'srt', 'vtt', 'eml',
]);
export const BINARY_EXT = new Set(['pdf', 'docx', 'odt']);
export const SUPPORTED = new Set([...TEXT_EXT, ...BINARY_EXT]);

export const LIMITS = {
  /** largest plain-text or source file that is read */
  text: 2_000_000,
  pdf: 60_000_000,
  office: 40_000_000,
  /** characters kept per document */
  chars: 1_500_000,
};

export type Reason =
  | 'too large' | 'binary' | 'empty' | 'unreadable' | 'encrypted' | 'no text layer' | 'fonts not decodable' | 'damaged' | 'outside places';

export type Extracted = { text: string } | { reason: Reason };

export function sizeLimit(ext: string): number {
  return ext === 'pdf' ? LIMITS.pdf : ext === 'docx' || ext === 'odt' ? LIMITS.office : LIMITS.text;
}

/** Decode bytes as UTF-8, UTF-16 with a byte-order mark, or Windows-1252 when UTF-8 does not fit (old German text files). */
export function decodeText(buf: Buffer): string | undefined {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le', 2);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  const head = buf.subarray(0, 4096);
  if (head.includes(0)) return undefined;
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('\ufffd')) return utf8.charCodeAt(0) === 0xfeff ? utf8.slice(1) : utf8;
  return new TextDecoder('windows-1252').decode(buf);
}

export async function extract(file: string, ext: string, size: number): Promise<Extracted> {
  if (size > sizeLimit(ext)) return { reason: 'too large' };
  if (size === 0) return { reason: 'empty' };
  try {
    if (ext === 'pdf') {
      const r = await extractPdf(await readFile(file));
      if (!r.text) return { reason: r.reason === 'no text' ? 'no text layer' : r.reason === 'unreadable fonts' ? 'fonts not decodable' : r.reason ?? 'damaged' };
      return { text: r.text.slice(0, LIMITS.chars) };
    }
    if (ext === 'docx' || ext === 'odt') {
      const text = await extractOffice(file, ext);
      return text ? { text: text.slice(0, LIMITS.chars) } : { reason: 'empty' };
    }
    const text = decodeText(await readFile(file));
    if (text === undefined) return { reason: 'binary' };
    return text.trim() ? { text: text.slice(0, LIMITS.chars) } : { reason: 'empty' };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { reason: code === 'EACCES' || code === 'EPERM' || code === 'EBUSY' || code === 'ENOENT' ? 'unreadable' : 'damaged' };
  }
}
