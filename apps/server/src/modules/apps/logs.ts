// App output goes straight from the process into a file (so it keeps being written while the server is down).
// Rotation copies the file to <name>.1.log and truncates it; the app writes in append mode and simply carries on.
import { closeSync, copyFileSync, existsSync, openSync, readSync, statSync, truncateSync, appendFileSync, fstatSync } from 'node:fs';

export const LOG_MAX_BYTES = 2 * 1024 * 1024;

export const previousLog = (file: string) => file.replace(/\.log$/, '') + '.1.log';

/** Rotate when the file is larger than max. Returns true when it rotated. */
export function rotateIfBig(file: string, max = LOG_MAX_BYTES): boolean {
  try {
    if (!existsSync(file) || statSync(file).size <= max) return false;
    copyFileSync(file, previousLog(file));
    truncateSync(file, 0);
    return true;
  } catch {
    return false;
  }
}

export function appendLine(file: string, line: string) {
  try { appendFileSync(file, line.endsWith('\n') ? line : line + '\n'); } catch { /* logging is best effort */ }
}

/** Last bytes of a file as text (from a line start). */
function tailText(file: string, maxBytes: number): string {
  if (!existsSync(file)) return '';
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    let text = buf.toString('utf8');
    if (len < size) text = text.slice(text.indexOf('\n') + 1);
    return text;
  } finally {
    closeSync(fd);
  }
}

/** Last n lines of output, reaching into the rotated file when the current one is short. */
export function tailLines(file: string, n = 200): string[] {
  const clean = (t: string) => t.replace(/\r/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n');
  let lines = clean(tailText(file, Math.max(64 * 1024, n * 400)));
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (lines.length < n) {
    const prev = clean(tailText(previousLog(file), Math.max(64 * 1024, n * 400)));
    if (prev.length && prev[prev.length - 1] === '') prev.pop();
    lines = [...prev, ...lines];
  }
  return lines.slice(-n);
}
