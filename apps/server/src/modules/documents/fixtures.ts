// Small PDFs and zip files built in code for the tests.
import { createHash } from 'node:crypto';
import { deflateSync, deflateRawSync } from 'node:zlib';

export interface PdfOptions {
  compress?: boolean;
  /** put page tree and fonts into a compressed object stream (PDF 1.5 style) */
  objStm?: boolean;
  /** Type0 font with a ToUnicode map; the page text is written as glyph ids */
  type0?: boolean;
  pages?: string[][];
}

const latin = (s: string) => Buffer.from(s, 'latin1');

/** PDF with one font and one text line per entry of each page. */
export function makePdf(opts: PdfOptions = {}): Buffer {
  const pages = opts.pages ?? [['Hello world', 'Zweite Zeile']];
  const objs = new Map<number, Buffer>();
  const stream = (dict: string, data: Buffer) => {
    const body = opts.compress ? deflateSync(data) : data;
    return Buffer.concat([latin(`<< ${dict} /Length ${body.length}${opts.compress ? ' /Filter /FlateDecode' : ''} >>\nstream\n`), body, latin('\nendstream')]);
  };
  const glyphs = new Map<string, number>();
  const gid = (ch: string) => { if (!glyphs.has(ch)) glyphs.set(ch, glyphs.size + 1); return glyphs.get(ch)!; };
  const show = (line: string) => {
    if (!opts.type0) return `(${line.replace(/[()\\]/g, '\\$&').replace(/[ä]/g, '\\344').replace(/[ö]/g, '\\366').replace(/[ü]/g, '\\374').replace(/ß/g, '\\337').replace(/Ä/g, '\\304').replace(/Ö/g, '\\326').replace(/Ü/g, '\\334')}) Tj`;
    let hex = '';
    for (const ch of line) hex += gid(ch).toString(16).padStart(4, '0');
    return `<${hex}> Tj`;
  };
  const kids: number[] = [];
  let n = 5;
  const pageObjs: [number, number][] = [];
  for (const lines of pages) {
    const content = `BT /F1 12 Tf 14 TL 72 720 Td ${lines.map((l) => show(l)).join(' T* ')} ET`;
    objs.set(n + 1, stream('', latin(content)));
    pageObjs.push([n, n + 1]);
    kids.push(n);
    n += 2;
  }
  const font = opts.type0
    ? '<< /Type /Font /Subtype /Type0 /BaseFont /Sub /Encoding /Identity-H /DescendantFonts [6000 0 R] /ToUnicode 7000 0 R >>'
    : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  const plain = new Map<number, string>();
  plain.set(1, '<< /Type /Catalog /Pages 2 0 R >>');
  plain.set(2, `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`);
  plain.set(3, font);
  plain.set(4, '<< /Font << /F1 3 0 R >> >>');
  for (const [p, c] of pageObjs) plain.set(p, `<< /Type /Page /Parent 2 0 R /Resources 4 0 R /Contents ${c} 0 R >>`);
  if (opts.type0) {
    const map = [...glyphs].map(([ch, id]) => `<${id.toString(16).padStart(4, '0')}> <${[...Buffer.from(ch, 'utf16le')].reduce((a, b, i, arr) => (i % 2 ? a : a + arr[i + 1].toString(16).padStart(2, '0') + b.toString(16).padStart(2, '0')), '')}>`);
    const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n${map.length} beginbfchar\n${map.join('\n')}\nendbfchar\nendcmap end end`;
    objs.set(7000, stream('', latin(cmap)));
    plain.set(6000, '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Sub >>');
  }
  const parts: Buffer[] = [latin('%PDF-1.5\n%\xe2\xe3\xcf\xd3\n')];
  let objstmId = 0;
  if (opts.objStm) {
    objstmId = 9000;
    const ids = [...plain.keys()].filter((k) => !pageObjs.some(([p]) => p === k) || true);
    let head = '';
    let body = '';
    for (const id of ids) { head += `${id} ${body.length} `; body += plain.get(id)! + '\n'; }
    objs.set(objstmId, stream(`/Type /ObjStm /N ${ids.length} /First ${head.length}`, latin(head + body)));
    plain.clear();
  }
  const emit = (id: number, body: Buffer) => parts.push(latin(`${id} 0 obj\n`), body, latin('\nendobj\n'));
  for (const [id, body] of plain) emit(id, latin(body));
  for (const [id, body] of objs) emit(id, body);
  parts.push(latin(`trailer\n<< /Root 1 0 R /Size 10000 >>\n%%EOF\n`));
  return Buffer.concat(parts);
}

/** Zip archive with deflated entries, as Word writes them. */
export function makeZip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const raw = Buffer.from(text, 'utf8');
    const data = deflateRawSync(raw);
    const nm = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    locals.push(lh, nm, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nm);
    offset += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const md5 = (...p: Buffer[]) => { const h = createHash('md5'); for (const x of p) h.update(x); return h.digest(); };
function rc4(key: Buffer, data: Buffer): Buffer {
  const s = [...Array(256).keys()];
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) { i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]]; out[n] = data[n] ^ s[(s[i] + s[j]) & 255]; }
  return out;
}

/** A PDF protected with the standard handler, RC4 128 bit, empty user password (what banks and employers send). */
export function makeEncryptedPdf(text: string, userPassword = false): Buffer {
  const id = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
  const O = Buffer.alloc(32, 7);
  const p = Buffer.alloc(4); p.writeInt32LE(-1852);
  const pw = userPassword ? Buffer.concat([Buffer.from('secret'), PAD]).subarray(0, 32) : PAD;
  let h = md5(pw, O, p, id);
  for (let i = 0; i < 50; i++) h = md5(h.subarray(0, 16));
  const key = h.subarray(0, 16);
  let x = rc4(key, md5(PAD, id));
  for (let i = 1; i <= 19; i++) x = rc4(Buffer.from(key.map((b) => b ^ i)), x);
  const U = Buffer.concat([x, Buffer.alloc(16)]);
  const content = Buffer.from(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`, 'latin1');
  const objKey = md5(key, Buffer.from([4, 0, 0, 0, 0])).subarray(0, 16);
  const enc = rc4(objKey, deflateSync(content));
  const hex = (b: Buffer) => `<${b.toString('hex')}>`;
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'
      + '3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 4 0 R >>\nendobj\n'
      + `4 0 obj\n<< /Length ${enc.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
    enc,
    Buffer.from(`\nendstream\nendobj\n5 0 obj\n<< /Filter /Standard /V 2 /R 3 /Length 128 /P -1852 /O ${hex(O)} /U ${hex(U)} >>\nendobj\n`
      + `trailer\n<< /Root 1 0 R /Encrypt 5 0 R /ID [${hex(id)} ${hex(id)}] >>\n%%EOF\n`, 'latin1'),
  ]);
}
