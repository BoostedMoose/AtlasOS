// Command lines as the owner types them in Settings. Split into argv where that is safe; anything that
// needs a shell (pipes, redirection, variables, globs, chained commands) is left to the shell.

const POSIX_SHELL = /[|&;<>()$`*?[\]~{}!#\n]/;
const WIN_SHELL = /[|&<>^%\n]/;

/**
 * Split a command line into arguments. Returns null when the line uses shell syntax outside quotes,
 * so the caller runs it through the shell instead.
 * Windows: quotes group, `\"` is a literal quote, backslashes are path separators.
 * POSIX: single quotes are literal, double quotes allow `\"` `\\` `\$` `\``, a backslash outside quotes escapes the next character.
 */
export function splitCommand(line: string, platform: NodeJS.Platform = process.platform): string[] | null {
  const win = platform === 'win32';
  const args: string[] = [];
  let cur = '';
  let started = false;
  let quote: '"' | "'" | null = null;
  const s = line.trim();
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote === '"') {
      if (ch === '\\' && (win ? s[i + 1] === '"' : '"\\$`'.includes(s[i + 1] ?? ''))) { cur += s[++i]; continue; }
      if (ch === '"') { quote = null; continue; }
      cur += ch;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") { quote = null; continue; }
      cur += ch;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      if (started) { args.push(cur); cur = ''; started = false; }
      continue;
    }
    started = true;
    if (ch === '"') { quote = '"'; continue; }
    if (ch === "'" && !win) { quote = "'"; continue; }
    if (win) {
      if (ch === '\\' && s[i + 1] === '"') { cur += '"'; i++; continue; }
      if (WIN_SHELL.test(ch)) return null;
    } else {
      if (ch === '\\') { if (i + 1 < s.length) cur += s[++i]; continue; }
      if (POSIX_SHELL.test(ch)) return null;
    }
    cur += ch;
  }
  if (quote) return null;
  if (started) args.push(cur);
  if (!args.length) return null;
  // VAR=value prefix is shell syntax
  if (!win && /^[A-Za-z_][A-Za-z0-9_]*=/.test(args[0])) return null;
  return args;
}

/** Value of a `--name value` or `--name=value` option, if present. */
export function optionValue(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) return args[i + 1];
    if (args[i].startsWith(name + '=')) return args[i].slice(name.length + 1);
  }
  return undefined;
}
