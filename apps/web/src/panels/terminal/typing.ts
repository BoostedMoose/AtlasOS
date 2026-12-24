// Helpers for the command line: finishing a name with Tab, going back through earlier commands, folder names in commands.
import type { ShellId } from '@atlas/protocol';

export interface Entry { name: string; dir: boolean }

/** The word the cursor stands behind: where it begins, what it says without its quote, and the quote. */
export function wordAt(text: string, caret: number): { start: number; word: string; quote: '' | '"' | "'" } {
  let start = 0, quote: '' | '"' | "'" = '';
  for (let i = 0; i < caret; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c; else if (/[\s;|&(<>=]/.test(c)) start = i + 1;
  }
  return { start, word: text.slice(start, caret).replace(/["']/g, ''), quote };
}

/** "src/pa" → the folder to look into and the beginning of the name */
export function partsOf(word: string): { folder: string; name: string } {
  const i = Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\'));
  return { folder: word.slice(0, i + 1), name: word.slice(i + 1) };
}

const common = (names: string[], caseless: boolean) => {
  let p = names[0] ?? '';
  for (const n of names) while (!(caseless ? n.toLowerCase().startsWith(p.toLowerCase()) : n.startsWith(p))) p = p.slice(0, -1);
  return p;
};

/** The command line after Tab, and the names that are still possible when there are several. */
export function complete(text: string, caret: number, entries: Entry[], caseless: boolean): { text: string; caret: number; choices: Entry[] } {
  const { start, word, quote } = wordAt(text, caret);
  const { folder, name } = partsOf(word);
  const fits = entries.filter((e) => (caseless ? e.name.toLowerCase().startsWith(name.toLowerCase()) : e.name.startsWith(name)) && (name.startsWith('.') || !e.name.startsWith('.')));
  if (!fits.length) return { text, caret, choices: [] };
  const only = fits.length === 1 ? fits[0] : undefined;
  const done = folder + (only ? only.name + (only.dir ? (folder.includes('\\') ? '\\' : '/') : '') : common(fits.map((e) => e.name), caseless));
  const q = quote || (/[\s'&()$;]/.test(done) ? '"' : '');
  // a folder stays open for what is in it
  const put = q + done + (q && only && !only.dir ? q : '') + (only && !only.dir ? ' ' : '');
  return { text: text.slice(0, start) + put + text.slice(caret), caret: start + put.length, choices: only ? [] : fits };
}

/** Earlier commands, newest first, each once. */
export function earlier(commands: { command: string }[]): string[] {
  return [...new Set(commands.map((c) => c.command).reverse())];
}

/** A folder name as one word of a command. */
export const quoted = (path: string, shell: ShellId) => (shell === 'powershell' ? `'${path.replaceAll("'", "''")}'` : `'${path.replaceAll("'", `'\\''`)}'`);

/** The command that runs a task in its folder, wherever the terminal stands. */
export function inFolder(command: string, folder: string, cwd: string, shell: ShellId): string {
  const same = (a: string) => a.replaceAll('\\', '/').replace(/\/+$/, '');
  if (same(folder) === same(cwd)) return command;
  return shell === 'powershell' ? `Set-Location -LiteralPath ${quoted(folder, shell)}; ${command}` : `cd ${quoted(folder, shell)} && ${command}`;
}
