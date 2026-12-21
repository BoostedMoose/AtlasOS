// What the index leaves out: build and dependency folders, and whatever .gitignore files say.
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ignore from 'ignore';
import { isInside } from './guard.ts';
import type { Ignore } from 'ignore';

/** Folders that are never indexed, wherever they appear. */
export const SKIPPED_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'target', '.venv', 'venv', '__pycache__',
  '.next', '.nuxt', '.cache', '.gradle', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox',
  '.parcel-cache', '.turbo', 'bower_components', '.terraform', '$recycle.bin', 'system volume information',
]);

const posix = (p: string) => (sep === '/' ? p : p.split(sep).join('/'));

export class IgnoreMatcher {
  private root: string;
  private read: (file: string) => string | undefined;
  private rules = new Map<string, Ignore | null>();
  private excluded: string[];

  /** `read` returns the text of a file or undefined; tests replace it. `excluded`: folders that are never indexed (AtlasOS's own data). */
  constructor(root: string, read: (file: string) => string | undefined = defaultRead, excluded: string[] = []) {
    this.root = root;
    this.excluded = excluded;
    this.read = read;
  }

  /** Hand over the .gitignore of a folder that was just listed (null: there is none) so it is not read again. */
  seed(dir: string, text: string | null) {
    this.rules.set(dir, text === null ? null : ignore().add(text));
  }

  invalidate(dir: string) {
    this.rules.delete(dir);
  }

  private rulesOf(dir: string): Ignore | null {
    let r = this.rules.get(dir);
    if (r === undefined) {
      const text = this.read(join(dir, '.gitignore'));
      r = text === undefined ? null : ignore().add(text);
      this.rules.set(dir, r);
    }
    return r;
  }

  /** `abs` lies below the root. `isDir`: the entry is a folder. Ancestors are checked too, so a watcher event deep in an ignored folder is ignored. */
  ignores(abs: string, isDir: boolean): boolean {
    const rel = relative(this.root, abs);
    if (!rel || rel.startsWith('..')) return false;
    if (this.excluded.some((x) => isInside(x, abs))) return true;
    const parts = rel.split(sep);
    let dir = this.root;
    for (let i = 0; i < parts.length; i++) {
      const last = i === parts.length - 1;
      const entryIsDir = last ? isDir : true;
      if (entryIsDir && SKIPPED_DIRS.has(parts[i].toLowerCase())) return true;
      const entry = join(dir, parts[i]);
      // every .gitignore from the root down to this entry's folder speaks, the deepest last
      let state = false;
      let base = this.root;
      for (let j = 0; j <= i; j++) {
        const rules = this.rulesOf(base);
        if (rules) {
          const t = rules.test(posix(relative(base, entry)) + (entryIsDir ? '/' : ''));
          if (t.ignored) state = true;
          else if (t.unignored) state = false;
        }
        if (j < i) base = join(base, parts[j]);
      }
      if (state) return true;
      dir = entry;
    }
    return false;
  }
}

function defaultRead(file: string): string | undefined {
  try { return readFileSync(file, 'utf8'); } catch { return undefined; }
}
