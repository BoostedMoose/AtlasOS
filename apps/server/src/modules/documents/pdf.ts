// PDF text without a PDF library: objects are scanned from the file, streams are inflated with node:zlib,
// fonts are decoded through their ToUnicode map or their simple encoding, and the text-showing operators
// of every page's content are read. Encrypted files, scans without a text layer and fonts that cannot be
// decoded yield no text and say why.
import { createDecipheriv, createHash } from 'node:crypto';
import { inflate } from 'node:zlib';
import { promisify } from 'node:util';
import { constants as Z } from 'node:zlib';

const inflateAsync = promisify(inflate);

// ── object model ──

interface Name { k: 'name'; v: string }
interface Ref { k: 'ref'; n: number }
interface Dict { k: 'dict'; v: Record<string, PV> }
type PV = number | boolean | null | string | Name | Ref | Dict | PV[];

const isName = (v: unknown): v is Name => typeof v === 'object' && v !== null && !Array.isArray(v) && (v as Name).k === 'name';
const isRef = (v: unknown): v is Ref => typeof v === 'object' && v !== null && !Array.isArray(v) && (v as Ref).k === 'ref';
const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v) && (v as Dict).k === 'dict';

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%']);
const isWs = (c: string) => WS.has(c.charCodeAt(0));

/** Reads PDF syntax from a latin1 string (one char per byte). Used for objects and for content streams. */
class Lexer {
  s: string;
  i: number;
  constructor(s: string, i = 0) { this.s = s; this.i = i; }

  skip() {
    const s = this.s;
    for (;;) {
      while (this.i < s.length && isWs(s[this.i])) this.i++;
      if (s[this.i] === '%') { while (this.i < s.length && s[this.i] !== '\n' && s[this.i] !== '\r') this.i++; } else break;
    }
  }

  /** Next value, or an operator keyword as { op }. undefined at the end. */
  next(refs: boolean): PV | { op: string } | undefined {
    this.skip();
    const s = this.s;
    if (this.i >= s.length) return undefined;
    const c = s[this.i];
    if (c === '<' && s[this.i + 1] === '<') {
      this.i += 2;
      const v: Record<string, PV> = {};
      for (;;) {
        this.skip();
        if (this.i >= s.length) break;
        if (s[this.i] === '>' && s[this.i + 1] === '>') { this.i += 2; break; }
        const key = this.next(refs);
        if (!isName(key)) { if (key === undefined) break; continue; }
        const val = this.next(refs);
        if (val === undefined) break;
        if (typeof val === 'object' && val !== null && 'op' in val) continue;
        v[key.v] = val as PV;
      }
      return { k: 'dict', v };
    }
    if (c === '[') {
      this.i++;
      const out: PV[] = [];
      for (;;) {
        this.skip();
        if (this.i >= s.length) break;
        if (s[this.i] === ']') { this.i++; break; }
        const v = this.next(refs);
        if (v === undefined) break;
        if (typeof v === 'object' && v !== null && 'op' in v) continue;
        out.push(v as PV);
      }
      return out;
    }
    if (c === '(') return this.literal();
    if (c === '<') {
      const end = s.indexOf('>', this.i);
      const hex = s.slice(this.i + 1, end < 0 ? s.length : end).replace(/\s+/g, '');
      this.i = end < 0 ? s.length : end + 1;
      return hexBytes(hex);
    }
    if (c === '/') {
      let j = this.i + 1;
      while (j < s.length && !isWs(s[j]) && !DELIM.has(s[j])) j++;
      const raw = s.slice(this.i + 1, j);
      this.i = j;
      return { k: 'name', v: raw.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) };
    }
    if (c === ']' || c === '>' || c === ')' || c === '{' || c === '}') { this.i++; return { op: c }; }
    let j = this.i;
    while (j < s.length && !isWs(s[j]) && !DELIM.has(s[j])) j++;
    const word = s.slice(this.i, j);
    this.i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      const num = parseFloat(word);
      if (refs && /^\d+$/.test(word)) {
        const m = /^\s+(\d+)\s+R(?![A-Za-z0-9])/.exec(s.slice(this.i, this.i + 24));
        if (m) { this.i += m[0].length; return { k: 'ref', n: num }; }
      }
      return num;
    }
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    return { op: word };
  }

  private literal(): string {
    const s = this.s;
    let depth = 0;
    let out = '';
    let j = this.i;
    for (; j < s.length; j++) {
      const c = s[j];
      if (c === '\\') {
        const n = s[++j];
        if (n === undefined) break;
        if (n === 'n') out += '\n';
        else if (n === 'r') out += '\r';
        else if (n === 't') out += '\t';
        else if (n === 'b') out += '\b';
        else if (n === 'f') out += '\f';
        else if (n >= '0' && n <= '7') {
          let o = n;
          while (o.length < 3 && s[j + 1] >= '0' && s[j + 1] <= '7') o += s[++j];
          out += String.fromCharCode(parseInt(o, 8) & 255);
        } else if (n === '\r') { if (s[j + 1] === '\n') j++; } else if (n !== '\n') out += n;
      } else if (c === '(') { depth++; if (depth > 1) out += c; } else if (c === ')') { depth--; if (depth === 0) { j++; break; } out += c; } else out += c;
    }
    this.i = j;
    return out;
  }
}

