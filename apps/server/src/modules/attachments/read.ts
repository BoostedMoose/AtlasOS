// What an uploaded file is, judged by its bytes (the name and the type a browser sends are only claims), and its text.
import { open, readFile } from 'node:fs/promises';
import type { Attachment } from '@atlas/protocol';
import { decodeText } from '../documents/extract.ts';
import { extractOffice, readZip } from '../documents/office.ts';
import { extractPdf } from '../documents/pdf.ts';

/** characters of text kept per file; what a model gets is cut to its context later */
export const TEXT_CHARS = 1_500_000;

export type Seen = Pick<Attachment, 'mime' | 'kind' | 'note'> & { text?: string };

const starts = (b: Buffer, ...bytes: number[]) => bytes.every((x, i) => b[i] === x);

/** Pictures every provider takes. */
export function imageType(head: Buffer): string | undefined {
  if (starts(head, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(head, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (/^GIF8[79]a/.test(head.toString('latin1', 0, 6))) return 'image/gif';
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

const cannot = (mime: string, note: string): Seen => ({ mime, kind: 'unreadable', note });
function asText(mime: string, text: string, notes: string[] = []): Seen {
  if (text.length > TEXT_CHARS) notes.push(`only the first ${TEXT_CHARS} of ${text.length} characters were read`);
  return { mime, kind: 'text', text: text.slice(0, TEXT_CHARS), ...(notes.length ? { note: notes.join('; ') } : {}) };
}

export async function look(file: string): Promise<Seen> {
  const fh = await open(file, 'r');
  const head = Buffer.alloc(1024);
  let size: number;
  try { size = (await fh.read(head, 0, head.length, 0)).bytesRead; } finally { await fh.close(); }
  const picture = imageType(head);
  if (picture) return { mime: picture, kind: 'image' };
  if (!size) return cannot('application/octet-stream', 'the file is empty');

  if (head.subarray(0, size).includes('%PDF-')) {
    const mime = 'application/pdf';
    const r = await extractPdf(await readFile(file));
    if (r.text) return asText(mime, r.text);
    return cannot(mime, r.reason === 'encrypted' ? 'the PDF is protected with a password' : r.reason === 'no text' ? 'the PDF has no text, only pictures of pages (a scan)' : 'the text of the PDF cannot be read');
  }
  if (starts(head, 0x50, 0x4b, 0x03, 0x04)) {
    try {
      const parts = [...(await readZip(file, (n) => n === 'word/document.xml' || n === 'content.xml')).keys()];
      const kind = parts.includes('word/document.xml') ? 'docx' : parts.includes('content.xml') ? 'odt' : undefined;
      if (kind) {
        const mime = kind === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/vnd.oasis.opendocument.text';
        const text = await extractOffice(file, kind);
        return text ? asText(mime, text) : cannot(mime, 'the document has no text');
      }
    } catch { /* a damaged or unusual archive */ }
    return cannot('application/zip', 'archives and this kind of document cannot be read');
  }
  const text = decodeText(await readFile(file));
  if (text === undefined || /[\x00-\x08\x0e-\x1a]/.test(text.slice(0, 4096))) return cannot('application/octet-stream', 'this kind of file cannot be read');
  return text.trim() ? asText('text/plain', text) : cannot('text/plain', 'the file is empty');
}
