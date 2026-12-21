// Word (.docx) and OpenDocument (.odt) files are zip archives with XML inside. A zip reader of about forty lines
// is enough: it reads the central directory, then inflates the wanted entries with node:zlib.
import { open } from 'node:fs/promises';
import { inflateRaw } from 'node:zlib';
import { promisify } from 'node:util';

const inflateRawAsync = promisify(inflateRaw);
const MAX_ENTRY = 40_000_000;

interface ZipEntry { name: string; method: number; size: number; csize: number; offset: number }

export async function readZip(file: string, wanted: (name: string) => boolean): Promise<Map<string, Buffer>> {
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('not a zip file');
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdSize > 20_000_000 || cdOffset + cdSize > size) throw new Error('zip directory is damaged');
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    const entries: ZipEntry[] = [];
    for (let p = 0, n = 0; n < count && p + 46 <= cd.length; n++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) break;
      const nameLen = cd.readUInt16LE(p + 28);
      const extra = cd.readUInt16LE(p + 30);
      const comment = cd.readUInt16LE(p + 32);
      entries.push({
        name: cd.toString('utf8', p + 46, p + 46 + nameLen), method: cd.readUInt16LE(p + 10),
        csize: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), offset: cd.readUInt32LE(p + 42),
      });
      p += 46 + nameLen + extra + comment;
    }
    const out = new Map<string, Buffer>();
    for (const e of entries) {
      if (!wanted(e.name) || e.size > MAX_ENTRY) continue;
      const head = Buffer.alloc(30);
      await fh.read(head, 0, 30, e.offset);
      if (head.readUInt32LE(0) !== 0x04034b50) continue;
      const start = e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      const data = Buffer.alloc(e.csize);
      await fh.read(data, 0, e.csize, start);
      out.set(e.name, e.method === 0 ? data : e.method === 8 ? await inflateRawAsync(data) : Buffer.alloc(0));
    }
    return out;
  } finally {
    await fh.close();
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function xmlText(xml: string, paragraph: RegExp): string {
  return xml
    .replace(paragraph, '\n')
    .replace(/<w:tab\/>|<text:tab\/>/g, '\t')
    .replace(/<w:br\/>|<text:line-break\/>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : '';
      }
      return ENTITIES[e] ?? m;
    })
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Plain text of a .docx (body, footnotes, headers) or .odt. Throws when the file is not a readable archive. */
export async function extractOffice(file: string, kind: 'docx' | 'odt'): Promise<string> {
  if (kind === 'docx') {
    const parts = await readZip(file, (n) => /^word\/(document|footnotes|endnotes|header\d*|footer\d*)\.xml$/.test(n));
    const order = [...parts.keys()].sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)));
    return order.map((n) => xmlText(parts.get(n)!.toString('utf8'), /<\/w:p>/g)).filter(Boolean).join('\n\n');
  }
  const parts = await readZip(file, (n) => n === 'content.xml');
  return xmlText(parts.get('content.xml')?.toString('utf8') ?? '', /<\/text:(p|h)>/g);
}