function hexBytes(hex: string): string {
  if (hex.length % 2) hex += '0';
  let out = '';
  for (let i = 0; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) || 0);
  return out;
}

// ── file structure ──

interface Entry { value: PV; gen: number; stream?: { start: number; end: number } }

class Pdf {
  s: string;
  buf: Buffer;
  objs = new Map<number, Entry>();
  decoded = new Map<number, string | undefined>();
  deadline: number;
  crypt?: Crypt;
  budget = 80_000_000;
  constructor(buf: Buffer, deadline: number) {
    this.buf = buf;
    this.s = buf.toString('latin1');
    this.deadline = deadline;
  }

  expired() { return Date.now() > this.deadline; }

  scan() {
    const s = this.s;
    const re = /(\d+)\s+(\d+)\s+obj\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      const lx = new Lexer(s, m.index + m[0].length);
      const value = lx.next(true);
      if (value === undefined || (typeof value === 'object' && value !== null && 'op' in value)) continue;
      const entry: Entry = { value: value as PV, gen: parseInt(m[2], 10) };
      if (isDict(value)) {
        lx.skip();
        if (s.startsWith('stream', lx.i)) {
          let st = lx.i + 6;
          if (s[st] === '\r' && s[st + 1] === '\n') st += 2; else if (s[st] === '\n' || s[st] === '\r') st += 1;
          let end = -1;
          const len = value.v.Length;
          if (typeof len === 'number' && len >= 0 && /^\s*endstream/.test(s.slice(st + len, st + len + 12))) end = st + len;
          if (end < 0) {
            end = s.indexOf('endstream', st);
            if (end < 0) end = s.length;
            else {
              if (s[end - 1] === '\n' && end > st) end--;
              if (s[end - 1] === '\r' && end > st) end--;
            }
          }
          entry.stream = { start: st, end };
          re.lastIndex = end;
        }
      }
      this.objs.set(parseInt(m[1], 10), entry);
    }
  }

  get(v: PV | undefined, depth = 0): PV | undefined {
    while (isRef(v) && depth++ < 20) v = this.objs.get(v.n)?.value;
    return isRef(v) ? undefined : v;
  }
  dict(v: PV | undefined): Record<string, PV> | undefined {
    const r = this.get(v);
    return isDict(r) ? r.v : undefined;
  }
  array(v: PV | undefined): PV[] | undefined {
    const r = this.get(v);
    return Array.isArray(r) ? r : undefined;
  }
  name(v: PV | undefined): string | undefined {
    const r = this.get(v);
    return isName(r) ? r.v : undefined;
  }
  num(v: PV | undefined): number | undefined {
    const r = this.get(v);
    return typeof r === 'number' ? r : undefined;
  }

  /** Decoded bytes of a stream object as a latin1 string. */
  async stream(n: number): Promise<string | undefined> {
    if (this.decoded.has(n)) return this.decoded.get(n);
    const out = await this.streamOf(this.objs.get(n), n);
    this.decoded.set(n, out);
    return out;
  }

  async streamOf(entry: Entry | undefined, num: number): Promise<string | undefined> {
    if (!entry?.stream || !isDict(entry.value)) return undefined;
    const d = entry.value.v;
    let data: Buffer = this.buf.subarray(entry.stream.start, entry.stream.end);
    if (this.crypt && this.name(d.Type) !== 'XRef') data = this.crypt.decrypt(data, num, entry.gen);
    const filters = [this.get(d.Filter ?? d.F)].flat().map((f) => this.name(f as PV)).filter(Boolean) as string[];
    const parms = [this.get(d.DecodeParms ?? d.DP)].flat().map((p) => this.dict(p as PV));
    for (let i = 0; i < filters.length; i++) {
      const f = filters[i];
      if (f === 'FlateDecode' || f === 'Fl') {
        try {
          data = await inflateAsync(data, { finishFlush: Z.Z_SYNC_FLUSH });
        } catch {
          return undefined;
        }
        const p = parms[i];
        const pred = p ? this.num(p.Predictor) ?? 1 : 1;
        if (pred >= 10) data = pngPredictor(data, this.num(p?.Columns) ?? 1, Math.max(1, Math.ceil(((this.num(p?.Colors) ?? 1) * (this.num(p?.BitsPerComponent) ?? 8)) / 8)));
      } else if (f === 'ASCIIHexDecode' || f === 'AHx') {
        data = Buffer.from(hexBytes(data.toString('latin1').replace(/>.*$/s, '').replace(/\s+/g, '')), 'latin1');
      } else if (f === 'ASCII85Decode' || f === 'A85') {
        data = ascii85(data.toString('latin1'));
      } else if (f === 'LZWDecode' || f === 'LZW') {
        data = lzw(data, this.num(parms[i]?.EarlyChange) ?? 1);
      } else return undefined;
    }
    this.budget -= data.length;
    if (this.budget < 0) return undefined;
    return data.toString('latin1');
  }
}

