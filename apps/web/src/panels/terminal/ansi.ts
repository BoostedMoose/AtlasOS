// What a program prints, as lines of coloured pieces: SGR sequences (ESC [ … m) become styles, every other escape code is
// dropped. A line a program writes again after a carriage return (progress) is shown as it stood last.

export type Colour = 'black' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white' | 'grey';
export interface Style { fg?: Colour; bg?: Colour; bold?: true; dim?: true; italic?: true; underline?: true; strike?: true; inverse?: true }
export interface Piece { text: string; style: Style }
export type Line = Piece[];

const EIGHT: Colour[] = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
const bright = (n: number): Colour => (n === 0 ? 'grey' : EIGHT[n]);

/** The nearest of the few colours the interface has. */
export function nearest(r: number, g: number, b: number): Colour {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max < 50) return 'black';
  if (max - min < 40) return max < 170 ? 'grey' : 'white';
  const d = max - min;
  const hue = 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  return hue < 25 || hue >= 340 ? 'red' : hue < 75 ? 'yellow' : hue < 160 ? 'green' : hue < 200 ? 'cyan' : hue < 265 ? 'blue' : 'magenta';
}

function of256(n: number): Colour {
  if (n < 8) return EIGHT[n];
  if (n < 16) return bright(n - 8);
  if (n >= 232) { const v = 8 + (n - 232) * 10; return nearest(v, v, v); }
  const part = (x: number) => (x ? 55 + x * 40 : 0), c = n - 16;
  return nearest(part(Math.floor(c / 36)), part(Math.floor(c / 6) % 6), part(c % 6));
}

/** The style after one SGR sequence. */
export function sgr(before: Style, codes: string): Style {
  let s: Style = { ...before };
  const n = codes.split(/[;:]/).map((x) => Number(x || 0));
  for (let i = 0; i < n.length; i++) {
    const c = n[i];
    if (c === 0) s = {};
    else if (c === 1) s.bold = true;
    else if (c === 2) s.dim = true;
    else if (c === 3) s.italic = true;
    else if (c === 4) s.underline = true;
    else if (c === 7) s.inverse = true;
    else if (c === 9) s.strike = true;
    else if (c === 22) { delete s.bold; delete s.dim; }
    else if (c === 23) delete s.italic;
    else if (c === 24) delete s.underline;
    else if (c === 27) delete s.inverse;
    else if (c === 29) delete s.strike;
    else if (c >= 30 && c <= 37) s.fg = EIGHT[c - 30];
    else if (c === 39) delete s.fg;
    else if (c >= 40 && c <= 47) s.bg = EIGHT[c - 40];
    else if (c === 49) delete s.bg;
    else if (c >= 90 && c <= 97) s.fg = bright(c - 90);
    else if (c >= 100 && c <= 107) s.bg = bright(c - 100);
    else if (c === 38 || c === 48) {
      let colour: Colour | undefined;
      if (n[i + 1] === 5) { colour = of256(n[i + 2] ?? 0); i += 2; } else if (n[i + 1] === 2) { colour = nearest(n[i + 2] ?? 0, n[i + 3] ?? 0, n[i + 4] ?? 0); i += 4; }
      if (colour) s[c === 38 ? 'fg' : 'bg'] = colour;
    }
  }
  return s;
}

// one escape sequence, a control character, or plain text. The last alternatives take a sequence that is cut off at the end.
// eslint-disable-next-line no-control-regex
const TOKEN = /\x1b\[([0-9;:<=>?]*)[ -/]*([@-~])|\x1b[\]PX^_][\s\S]*?(?:\x07|\x1b\\)|\x1b[ -/]+[0-~]|\x1b[0-Z\\^-~]|\x1b\[?[0-9;:<=>? -/]*$|\x1b[\]PX^_][^\x07]*$|\x1b|\r+\n|\r|\n|\x08|[\x00-\x07\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]|[^\x00-\x08\x0a-\x1f\x7f]+/g;

const isSame = (a: Style, b: Style) => { const k = Object.keys(a) as (keyof Style)[]; return k.length === Object.keys(b).length && k.every((x) => a[x] === b[x]); };

export function parseAnsi(text: string): Line[] {
  const lines: Line[] = [[]];
  let style: Style = {}, again = false;
  for (const m of text.matchAll(TOKEN)) {
    const t = m[0];
    if (m[2] === 'm') { if (!/^[<=>?]/.test(m[1])) style = sgr(style, m[1]); continue; }
    if (t[0] === '\x1b') continue;
    if (t.endsWith('\n')) { lines.push([]); again = false; continue; }
    if (t === '\r') { again = true; continue; }
    const line = lines[lines.length - 1];
    if (t === '\x08') { const last = line[line.length - 1]; if (last) { last.text = last.text.slice(0, -1); if (!last.text) line.pop(); } continue; }
    if (t < ' ' && t !== '\t' && t.length === 1 || t === '\x7f') continue;
    if (again) { line.length = 0; again = false; }
    const last = line[line.length - 1];
    if (last && isSame(last.style, style)) last.text += t; else line.push({ text: t, style });
  }
  // the line break at the end begins no line of its own
  if (lines.length > 1 && !lines[lines.length - 1].length) lines.pop();
  return lines;
}

/** The text as one would read it, for copying and for the summaries. */
export const plain = (text: string) => parseAnsi(text).map((l) => l.map((p) => p.text).join('')).join('\n');

export const classOf = (s: Style): string | undefined => [
  s.fg && `f-${s.fg}`, s.bg && `b-${s.bg}`, s.bold && 'bold', s.dim && 'dim', s.italic && 'ital', s.underline && 'under', s.strike && 'strike', s.inverse && 'inv',
].filter(Boolean).join(' ') || undefined;
