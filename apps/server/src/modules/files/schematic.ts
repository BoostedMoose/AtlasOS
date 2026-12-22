// KiCad schematics as a picture: KiCad's own command line tool (kicad-cli) draws the sheet, so it looks like in KiCad.
// It works on a copy: KiCad leaves files of its own beside what it opens, and a place may be read-only.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path';

export class SchematicError extends Error {}

const TIMEOUT_MS = 60_000;
/** drawings kept; the ones not looked at for longest go first */
const KEEP = 40;
const MAX_SHEETS = 200;

/** Where KiCad puts its tool: on Windows below the programs or right on a drive ("KiCad\10.0", "KiCad 8.0"), else on the PATH. */
export async function findKicad(drives: string[]): Promise<string | undefined> {
  if (process.platform !== 'win32') {
    const mac = '/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli';
    return [...(process.env.PATH ?? '').split(':').filter(Boolean).map((d) => join(d, 'kicad-cli')), mac].find((p) => existsSync(p));
  }
  const tops = [process.env.ProgramFiles ?? 'C:\\Program Files', join(process.env.LOCALAPPDATA ?? 'C:\\', 'Programs'), ...drives.filter((d) => /^[A-Za-z]:/.test(d)).map((d) => `${d.slice(0, 2)}\\`)];
  const found: { exe: string; version: string }[] = [];
  const look = (dir: string, name: string) => {
    const exe = join(dir, 'bin', 'kicad-cli.exe');
    if (existsSync(exe)) found.push({ exe, version: /\d+(\.\d+)*/.exec(name)?.[0] ?? '0' });
  };
  for (const top of tops) {
    for (const d of await readdir(top).catch(() => [])) {
      if (!/^kicad\b/i.test(d)) continue;
      look(join(top, d), d);
      for (const v of await readdir(join(top, d)).catch(() => [])) if (/^\d/.test(v)) look(join(top, d, v), v);
    }
  }
  // the newest one reads the files of all the others
  return found.sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))[0]?.exe;
}

/** Files of the sheets inside a schematic, as they are written there. */
export const sheetFiles = (text: string): string[] => [...new Set([...text.matchAll(/\(property\s+"Sheet ?file"\s+"((?:[^"\\]|\\.)+)"/gi)].map((m) => m[1].replace(/\\(.)/g, '$1')))];

/** KiCad writes every stroke of every letter as an element of its own, some 50,000 on a full sheet, which takes a browser
 *  long to draw. Single strokes that follow each other become one element; the invisible copy of the texts goes. */
export const lighten = (svg: string): string => svg
  .replace(/<text\b[^>]*\bopacity="0"[^>]*>[^<]*<\/text>\s*/g, '')
  .replace(/<desc>[^<]*<\/desc>\s*/g, '')
  .replace(/(?:<path d="M[-\d. ]+\s+L[-\d. ]+\s*"\s*\/>\s*){2,}/g, (run) => `<path d="${[...run.matchAll(/d="([^"]+)"/g)].map((m) => m[1].trim().replace(/\s+/g, ' ')).join('')}" />\n`);

/** The schematic and the sheets below it into `to`; sheets that lie above its folder are left out. */
async function copySheets(file: string, to: string): Promise<string> {
  const base = dirname(file);
  const done = new Set<string>();
  const next = [file];
  while (next.length && done.size < MAX_SHEETS) {
    const at = next.pop()!;
    const rel = relative(base, at);
    if (done.has(rel) || rel.startsWith('..') || isAbsolute(rel)) continue;
    done.add(rel);
    const text = await readFile(at, 'utf8').catch(() => undefined);
    if (text === undefined) continue; // a sheet that is missing is KiCad's to tell
    await mkdir(dirname(join(to, rel)), { recursive: true });
    await copyFile(at, join(to, rel));
    for (const s of sheetFiles(text)) if (/\.kicad_sch$/i.test(s)) next.push(join(dirname(at), s));
  }
  // page frame and text variables come from the project
  for (const e of await readdir(base).catch(() => [])) if (/\.(kicad_pro|kicad_wks)$/i.test(e)) await copyFile(join(base, e), join(to, e)).catch(() => undefined);
  return join(to, basename(file));
}

const run = (exe: string, args: string[]) => new Promise<void>((ok, fail) => {
  execFile(exe, args, { timeout: TIMEOUT_MS, windowsHide: true }, (e, out, err) => {
    if (!e) return ok();
    const said = `${err}\n${out}`.trim().split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' ');
    fail(new SchematicError(e.killed ? 'KiCad took too long to draw this schematic.' : `KiCad could not draw this schematic${said ? `: ${said}` : '.'}`));
  });
});

export class Schematics {
  private dir: string;
  private drives: () => string[];
  private tool: Promise<string | undefined> | undefined;
  private running = new Map<string, Promise<string>>();

  constructor(dir: string, drives: () => string[]) {
    this.dir = dir;
    this.drives = drives;
  }

  /** The drawing of the first page of `file` as an SVG file; its name changes when the schematic does. */
  async draw(file: string): Promise<string> {
    const st = await stat(file);
    const exe = await (this.tool ??= findKicad(this.drives()));
    if (!exe) {
      this.tool = undefined; // installed later, found then
      throw new SchematicError('KiCad was not found on this computer. AtlasOS needs its program kicad-cli (KiCad 7 or newer) to draw schematics.');
    }
    const key = createHash('sha256').update(['2', file, st.mtimeMs, st.size, exe].join('|')).digest('hex').slice(0, 24);
    const out = join(this.dir, `${key}.svg`);
    if (existsSync(out)) {
      const now = new Date();
      await utimes(out, now, now).catch(() => undefined);
      return out;
    }
    let job = this.running.get(key);
    if (!job) {
      job = this.make(exe, file, out).finally(() => this.running.delete(key));
      this.running.set(key, job);
    }
    return job;
  }

  private async make(exe: string, file: string, out: string): Promise<string> {
    const work = await mkdtemp(join(tmpdir(), 'atlas-kicad-'));
    try {
      const copy = await copySheets(file, join(work, 'in'));
      await mkdir(join(work, 'out'));
      await run(exe, ['sch', 'export', 'svg', '--pages', '1', '--no-background-color', '--output', join(work, 'out'), copy]);
      const made = (await readdir(join(work, 'out'))).filter((f) => extname(f).toLowerCase() === '.svg').sort((a, b) => a.length - b.length)[0];
      if (!made) throw new SchematicError('KiCad drew nothing for this schematic.');
      await mkdir(this.dir, { recursive: true });
      // written first, then put in place at once
      await writeFile(`${out}.part`, lighten(await readFile(join(work, 'out', made), 'utf8')));
      await rename(`${out}.part`, out);
      await this.tidy();
      return out;
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async tidy() {
    const all = await Promise.all((await readdir(this.dir)).filter((f) => f.endsWith('.svg')).map(async (f) => ({ f, at: (await stat(join(this.dir, f)).catch(() => undefined))?.mtimeMs ?? 0 })));
    for (const { f } of all.sort((a, b) => b.at - a.at).slice(KEEP)) await rm(join(this.dir, f), { force: true }).catch(() => undefined);
  }
}