function pngPredictor(data: Buffer, columns: number, bpp: number): Buffer {
  const row = columns * bpp;
  const rows = Math.floor(data.length / (row + 1));
  const out = Buffer.alloc(rows * row);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (row + 1)];
    for (let c = 0; c < row; c++) {
      const x = data[r * (row + 1) + 1 + c];
      const a = c >= bpp ? out[r * row + c - bpp] : 0;
      const b = r > 0 ? out[(r - 1) * row + c] : 0;
      const cc = r > 0 && c >= bpp ? out[(r - 1) * row + c - bpp] : 0;
      let v = x;
      if (type === 1) v = x + a;
      else if (type === 2) v = x + b;
      else if (type === 3) v = x + ((a + b) >> 1);
      else if (type === 4) {
        const p = a + b - cc;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - cc);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : cc);
      }
      out[r * row + c] = v & 255;
    }
  }
  return out;
}

function ascii85(s: string): Buffer {
  s = s.replace(/^\s*<~/, '').replace(/~>.*$/s, '').replace(/\s+/g, '');
  const out: number[] = [];
  let group: number[] = [];
  const flush = (n: number) => {
    while (group.length < 5) group.push(84);
    let v = 0;
    for (const g of group) v = v * 85 + g;
    const bytes = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    out.push(...bytes.slice(0, n));
    group = [];
  };
  for (const ch of s) {
    if (ch === 'z' && !group.length) { out.push(0, 0, 0, 0); continue; }
    group.push(ch.charCodeAt(0) - 33);
    if (group.length === 5) flush(4);
  }
  if (group.length > 1) flush(group.length - 1);
  return Buffer.from(out);
}

