// Text budgets: tool output is cut to a size the 32k context can afford, keeping the head and the tail
// (a command's first lines say what ran, its last lines usually say what failed).

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

/**
 * Keep the start and the end of a text within maxChars, cut at line boundaries where possible.
 * headShare is the part of the budget given to the start.
 */
export function trimMiddle(text: string, maxChars: number, headShare = 0.4): string {
  if (text.length <= maxChars) return text;
  const marker = (lines: number, chars: number) => `\n[… ${lines} lines (${chars} characters) omitted …]\n`;
  const room = Math.max(0, maxChars - 60);
  let head = text.slice(0, Math.floor(room * headShare));
  let tail = text.slice(text.length - Math.floor(room * (1 - headShare)));
  const headCut = head.lastIndexOf('\n');
  if (headCut > head.length * 0.5) head = head.slice(0, headCut);
  const tailCut = tail.indexOf('\n');
  if (tailCut >= 0 && tailCut < tail.length * 0.5) tail = tail.slice(tailCut + 1);
  const omitted = text.slice(head.length, text.length - tail.length);
  const lines = omitted.split('\n').length - 1;
  return head + marker(lines, omitted.length) + tail;
}

/** Keep the start only (search results, listings), saying how much was left out. */
export function trimHead(text: string, maxChars: number, what = 'output'): string {
  if (text.length <= maxChars) return text;
  let head = text.slice(0, maxChars);
  const cut = head.lastIndexOf('\n');
  if (cut > maxChars * 0.5) head = head.slice(0, cut);
  const rest = text.slice(head.length);
  return `${head}\n[… ${rest.split('\n').length - 1} more lines of ${what} not shown]`;
}

/** Cut a single long line. */
export function clipLine(line: string, max = 400): string {
  return line.length <= max ? line : line.slice(0, max) + ` …[${line.length - max} more chars]`;
}

/** First line of a text, short: for logs and notes. */
export function firstLine(text: string, max = 120): string {
  const line = text.split('\n').find((l) => l.trim()) ?? '';
  return line.length > max ? line.slice(0, max) + '…' : line;
}
