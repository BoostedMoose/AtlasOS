// Content search in code. ripgrep from @vscode/ripgrep when its binary is present; otherwise a built-in
// search with the same ignore rules, slower but with the same answer.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { IgnoreMatcher } from './ignore.ts';
import { walk } from './walker.ts';

export interface GrepHit { path: string; line: number; text: string }
export interface GrepOptions {
  query: string; path: string; limit?: number; regex?: boolean;
  /** files whose hits are left out (e.g. a nested place the caller may not look into) */
  skip?: (file: string) => boolean;
}

const MAX_LINE = 300;
const MAX_FILE = 2 * 1024 * 1024;
const TIME_LIMIT_MS = 20000;

let rgPromise: Promise<string | undefined> | undefined;
export function ripgrepPath(): Promise<string | undefined> {
  rgPromise ??= import('@vscode/ripgrep')
    .then((m: { rgPath: string }) => (existsSync(m.rgPath) ? m.rgPath : undefined))
    .catch(() => undefined);
  return rgPromise;
}

const clip = (s: string) => {
  const t = s.replace(/\r?\n$/, '');
  return t.length > MAX_LINE ? t.slice(0, MAX_LINE) + '…' : t;
};

export async function grep(opts: GrepOptions): Promise<{ hits: GrepHit[]; engine: 'ripgrep' | 'built-in'; truncated: boolean }> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const rg = await ripgrepPath();
  if (rg) return { ...(await viaRipgrep(rg, opts, limit)), engine: 'ripgrep' };
  return { ...(await builtIn(opts, limit)), engine: 'built-in' };
}

function viaRipgrep(rg: string, opts: GrepOptions, limit: number): Promise<{ hits: GrepHit[]; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const args = ['--json', '--smart-case', '--max-filesize', '2M', '--max-columns', String(MAX_LINE), '--max-count', '50'];
    if (!opts.regex) args.push('--fixed-strings');
    args.push('-e', opts.query, '--', opts.path);
    const child = spawn(rg, args, { windowsHide: true });
    const hits: GrepHit[] = [];
    let buf = '';
    let err = '';
    let truncated = false;
    const timer = setTimeout(() => { truncated = true; child.kill(); }, TIME_LIMIT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.type === 'match' && hits.length < limit && !opts.skip?.(ev.data.path.text ?? '')) {
            hits.push({ path: ev.data.path.text ?? '', line: ev.data.line_number, text: clip(ev.data.lines.text ?? '') });
            if (hits.length >= limit) { truncated = true; child.kill(); }
          }
        } catch { /* partial or unknown line */ }
      }
    });
    child.stderr.on('data', (c: Buffer) => { err += c.toString(); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 2 && !hits.length && !truncated) return reject(new Error(err.trim().split('\n')[0] || 'The search pattern is not valid.'));
      resolve({ hits, truncated });
    });
  });
}

async function looksText(file: string, size: number): Promise<string | undefined> {
  if (size > MAX_FILE) return undefined;
  const fh = await open(file, 'r').catch(() => undefined);
  if (!fh) return undefined;
  try {
    const buf = Buffer.alloc(size);
    const { bytesRead } = await fh.read(buf, 0, size, 0);
    const head = buf.subarray(0, Math.min(bytesRead, 4096));
    if (head.includes(0)) return undefined;
    return buf.toString('utf8', 0, bytesRead);
  } finally {
    await fh.close();
  }
}

async function builtIn(opts: GrepOptions, limit: number): Promise<{ hits: GrepHit[]; truncated: boolean }> {
  let test: (line: string) => boolean;
  if (opts.regex) {
    let re: RegExp;
    try { re = new RegExp(opts.query, opts.query === opts.query.toLowerCase() ? 'i' : ''); } catch { throw new Error('The search pattern is not a valid regular expression.'); }
    test = (l) => re.test(l);
  } else {
    const smart = opts.query === opts.query.toLowerCase();
    test = smart ? (l) => l.toLowerCase().includes(opts.query) : (l) => l.includes(opts.query);
  }
  const st = await stat(opts.path);
  const files: { path: string; size: number }[] = [];
  if (st.isFile()) {
    files.push({ path: opts.path, size: st.size });
  } else {
    await walk({
      root: opts.path, matcher: new IgnoreMatcher(opts.path), dirs: 4, stats: 16,
      onBatch: (batch) => { for (const e of batch) if (!e.dir && e.size <= MAX_FILE && files.length < 300000 && !opts.skip?.(e.path)) files.push({ path: e.path, size: e.size }); },
    });
  }
  const hits: GrepHit[] = [];
  const deadline = Date.now() + TIME_LIMIT_MS;
  let truncated = false;
  for (let i = 0; i < files.length && !truncated; i += 8) {
    const texts = await Promise.all(files.slice(i, i + 8).map((f) => looksText(f.path, f.size).catch(() => undefined)));
    texts.forEach((text, k) => {
      if (text === undefined || truncated) return;
      const lines = text.split('\n');
      let perFile = 0;
      for (let n = 0; n < lines.length; n++) {
        if (!test(lines[n])) continue;
        hits.push({ path: files[i + k].path, line: n + 1, text: clip(lines[n]) });
        if (hits.length >= limit) { truncated = true; return; }
        if (++perFile >= 50) break;
      }
    });
    if (Date.now() > deadline) truncated = true;
  }
  return { hits, truncated };
}