function lzw(data: Buffer, early: number): Buffer {
  const out: number[] = [];
  let table: number[][] = [];
  const reset = () => { table = []; for (let i = 0; i < 256; i++) table.push([i]); table.push([], []); };
  reset();
  let bits = 9, acc = 0, nacc = 0, prev: number[] | undefined;
  for (const byte of data) {
    acc = (acc << 8) | byte; nacc += 8;
    while (nacc >= bits) {
      const code = (acc >> (nacc - bits)) & ((1 << bits) - 1);
      nacc -= bits;
      acc &= (1 << nacc) - 1;
      if (code === 256) { reset(); bits = 9; prev = undefined; continue; }
      if (code === 257) return Buffer.from(out);
      let entry: number[];
      if (code < table.length) entry = table[code];
      else if (prev) entry = [...prev, prev[0]];
      else return Buffer.from(out);
      for (const b of entry) out.push(b);
      if (prev) table.push([...prev, entry[0]]);
      prev = entry;
      const size = table.length + early;
      bits = size >= 4096 ? 12 : size >= 2048 ? 12 : size >= 1024 ? 11 : size >= 512 ? 10 : 9;
    }
  }
  return Buffer.from(out);
}

// ── fonts ──

interface Font {
  /** bytes of a shown string (one char per byte) to text */
  decode(s: string): string;
  readable: boolean;
}

