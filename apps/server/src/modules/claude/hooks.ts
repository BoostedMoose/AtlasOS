// AtlasOS's HTTP hook entries in Claude Code's user settings (~/.claude/settings.json).
// Format (Claude Code 2.1, see Settings.hooks in the Agent SDK types):
//   "hooks": { "<Event>": [ { "matcher"?: "...", "hooks": [ { "type": "http", "url": "...", "timeout"?: n, "headers"?: {...} } ] } ] }
// Our entries carry the header X-AtlasOS-Hook and point at /api/claude/hook, so removing takes out only them.
// Everything else in the file is left as it was; the file is backed up before every write.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const HOOK_PATH = '/api/claude/hook';
export const MARK_HEADER = 'X-AtlasOS-Hook';
/** events that tell the map whether a session works, waits or has ended */
export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Notification', 'Stop', 'SessionEnd'] as const;
const WITH_MATCHER = new Set(['PreToolUse']);
const KEEP_BACKUPS = 10;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export function isOurs(hook: unknown): boolean {
  if (!isObj(hook) || hook.type !== 'http') return false;
  const headers = isObj(hook.headers) ? hook.headers : {};
  return MARK_HEADER in headers || String(hook.url ?? '').includes(HOOK_PATH);
}

export function hookEntry(url: string) {
  return { type: 'http', url, timeout: 3, headers: { [MARK_HEADER]: '1' } };
}

/** A copy of the settings without our entries. Groups and events that held only ours disappear; nothing else changes. */
export function withoutOurs(settings: Obj): { settings: Obj; removed: number } {
  if (!isObj(settings.hooks)) return { settings, removed: 0 };
  let removed = 0;
  const hooks: Obj = {};
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) { hooks[event] = groups; continue; }
    const kept: unknown[] = [];
    let touched = false;
    for (const g of groups) {
      if (!isObj(g) || !Array.isArray(g.hooks) || !g.hooks.some(isOurs)) { kept.push(g); continue; }
      touched = true;
      const rest = g.hooks.filter((h) => !isOurs(h));
      removed += g.hooks.length - rest.length;
      if (rest.length) kept.push({ ...g, hooks: rest });
    }
    if (touched && kept.length === 0) continue;
    hooks[event] = touched ? kept : groups;
  }
  const out: Obj = { ...settings, hooks };
  if (Object.keys(hooks).length === 0) delete out.hooks;
  return { settings: out, removed };
}

/** A copy of the settings with our entries (replacing older ones, e.g. with another port). */
export function withOurs(settings: Obj, url: string): Obj {
  const base = withoutOurs(settings).settings;
  const hooks: Obj = isObj(base.hooks) ? { ...base.hooks } : {};
  for (const event of HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? [...(hooks[event] as unknown[])] : [];
    groups.push(WITH_MATCHER.has(event) ? { matcher: '*', hooks: [hookEntry(url)] } : { hooks: [hookEntry(url)] });
    hooks[event] = groups;
  }
  return { ...base, hooks };
}

/** Which of our events are present, and whether they point at the given url. */
export function inspect(settings: Obj, url: string): { installed: boolean; events: string[]; current: boolean; urls: string[] } {
  const events: string[] = [];
  const urls = new Set<string>();
  if (isObj(settings.hooks)) {
    for (const [event, groups] of Object.entries(settings.hooks)) {
      if (!Array.isArray(groups)) continue;
      for (const g of groups) {
        if (!isObj(g) || !Array.isArray(g.hooks)) continue;
        for (const h of g.hooks) if (isOurs(h)) { if (!events.includes(event)) events.push(event); urls.add(String((h as Obj).url)); }
      }
    }
  }
  const installed = HOOK_EVENTS.every((e) => events.includes(e));
  return { installed, events, current: installed && urls.size === 1 && urls.has(url), urls: [...urls] };
}

interface SettingsFile { data: Obj; exists: boolean; indent: string; newline: boolean; eol: string }

export function readSettings(file: string): SettingsFile {
  if (!existsSync(file)) return { data: {}, exists: false, indent: '  ', newline: true, eol: '\n' };
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  if (!text.trim()) return { data: {}, exists: true, indent: '  ', newline: true, eol: '\n' };
  let data: unknown;
  try { data = JSON.parse(text); } catch (e) {
    throw new Error(`${file} is not valid JSON (${(e as Error).message}). Fix the file by hand first; AtlasOS does not change a file it cannot read.`);
  }
  if (!isObj(data)) throw new Error(`${file} does not contain a JSON object; AtlasOS leaves it alone.`);
  const indent = /\n([ \t]+)\S/.exec(text)?.[1] ?? '  ';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return { data, exists: true, indent, newline: /\n$/.test(text), eol };
}

/** Copy the file into backupDir (keeps the last few), then replace it atomically. Returns the backup path. */
function write(file: string, before: SettingsFile, data: Obj, backupDir: string): string | undefined {
  let backup: string | undefined;
  if (before.exists) {
    mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backup = join(backupDir, `${basename(file)}.${stamp}.bak`);
    copyFileSync(file, backup);
    const old = readdirSync(backupDir).filter((n) => n.startsWith(basename(file) + '.') && n.endsWith('.bak')).sort();
    for (const n of old.slice(0, Math.max(0, old.length - KEEP_BACKUPS))) rmSync(join(backupDir, n), { force: true });
  }
  mkdirSync(dirname(file), { recursive: true });
  let text = JSON.stringify(data, null, before.indent);
  if (before.eol !== '\n') text = text.replace(/\n/g, before.eol);
  if (before.newline) text += before.eol;
  const tmp = `${file}.atlasos-tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
  return backup;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function install(file: string, url: string, backupDir: string): { changed: boolean; backup?: string } {
  const before = readSettings(file);
  const next = withOurs(before.data, url);
  if (before.exists && same(next, before.data)) return { changed: false };
  return { changed: true, backup: write(file, before, next, backupDir) };
}

export function remove(file: string, backupDir: string): { changed: boolean; removed: number; backup?: string } {
  if (!existsSync(file)) return { changed: false, removed: 0 };
  const before = readSettings(file);
  const { settings, removed } = withoutOurs(before.data);
  if (!removed) return { changed: false, removed: 0 };
  return { changed: true, removed, backup: write(file, before, settings, backupDir) };
}

export function status(file: string, url: string) {
  if (!existsSync(file)) return { installed: false, current: false, events: [] as string[], urls: [] as string[] };
  return inspect(readSettings(file).data, url);
}
