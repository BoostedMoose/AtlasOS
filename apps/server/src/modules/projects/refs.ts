// What one file of a project points at: paths, repository URLs, packages and network endpoints.
// Pure functions over text; `relations.ts` turns the references into relations between known things.
import { dirname, isAbsolute, resolve } from 'node:path';
import { extOf } from './walk.ts';

export type RefKind = 'depends' | 'references' | 'submodule';

interface RefBase {
  /** file the reference was found in, relative to the project */
  file: string;
  line: number;
  /** the text that was matched, for the evidence */
  text: string;
}

export type Ref =
  | (RefBase & { type: 'path'; kind: RefKind; candidates: string[] })
  | (RefBase & { type: 'remote'; kind: RefKind; remote: string })
  | (RefBase & { type: 'package'; eco: Eco; name: string })
  | (RefBase & { type: 'endpoint'; mode: 'serves' | 'uses'; port: number; host?: string });

export type Eco = 'npm' | 'python' | 'cargo';

/** Names a project publishes itself under, so other projects can depend on it by name. */
export interface Identity {
  npm: string[];
  python: string[];
  cargo: string[];
}

export type Category = 'build' | 'config' | 'code' | 'doc';

const BUILD_NAMES = new Set([
  'package.json', 'pyproject.toml', 'setup.py', 'setup.cfg', 'pipfile', 'cmakelists.txt', 'cargo.toml', 'platformio.ini',
  'go.mod', 'go.work', 'makefile', 'gnumakefile', 'meson.build', 'build', 'build.bazel', 'workspace', 'build.gradle',
  'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'pom.xml', 'fp-lib-table', 'sym-lib-table', 'dockerfile',
  '.gitmodules', 'west.yml', 'idf_component.yml', 'library.json', 'library.properties', 'deno.json', 'pnpm-workspace.yaml',
  'lerna.json', 'composer.json', 'gemfile', 'mix.exs', 'pubspec.yaml', 'conanfile.txt', 'conanfile.py', 'vcpkg.json',
]);
const BUILD_EXT = new Set(['cmake', 'mk', 'csproj', 'fsproj', 'vcxproj', 'sln', 'props', 'targets', 'kicad_pro', 'kicad_sch', 'gradle', 'bzl']);
const BUILD_PATTERNS = [/^requirements.*\.txt$/, /^tsconfig.*\.json$/, /^(vite|webpack|rollup|esbuild|vitest|jest|astro|svelte|next|nuxt)\.config\.[cm]?[jt]s$/, /^docker-compose.*\.ya?ml$/, /^compose.*\.ya?ml$/, /^dockerfile\./];
const CONFIG_EXT = new Set(['json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'xml', 'service', 'properties', 'plist', 'code-workspace', 'mcp']);
const CODE_EXT = new Set([
  'ts', 'tsx', 'mts', 'cts', 'js', 'mjs', 'cjs', 'jsx', 'py', 'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh', 'ino', 'rs', 'go',
  'java', 'kt', 'kts', 'cs', 'swift', 'rb', 'php', 'lua', 'sh', 'bash', 'zsh', 'ps1', 'psm1', 'bat', 'cmd', 'vue', 'svelte',
  'dart', 'zig', 'nim', 'jl', 'r', 'ex', 'exs', 'scala', 'gd', 'html', 'htm',
]);
const DOC_EXT = new Set(['md', 'mdx', 'txt', 'rst', 'adoc', 'org']);
const FIXTURE_DIRS = /\/(?:fixtures?|__fixtures__|mocks?|__mocks__|testdata|test-data|__snapshots__|snapshots)\//;
const FIXTURE_NAMES = /(?:^|[._-])(?:test|tests|spec|fixture|fixtures|mock|mocks)\.[a-z0-9]+$|^test_.+\.py$|_test\.(?:go|py|c|cpp|rs)$/;
const SKIP_NAMES = [/^package-lock\.json$/, /^npm-shrinkwrap\.json$/, /^yarn\.lock$/, /^pnpm-lock\.yaml$/, /\.lock$/, /\.min\.[cm]?js$/, /\.map$/, /^\.env\.local$/];

/** Which files are read for references, and how they are weighed. null: not read. */
export function category(rel: string): Category | null {
  const name = rel.slice(rel.lastIndexOf('/') + 1).toLowerCase();
  if (SKIP_NAMES.some((r) => r.test(name))) return null;
  // tests and fixtures are full of example paths, URLs and ports that say nothing about the project
  if (FIXTURE_DIRS.test('/' + rel.toLowerCase()) || FIXTURE_NAMES.test(name)) return null;
  const ext = extOf(name);
  if (BUILD_NAMES.has(name) || BUILD_EXT.has(ext) || BUILD_PATTERNS.some((r) => r.test(name))) return 'build';
  if (name.startsWith('.env') || CONFIG_EXT.has(ext) || name === '.mcp.json') return 'config';
  if (CODE_EXT.has(ext)) return 'code';
  if (DOC_EXT.has(ext)) return 'doc';
  return null;
}

export const CATEGORY_ORDER: Category[] = ['build', 'config', 'code', 'doc'];

// ── repository URLs ──

/** `host/owner/repo` in lower case, or null if the URL does not name a repository. */
export function normalizeRemote(url: string): string | null {
  let u = url.trim().replace(/^git\+/, '');
  let m = /^(?:ssh:\/\/)?[\w.-]+@([\w.-]+)(?::\d+)?[:/](.+)$/.exec(u);
  if (!m) m = /^(?:https?|git|ssh):\/\/(?:[^@/]+@)?([\w.-]+)(?::\d+)?\/(.+)$/.exec(u);
  if (!m) m = /^(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)\/(.+)$/i.exec(u);
  if (!m) {
    const short = /^(github|gitlab|bitbucket):([\w.-]+\/[\w.-]+)$/.exec(u);
    if (!short) return null;
    m = ['', `${short[1]}.${short[1] === 'bitbucket' ? 'org' : 'com'}`, short[2]] as unknown as RegExpExecArray;
  }
  u = m[2].replace(/[#?].*$/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  const parts = u.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  return `${m[1]}/${parts[0]}/${parts[1].replace(/\.git$/i, '')}`.toLowerCase();
}

const URL_RE = /(?:git\+)?(?:https?:\/\/|ssh:\/\/|git:\/\/|git@)(?:[\w.-]+@)?[\w.-]+\.[a-z]{2,}(?::\d+)?[/:][\w.-]+\/[\w.-]+/gi;
const BARE_URL_RE = /(?<![\w./@-])(?:github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)\/[\w.-]+\/[\w.-]+/gi;

// ── paths ──

/** Variables that stand for the folder of the file or the project; removed so the rest reads as a relative path. */
const DIR_VARS = /\$\{(?:KIPRJMOD|CMAKE_CURRENT_SOURCE_DIR|CMAKE_CURRENT_LIST_DIR|CMAKE_SOURCE_DIR|PROJECT_SOURCE_DIR|workspaceFolder|workspaceRoot|PROJECT_DIR)\}[\\/]+|\$\(CURDIR\)[\\/]+|\$PSScriptRoot[\\/]+|%~dp0|(?:symlink|file):\/\/(?=\.)/g;
const REL_RE = /(?:^|[\s"'`(=,<>[{:|])((?:\.\.(?:\\\\|[\\/]))+[\w@.+-]+(?:(?:\\\\|[\\/])[\w@.+-]+)*)/g;
const WIN_RE = /(?:^|[\s"'`(=,<>[{|])([A-Za-z]:(?:\\\\|[\\/])(?:[\w@.+-]+(?:\\\\|[\\/])?)*)/g;
const POSIX_RE = /(?:^|[\s"'`(=,<>[{|])((?:~|\/(?:home|Users|mnt|media|srv|opt|data|workspace|var\/www))(?:\/[\w@.+-]+)+)/g;
const IMPORT_HINT = /\b(?:import|from|require|include|#include|use|mod|load|source|sys\.path|add_subdirectory|subdirs|path|uri|Sheetfile|Sheet file|lib_extra_dirs|lib_deps|ProjectReference|replace|members|workspaces|extends|references)\b/i;

const clean = (p: string) => p.replace(/\\\\/g, '\\').replace(/[.,:;]+$/, '');

// ── endpoints ──

const USES_RE = [
  /\b(?:https?|wss?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|[\w.-]+):(\d{2,5})\b/gi,
  /(?<![\w./:-])(localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})\b/gi,
];
const SERVES_RE = [
  /\b(?:port|listen|listen_port|http_port|server_port|web_port|app_port)\b["']?\s*[:=]\s*["']?(\d{2,5})\b/gi,
  /--port[=\s]+["']?(\d{2,5})\b/gi,
  /\.listen\(\s*(\d{2,5})\b/g,
  /\bPORT\b[^\n]{0,40}?(?:\|\||\?\?|:-|\bor\b|,)\s*["']?(\d{2,5})\b/g,
  /(?:^|\s)-p\s+["']?(\d{2,5}):\d{2,5}/g,
  /^\s*-\s*["']?(\d{2,5}):\d{2,5}["']?\s*$/g,
];

// ── per file ──

interface FileCtx {
  rel: string;
  /** absolute path of the project */
  root: string;
  category: Category;
}

const MAX_LINE = 4000;

export function extractRefs(rel: string, root: string, text: string): Ref[] {
  const cat = category(rel);
  if (!cat) return [];
  const ctx: FileCtx = { rel, root, category: cat };
  const out: Ref[] = [];
  const name = rel.slice(rel.lastIndexOf('/') + 1).toLowerCase();
  if (name === 'package.json') out.push(...packageJson(ctx, text));
  else if (name === 'pyproject.toml' || name === 'pipfile') out.push(...pythonToml(ctx, text));
  else if (/^requirements.*\.txt$/.test(name)) out.push(...requirementsTxt(ctx, text));
  else if (name === 'cargo.toml') out.push(...cargoToml(ctx, text));
  else if (name === '.gitmodules') out.push(...gitmodules(ctx, text));
  out.push(...generic(ctx, text));
  return dedupe(out);
}

function dedupe(refs: Ref[]): Ref[] {
  const seen = new Set<string>();
  return refs.filter((r) => {
    const key = `${r.type}|${r.line}|${r.type === 'path' ? r.candidates[0] : r.type === 'remote' ? r.remote : r.type === 'package' ? r.name : r.port}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function lineOf(text: string, needle: string): number {
  const i = text.indexOf(needle);
  return i < 0 ? 1 : text.slice(0, i).split('\n').length;
}

/** absolute candidates for a path written in a file: relative to the file, then relative to the project root */
function candidates(ctx: FileCtx, raw: string): string[] {
  const p = clean(raw);
  if (/^[A-Za-z]:[\\/]/.test(p)) return process.platform === 'win32' ? [resolve(p)] : [];
  if (p.startsWith('~')) return [resolve(process.env.HOME ?? process.env.USERPROFILE ?? '/', p.slice(2))];
  if (isAbsolute(p.replace(/\\/g, '/'))) return [p.replace(/\\/g, '/')];
  const rel = p.replace(/\\/g, '/');
  const fileDir = dirname(resolve(ctx.root, ctx.rel));
  const a = resolve(fileDir, rel);
  const b = resolve(ctx.root, rel);
  return a === b ? [a] : [a, b];
}

function pathKind(ctx: FileCtx, line: string): RefKind {
  if (ctx.category === 'build') return 'depends';
  if (ctx.category === 'code' && IMPORT_HINT.test(line)) return 'depends';
  return 'references';
}

function generic(ctx: FileCtx, text: string): Ref[] {
  const out: Ref[] = [];
  const lines = text.split(/\r?\n/);
  const endpoints = ctx.category !== 'doc';
  for (let i = 0; i < lines.length; i++) {
    const original = lines[i].length > MAX_LINE ? lines[i].slice(0, MAX_LINE) : lines[i];
    if (!original.trim()) continue;
    const line = original.replace(DIR_VARS, '');
    const at = { file: ctx.rel, line: i + 1 };
    if (line.includes('..')) {
      for (const m of line.matchAll(REL_RE)) {
        out.push({ ...at, type: 'path', kind: pathKind(ctx, line), candidates: candidates(ctx, m[1]), text: clean(m[1]) });
      }
    }
    if (/[A-Za-z]:[\\/]/.test(line)) {
      for (const m of line.matchAll(WIN_RE)) {
        const c = candidates(ctx, m[1].trim());
        if (c.length) out.push({ ...at, type: 'path', kind: pathKind(ctx, line), candidates: c, text: clean(m[1].trim()) });
      }
    }
    if (line.includes('/')) {
      for (const m of line.matchAll(POSIX_RE)) {
        out.push({ ...at, type: 'path', kind: pathKind(ctx, line), candidates: candidates(ctx, m[1]), text: clean(m[1]) });
      }
      for (const re of [URL_RE, BARE_URL_RE]) {
        for (const m of line.matchAll(re)) {
          const remote = normalizeRemote(m[0]);
          if (remote) out.push({ ...at, type: 'remote', kind: ctx.category === 'build' ? 'depends' : 'references', remote, text: m[0] });
        }
      }
    }
    if (endpoints && /\d{2}/.test(line)) {
      const ports = new Set<number>();
      for (const re of SERVES_RE) {
        for (const m of line.matchAll(re)) {
          const port = Number(m[1]);
          if (port < 1024 || port > 65535 || ports.has(port)) continue;
          ports.add(port);
          out.push({ ...at, type: 'endpoint', mode: 'serves', port, text: m[0].trim() });
        }
      }
      for (const re of USES_RE) {
        for (const m of line.matchAll(re)) {
          const port = Number(m[2]);
          if (port < 1 || port > 65535 || ports.has(port)) continue;
          ports.add(port);
          out.push({ ...at, type: 'endpoint', mode: 'uses', port, host: m[1].toLowerCase(), text: m[0] });
        }
      }
    }
  }
  return out;
}

// ── manifests ──

const DEP_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

function packageJson(ctx: FileCtx, text: string): Ref[] {
  let pkg: Record<string, unknown>;
  try { pkg = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return []; }
  const out: Ref[] = [];
  for (const section of DEP_SECTIONS) {
    const deps = pkg[section];
    if (!deps || typeof deps !== 'object') continue;
    for (const [name, specRaw] of Object.entries(deps as Record<string, unknown>)) {
      const spec = String(specRaw);
      const at = { file: ctx.rel, line: lineOf(text, `"${name}"`) };
      out.push({ ...at, type: 'package', eco: 'npm', name: name.toLowerCase(), text: name });
      const local = /^(?:file|link|portal):(.+)$/.exec(spec);
      if (local) out.push({ ...at, type: 'path', kind: 'depends', candidates: candidates(ctx, local[1]), text: spec });
      else {
        const remote = normalizeRemote(spec) ?? (/^[\w.-]+\/[\w.-]+(?:#.*)?$/.test(spec) ? normalizeRemote(`github.com/${spec}`) : null);
        if (remote) out.push({ ...at, type: 'remote', kind: 'depends', remote, text: spec });
      }
    }
  }
  const ws = Array.isArray(pkg.workspaces) ? pkg.workspaces : (pkg.workspaces as { packages?: unknown })?.packages;
  if (Array.isArray(ws)) {
    for (const w of ws) {
      const s = String(w);
      if (s.startsWith('..')) out.push({ file: ctx.rel, line: lineOf(text, s), type: 'path', kind: 'depends', candidates: candidates(ctx, s.replace(/[/\\]\*.*$/, '')), text: s });
    }
  }
  return out;
}

const pyName = (s: string) => s.toLowerCase().replace(/[-_.]+/g, '-');

function requirementLine(ctx: FileCtx, raw: string, line: number): Ref[] {
  const s = raw.replace(/\s+#.*$/, '').trim();
  if (!s || s.startsWith('#')) return [];
  const at = { file: ctx.rel, line };
  const editable = /^(?:-e|--editable)\s+(.+)$/.exec(s);
  const target = editable ? editable[1].trim() : s;
  if (/^git\+|^(?:https?|ssh):\/\//.test(target)) {
    const remote = normalizeRemote(target.replace(/@[^/]*$/, '').replace(/#.*$/, ''));
    return remote ? [{ ...at, type: 'remote', kind: 'depends', remote, text: target }] : [];
  }
  const fileUrl = /@\s*file:\/\/\/?(.+)$/.exec(target);
  if (fileUrl) return [{ ...at, type: 'path', kind: 'depends', candidates: candidates(ctx, fileUrl[1]), text: target }];
  if (/^(?:\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(target)) return [{ ...at, type: 'path', kind: 'depends', candidates: candidates(ctx, target), text: target }];
  if (target.startsWith('-')) return [];
  const name = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(target);
  return name ? [{ ...at, type: 'package', eco: 'python', name: pyName(name[1]), text: name[1] }] : [];
}

function requirementsTxt(ctx: FileCtx, text: string): Ref[] {
  return text.split(/\r?\n/).flatMap((l, i) => requirementLine(ctx, l, i + 1));
}

function pythonToml(ctx: FileCtx, text: string): Ref[] {
  const out: Ref[] = [];
  let section = '';
  let inArray = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/\s+#.*$/, '');
    const sec = /^\s*\[\[?([^\]]+)\]\]?\s*$/.exec(line);
    if (sec) { section = sec[1].trim(); inArray = false; return; }
    const depSection = /(^|\.)(dependencies|dev-dependencies|packages|dev-packages|optional-dependencies|dependency-groups)$/.test(section) || /\.group\.[^.]+\.dependencies$/.test(section);
    const arrayStart = /^\s*([\w-]*(?:dependencies|requires)|[\w-]+)\s*=\s*\[(.*)$/.exec(line);
    let items = '';
    if (arrayStart && (/dependencies|requires/.test(arrayStart[1]) || /optional-dependencies|dependency-groups/.test(section))) {
      items = arrayStart[2];
      inArray = !/\]/.test(arrayStart[2]);
    } else if (inArray) {
      items = line;
      if (/\]/.test(line)) inArray = false;
    } else if (depSection) {
      const key = /^\s*"?([A-Za-z0-9][A-Za-z0-9._-]*)"?\s*=/.exec(line);
      if (key && key[1] !== 'python') out.push({ file: ctx.rel, line: i + 1, type: 'package', eco: 'python', name: pyName(key[1]), text: key[1] });
    }
    for (const m of items.matchAll(/["']([^"']+)["']/g)) out.push(...requirementLine(ctx, m[1], i + 1));
    const path = /\bpath\s*=\s*["']([^"']+)["']/.exec(line);
    if (path) out.push({ file: ctx.rel, line: i + 1, type: 'path', kind: 'depends', candidates: candidates(ctx, path[1]), text: path[1] });
  });
  return out;
}

function cargoToml(ctx: FileCtx, text: string): Ref[] {
  const out: Ref[] = [];
  let section = '';
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/\s+#.*$/, '');
    const sec = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (sec) { section = sec[1].trim(); return; }
    const at = { file: ctx.rel, line: i + 1 };
    if (/(^|\.)(dependencies|dev-dependencies|build-dependencies)$/.test(section)) {
      const key = /^\s*([A-Za-z0-9_-]+)\s*=/.exec(line);
      if (key) out.push({ ...at, type: 'package', eco: 'cargo', name: key[1].toLowerCase().replace(/_/g, '-'), text: key[1] });
    }
    const dep = /^\s*\[(?:.*\.)?(?:dependencies|dev-dependencies|build-dependencies)\.([A-Za-z0-9_-]+)\]/.exec(raw);
    if (dep) out.push({ ...at, type: 'package', eco: 'cargo', name: dep[1].toLowerCase().replace(/_/g, '-'), text: dep[1] });
    const path = /\bpath\s*=\s*"([^"]+)"/.exec(line);
    if (path) out.push({ ...at, type: 'path', kind: 'depends', candidates: candidates(ctx, path[1]), text: path[1] });
    const git = /\bgit\s*=\s*"([^"]+)"/.exec(line);
    const remote = git && normalizeRemote(git[1]);
    if (remote) out.push({ ...at, type: 'remote', kind: 'depends', remote, text: git![1] });
  });
  return out;
}

function gitmodules(ctx: FileCtx, text: string): Ref[] {
  const out: Ref[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const kv = /^\s*(path|url)\s*=\s*(.+?)\s*$/.exec(line);
    if (!kv) return;
    const at = { file: ctx.rel, line: i + 1, text: kv[2] };
    const remote = kv[1] === 'url' ? normalizeRemote(kv[2]) : null;
    if (remote) out.push({ ...at, type: 'remote', kind: 'submodule', remote });
    else out.push({ ...at, type: 'path', kind: 'submodule', candidates: candidates(ctx, kv[2]) });
  });
  return out;
}

/** Package names a manifest declares for its own project. */
export function extractIdentity(rel: string, text: string): Partial<Identity> {
  const name = rel.slice(rel.lastIndexOf('/') + 1).toLowerCase();
  try {
    if (name === 'package.json') {
      const n = JSON.parse(text.replace(/^\uFEFF/, '')).name;
      return typeof n === 'string' && n ? { npm: [n.toLowerCase()] } : {};
    }
  } catch { return {}; }
  const sectionName = (sections: RegExp) => {
    let section = '';
    for (const line of text.split(/\r?\n/)) {
      const sec = /^\s*\[([^\]]+)\]\s*$/.exec(line);
      if (sec) { section = sec[1].trim(); continue; }
      const m = /^\s*name\s*=\s*["']?([^"'\s]+)["']?/.exec(line);
      if (m && sections.test(section)) return m[1];
    }
    return undefined;
  };
  if (name === 'pyproject.toml') { const n = sectionName(/^(project|tool\.poetry)$/); return n ? { python: [pyName(n)] } : {}; }
  if (name === 'setup.cfg') { const n = sectionName(/^metadata$/); return n ? { python: [pyName(n)] } : {}; }
  if (name === 'setup.py') { const m = /\bname\s*=\s*["']([^"']+)["']/.exec(text); return m ? { python: [pyName(m[1])] } : {}; }
  if (name === 'cargo.toml') { const n = sectionName(/^package$/); return n ? { cargo: [n.toLowerCase().replace(/_/g, '-')] } : {}; }
  return {};
}
