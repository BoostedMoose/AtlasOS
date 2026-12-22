// The start of a file as text, for a preview: PDF, Word and OpenDocument through the document extractors; of a text
// file only as much is read as the preview needs.
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { BINARY_EXT, decodeText, extract } from '../documents/extract.ts';

export const PEEK_CHARS = 600;
export const PEEK_MAX = 4000;
/** bytes of a text file read for a peek */
const TEXT_BYTES = 64 * 1024;

export type Peek = { text: string; more: boolean } | { reason: string };

/** A buffer cut off in the middle of a UTF-8 character would read as another encoding: end before it. */
function wholeChars(b: Buffer): Buffer {
  let i = b.length - 1;
  while (i >= 0 && b.length - i < 4 && (b[i] & 0xc0) === 0x80) i--;
  if (i < 0 || b[i] < 0xc0) return b;
  const need = b[i] >= 0xf0 ? 4 : b[i] >= 0xe0 ? 3 : 2;
  return b.length - i < need ? b.subarray(0, i) : b;
}

const cut = (text: string, chars: number, more = false): Peek => {
  const t = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!t) return { reason: 'empty' };
  return { text: t.slice(0, chars), more: more || t.length > chars };
};

export async function peek(file: string, size: number, chars: number): Promise<Peek> {
  const ext = extname(file).slice(1).toLowerCase();
  if (BINARY_EXT.has(ext)) {
    const r = await extract(file, ext, size);
    return 'reason' in r ? { reason: r.reason } : cut(r.text, chars);
  }
  if (!size) return { reason: 'empty' };
  const fh = await open(file, 'r');
  let buf: Buffer;
  try {
    const b = Buffer.alloc(Math.min(size, TEXT_BYTES));
    buf = b.subarray(0, (await fh.read(b, 0, b.length, 0)).bytesRead);
  } finally {
    await fh.close();
  }
  const partial = size > buf.length;
  const text = decodeText(partial ? wholeChars(buf) : buf);
  if (text === undefined || /[\x00-\x08\x0e-\x1a]/.test(text.slice(0, 4096))) return { reason: 'binary' };
  return cut(text, chars, partial);
}