const ACCENTS: Record<string, string> = { grave: '\u0300', acute: '\u0301', circumflex: '\u0302', tilde: '\u0303', dieresis: '\u0308', ring: '\u030a', cedilla: '\u0327', caron: '\u030c' };
const GLYPHS: Record<string, string> = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", parenleft: '(', parenright: ')',
  asterisk: '*', plus: '+', comma: ',', hyphen: '-', minus: '-', period: '.', slash: '/', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>',
  question: '?', at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`', braceleft: '{', bar: '|',
  braceright: '}', asciitilde: '~', germandbls: 'ß', endash: '–', emdash: '—', quoteleft: '‘', quoteright: '’', quotedblleft: '“', quotedblright: '”',
  quotesinglbase: '‚', quotedblbase: '„', bullet: '•', ellipsis: '…', Euro: '€', section: '§', degree: '°', copyright: '©', registered: '®', fi: 'fi', fl: 'fl',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', nbspace: ' ', periodcentered: '·',
  guillemotleft: '«', guillemotright: '»', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', oslash: 'ø', Oslash: 'Ø', ccedilla: 'ç', Ccedilla: 'Ç', ntilde: 'ñ', Ntilde: 'Ñ',
};

export function glyphToChar(name: string): string | undefined {
  if (GLYPHS[name]) return GLYPHS[name];
  if (/^[A-Za-z]$/.test(name)) return name;
  let m = /^uni([0-9A-Fa-f]{4})/.exec(name);
  if (m) return String.fromCharCode(parseInt(m[1], 16));
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (m) return String.fromCodePoint(parseInt(m[1], 16));
  m = /^([A-Za-z])(grave|acute|circumflex|tilde|dieresis|ring|cedilla|caron)$/.exec(name);
  if (m) return (m[1] + ACCENTS[m[2]]).normalize('NFC');
  return undefined;
}

const cp1252 = new TextDecoder('windows-1252');
const mac = (() => { try { return new TextDecoder('macintosh'); } catch { return cp1252; } })();

interface CMap { map: Map<number, string>; len: number }

function parseCMap(text: string): CMap {
  const map = new Map<number, string>();
  let len = 0;
  const utf16 = (hex: string) => {
    let out = '';
    for (let i = 0; i + 3 < hex.length + 1; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4).padEnd(4, '0'), 16));
    return out;
  };
  for (const blk of text.matchAll(/begincodespacerange(.*?)endcodespacerange/gs)) {
    for (const h of blk[1].matchAll(/<([0-9A-Fa-f]+)>/g)) len = Math.max(len, h[1].length / 2);
  }
  for (const blk of text.matchAll(/beginbfchar(.*?)endbfchar/gs)) {
    for (const m of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) map.set(parseInt(m[1], 16), utf16(m[2]));
  }
  for (const blk of text.matchAll(/beginbfrange(.*?)endbfrange/gs)) {
    for (const m of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]*)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(m[1], 16);
      const hi = Math.min(parseInt(m[2], 16), lo + 65535);
      if (m[3] !== undefined) {
        const base = utf16(m[3]);
        for (let c = lo; c <= hi; c++) {
          const last = base.charCodeAt(base.length - 1) + (c - lo);
          map.set(c, base.slice(0, -1) + String.fromCharCode(last));
        }
      } else if (m[4] !== undefined) {
        let c = lo;
        for (const h of m[4].matchAll(/<([0-9A-Fa-f]*)>/g)) map.set(c++, utf16(h[1]));
      }
    }
  }
  return { map, len: len || (map.size && [...map.keys()].some((k) => k > 255) ? 2 : 1) };
}

async function buildFont(pdf: Pdf, fv: PV | undefined): Promise<Font> {
  const f = pdf.dict(fv);
  if (!f) return { decode: (s) => cp1252.decode(Buffer.from(s, 'latin1')), readable: true };
  const subtype = pdf.name(f.Subtype);
  let cmap: CMap | undefined;
  if (isRef(f.ToUnicode)) {
    const t = await pdf.stream(f.ToUnicode.n);
    if (t) cmap = parseCMap(t);
  }
  if (subtype === 'Type0') {
    if (!cmap || !cmap.map.size) return { decode: () => '', readable: false };
    const m = cmap;
    return {
      readable: true,
      decode(s) {
        let out = '';
        if (m.len === 2) for (let i = 0; i + 1 < s.length; i += 2) out += m.map.get((s.charCodeAt(i) << 8) | s.charCodeAt(i + 1)) ?? '';
        else for (let i = 0; i < s.length; i++) out += m.map.get(s.charCodeAt(i)) ?? '';
        return out;
      },
    };
  }
  const enc = pdf.get(f.Encoding);
  let base: TextDecoder = cp1252;
  const encName = isName(enc) ? enc.v : isDict(enc) ? pdf.name(enc.v.BaseEncoding) : undefined;
  if (encName === 'MacRomanEncoding') base = mac;
  const diffs = new Map<number, string>();
  if (isDict(enc)) {
    const arr = pdf.array(enc.v.Differences) ?? [];
    let code = 0;
    for (const item of arr) {
      if (typeof item === 'number') code = item;
      else if (isName(item)) { const ch = glyphToChar(item.v); if (ch !== undefined) diffs.set(code, ch); code++; }
    }
  }
  const table: string[] = [];
  for (let c = 0; c < 256; c++) table.push(base.decode(Buffer.from([c])));
  return {
    readable: true,
    decode(s) {
      let out = '';
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i) & 255;
        out += cmap?.map.get(c) ?? diffs.get(c) ?? (c < 32 ? '' : table[c]);
      }
      return out;
    },
  };
}

// ── content streams ──

interface Ctx { fonts: Map<string, Font>; xobjects: Record<string, PV>; res: Record<string, PV> }

class Text {
  out: string[] = [];
  size = 0;
  max: number;
  constructor(max: number) { this.max = max; }
  add(s: string) { if (s) { this.out.push(s); this.size += s.length; } }
  get full() { return this.size >= this.max; }
}

async function resourcesCtx(pdf: Pdf, resv: PV | undefined, fontCache: Map<number | PV, Font>): Promise<Ctx> {
  const res = pdf.dict(resv) ?? {};
  const fonts = new Map<string, Font>();
  const fd = pdf.dict(res.Font) ?? {};
  for (const [name, v] of Object.entries(fd)) {
    const key = isRef(v) ? v.n : v;
    let font = fontCache.get(key);
    if (!font) { font = await buildFont(pdf, v); fontCache.set(key, font); }
    fonts.set(name, font);
  }
  return { fonts, xobjects: pdf.dict(res.XObject) ?? {}, res };
}

async function runContent(pdf: Pdf, content: string, ctx: Ctx, text: Text, fontCache: Map<number | PV, Font>, seen: Set<number>, depth: number, stats: { unreadable: boolean }) {
  const lx = new Lexer(content);
  let operands: PV[] = [];
  let font: Font | undefined;
  let y = 0;
  let lastY: number | undefined;
  let leading = 0;
  let moved = false;
  let ops = 0;

  const show = (s: string) => {
    if (!font) font = { decode: (x) => cp1252.decode(Buffer.from(x, 'latin1')), readable: true };
    if (!font.readable) { stats.unreadable = true; return; }
    const t = font.decode(s);
    if (!t) return;
    const prev = text.out.length ? text.out[text.out.length - 1] : '';
    if (lastY !== undefined && Math.abs(y - lastY) > 0.5) { if (!prev.endsWith('\n')) text.add('\n'); } else if (moved && prev && !/\s$/.test(prev) && !/^\s/.test(t)) text.add(' ');
    text.add(t);
    lastY = y;
    moved = false;
  };

  for (;;) {
    if (text.full || pdf.expired()) return;
    const tok = lx.next(false);
    if (tok === undefined) return;
    if (typeof tok === 'object' && tok !== null && !Array.isArray(tok) && 'op' in tok) {
      const op = tok.op;
      const a = operands;
      operands = [];
      if (++ops % 20000 === 0) await new Promise<void>((r) => setImmediate(r));
      switch (op) {
        case 'Tf': { const n = isName(a[0]) ? a[0].v : ''; font = ctx.fonts.get(n); break; }
        case 'Tj': if (typeof a[0] === 'string') show(a[0]); break;
        case "'": y -= leading || 1; moved = true; if (typeof a[0] === 'string') show(a[0]); break;
        case '"': y -= leading || 1; moved = true; if (typeof a[2] === 'string') show(a[2]); break;
        case 'TJ': {
          const arr = a[0];
          if (!Array.isArray(arr)) break;
          for (const item of arr) {
            if (typeof item === 'string') show(item);
            else if (typeof item === 'number' && item < -220) moved = true;
          }
          break;
        }
        case 'TL': if (typeof a[0] === 'number') leading = a[0]; break;
        case 'Td': if (typeof a[1] === 'number') { y += a[1]; moved = true; } break;
        case 'TD': if (typeof a[1] === 'number') { y += a[1]; leading = -a[1]; moved = true; } break;
        case 'T*': y -= leading || 1; moved = true; break;
        case 'Tm': if (typeof a[5] === 'number') { y = a[5]; moved = true; } break;
        case 'BT': y = 0; moved = true; break;
        case 'BI': {
          const m = /[\s]EI(?=[\s]|$)/.exec(content.slice(lx.i));
          lx.i = m ? lx.i + m.index + m[0].length : content.length;
          break;
        }
        case 'Do': {
          const nm = isName(a[0]) ? a[0].v : '';
          const xv = ctx.xobjects[nm];
          if (depth >= 4 || !isRef(xv) || seen.has(xv.n)) break;
          const xo = pdf.objs.get(xv.n);
          if (!xo || !isDict(xo.value) || pdf.name(xo.value.v.Subtype) !== 'Form') break;
          seen.add(xv.n);
          const body = await pdf.stream(xv.n);
          if (body) {
            const sub = xo.value.v.Resources ? await resourcesCtx(pdf, xo.value.v.Resources, fontCache) : ctx;
            await runContent(pdf, body, sub, text, fontCache, seen, depth + 1, stats);
          }
          break;
        }
        default: break;
      }
      continue;
    }
    operands.push(tok as PV);
    if (operands.length > 64) operands.shift();
  }
}

// ── pages ──

async function pageList(pdf: Pdf): Promise<{ page: Record<string, PV>; res: PV | undefined }[]> {
  const pages: { page: Record<string, PV>; res: PV | undefined }[] = [];
  let root: PV | undefined;
  for (const e of pdf.objs.values()) {
    if (isDict(e.value) && pdf.name(e.value.v.Type) === 'Catalog') { root = e.value.v.Pages; break; }
  }
  const seen = new Set<unknown>();
  const visit = (node: PV | undefined, inherited: PV | undefined) => {
    const d = pdf.dict(node);
    if (!d || seen.has(d) || pages.length > 5000) return;
    seen.add(d);
    const res = d.Resources ?? inherited;
    const kids = pdf.array(d.Kids);
    if (kids && pdf.name(d.Type) !== 'Page') for (const k of kids) visit(k, res);
    else pages.push({ page: d, res });
  };
  if (root) visit(root, undefined);
  if (!pages.length) {
    for (const e of pdf.objs.values()) if (isDict(e.value) && pdf.name(e.value.v.Type) === 'Page') pages.push({ page: e.value.v, res: e.value.v.Resources });
  }
  return pages;
}

async function expandObjectStreams(pdf: Pdf) {
  for (const [n, e] of [...pdf.objs]) {
    if (!isDict(e.value) || !e.stream || pdf.name(e.value.v.Type) !== 'ObjStm') continue;
    const body = await pdf.stream(n);
    const count = pdf.num(e.value.v.N) ?? 0;
    const first = pdf.num(e.value.v.First) ?? 0;
    if (!body) continue;
    const head = new Lexer(body);
    const items: [number, number][] = [];
    for (let i = 0; i < count; i++) {
      const num = head.next(false);
      const off = head.next(false);
      if (typeof num !== 'number' || typeof off !== 'number') break;
      items.push([num, off]);
    }
    for (const [num, off] of items) {
      if (pdf.objs.has(num)) continue;
      const v = new Lexer(body, first + off).next(true);
      if (v !== undefined && !(typeof v === 'object' && v !== null && 'op' in v)) pdf.objs.set(num, { value: v as PV, gen: 0 });
    }
  }
}

export interface PdfResult {
  text: string;
  pages: number;
  /** why there is no (usable) text */
  reason?: 'encrypted' | 'no text' | 'unreadable fonts' | 'damaged';
}

const MAX_CHARS = 1_500_000;

/** Text of a PDF. Never throws; a file that cannot be read says why in `reason`. */
export async function extractPdf(buf: Buffer, opts: { maxMs?: number } = {}): Promise<PdfResult> {
  const pdf = new Pdf(buf, Date.now() + (opts.maxMs ?? 15000));
  if (!pdf.s.includes('%PDF')) return { text: '', pages: 0, reason: 'damaged' };
  try {
    pdf.scan();
    const crypt = openCrypt(pdf);
    if (crypt === 'locked' || crypt === 'unsupported') return { text: '', pages: 0, reason: 'encrypted' };
    pdf.crypt = crypt;
    await expandObjectStreams(pdf);
    if (!pdf.objs.size) return { text: '', pages: 0, reason: 'damaged' };
    const fontCache = new Map<number | PV, Font>();
    const text = new Text(MAX_CHARS);
    const stats = { unreadable: false };
    const pages = await pageList(pdf);
    for (const { page, res } of pages) {
      if (text.full || pdf.expired()) break;
      const ctx = await resourcesCtx(pdf, res, fontCache);
      const c = pdf.get(page.Contents);
      const refs = Array.isArray(c) ? c : [page.Contents];
      let body = '';
      for (const r of refs) if (isRef(r)) body += ((await pdf.stream(r.n)) ?? '') + '\n';
      await runContent(pdf, body, ctx, text, fontCache, new Set(), 0, stats);
      text.add('\n\n');
    }
    if (!pages.length) {
      const ctx: Ctx = { fonts: new Map(), xobjects: {}, res: {} };
      for (const [n, e] of pdf.objs) {
        if (text.full || pdf.expired()) break;
        if (!e.stream || !isDict(e.value) || e.value.v.Subtype || e.value.v.Type) continue;
        const body = await pdf.stream(n);
        if (body && /\bBT\b/.test(body)) await runContent(pdf, body, ctx, text, fontCache, new Set(), 0, stats);
      }
    }
    const out = tidy(text.out.join(''));
    const letters = (out.match(/\p{L}/gu) ?? []).length;
    if (letters < 20) return { text: '', pages: pages.length, reason: stats.unreadable ? 'unreadable fonts' : 'no text' };
    const printable = (out.match(/[^\p{C}\s]/gu) ?? []).length;
    if (printable / Math.max(1, out.replace(/\s/g, '').length) < 0.85) return { text: '', pages: pages.length, reason: 'unreadable fonts' };
    return { text: out, pages: pages.length };
  } catch {
    return { text: '', pages: 0, reason: 'damaged' };
  }
}

function tidy(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ── encryption: the standard handler with the empty user password (owner-password-only files, the usual case) ──

const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const md5 = (...parts: Buffer[]) => { const h = createHash('md5'); for (const p of parts) h.update(p); return h.digest(); };

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255; j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

class Crypt {
  key: Buffer;
  aes: boolean;
  constructor(key: Buffer, aes: boolean) { this.key = key; this.aes = aes; }
  decrypt(data: Buffer, num: number, gen: number): Buffer {
    const ext = Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255]);
    const k = md5(this.key, ext, this.aes ? Buffer.from('sAlT') : Buffer.alloc(0)).subarray(0, Math.min(this.key.length + 5, 16));
    if (!this.aes) return rc4(k, data);
    if (data.length < 32) return Buffer.alloc(0);
    try {
      const d = createDecipheriv('aes-128-cbc', k, data.subarray(0, 16));
      d.setAutoPadding(false);
      const out = Buffer.concat([d.update(data.subarray(16, 16 + ((data.length - 16) & ~15))), d.final()]);
      const pad = out[out.length - 1];
      return pad >= 1 && pad <= 16 ? out.subarray(0, out.length - pad) : out;
    } catch { return Buffer.alloc(0); }
  }
}

/** Key for a file the empty password opens; 'locked' when it does not, 'unsupported' for AES-256. */
function openCrypt(pdf: Pdf): Crypt | 'locked' | 'unsupported' | undefined {
  const m = /\/Encrypt\s+(\d+)\s+\d+\s+R/.exec(pdf.s);
  let enc: Record<string, PV> | undefined;
  if (m) enc = pdf.dict({ k: 'ref', n: Number(m[1]) });
  else {
    const i = pdf.s.lastIndexOf('/Encrypt');
    if (i >= 0) { const v = new Lexer(pdf.s, i + 8).next(true); if (isDict(v)) enc = v.v; }
  }
  if (!enc) return /\/Encrypt\b/.test(pdf.s) ? 'unsupported' : undefined;
  if (pdf.name(enc.Filter) !== 'Standard') return 'unsupported';
  const V = pdf.num(enc.V) ?? 0;
  const R = pdf.num(enc.R) ?? 2;
  if (V >= 5 || R >= 5) return 'unsupported';
  let aes = false;
  if (V === 4) {
    const stmf = pdf.name(enc.StmF) ?? 'Identity';
    if (stmf === 'Identity') return undefined;
    const cfm = pdf.name(pdf.dict(pdf.dict(enc.CF)?.[stmf])?.CFM);
    if (cfm === 'AESV2') aes = true; else if (cfm !== 'V2') return 'unsupported';
  }
  const O = pdf.get(enc.O), U = pdf.get(enc.U);
  if (typeof O !== 'string' || typeof U !== 'string') return 'unsupported';
  const idm = /\/ID\s*\[\s*<([0-9a-fA-F]*)>/.exec(pdf.s.slice(Math.max(0, pdf.s.lastIndexOf('/ID') - 4)));
  const id0 = Buffer.from(idm?.[1] ?? '', 'hex');
  const n = R === 2 ? 5 : Math.min(16, Math.max(5, (pdf.num(enc.Length) ?? 40) / 8));
  const p = Buffer.alloc(4);
  p.writeInt32LE((pdf.num(enc.P) ?? 0) | 0);
  const meta = pdf.get(enc.EncryptMetadata) !== false;
  let h = md5(PAD, Buffer.from(O, 'latin1').subarray(0, 32), p, id0, R >= 4 && !meta ? Buffer.from([255, 255, 255, 255]) : Buffer.alloc(0));
  if (R >= 3) for (let i = 0; i < 50; i++) h = md5(h.subarray(0, n));
  const key = Buffer.from(h.subarray(0, n));
  const u = Buffer.from(U, 'latin1');
  let ok: boolean;
  if (R === 2) ok = rc4(key, PAD).equals(u.subarray(0, 32));
  else {
    let x = rc4(key, md5(PAD, id0));
    for (let i = 1; i <= 19; i++) x = rc4(Buffer.from(key.map((b) => b ^ i)), x);
    ok = x.equals(u.subarray(0, 16));
  }
  return ok ? new Crypt(key, aes) : 'locked';
}
