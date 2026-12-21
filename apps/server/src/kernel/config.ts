// Configuration: one file, `atlas.config.json` in the AtlasOS folder.
// Every key is optional. What the file does not say is detected or defaulted, so AtlasOS starts
// without any configuration. The Settings panel edits the same file through `config.get` / `config.set`,
// and edits made by hand are picked up while the server runs.
import { existsSync, readFileSync, writeFileSync, watch } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import type { Json } from '@atlas/protocol';

export type Zone = 'read' | 'work' | 'request';

export interface PlaceConfig {
  id: string;
  name: string;
  path: string;
  /** projects: every sub-folder is a project. files: a document or data folder. */
  kind: 'projects' | 'files';
  zone: Zone;
  /** full-text search over the documents of this place (opt-in background index); default false */
  contentSearch?: boolean;
  /** id of a remote machine this place lives on (reached through a mounted path) */
  machine?: string;
}

export interface AppConfig {
  id: string;
  name: string;
  /** address to open and to health-check */
  url?: string;
  /** command line to start it; omit for apps that are only opened */
  start?: string;
  /** command line to stop it; default: end the started process */
  stop?: string;
  cwd?: string;
  /** path appended to url for the health check; default "/" */
  health?: string;
  /** uses the GPU exclusively (ComfyUI, the local model) */
  gpu?: boolean;
  machine?: string;
  /** project this app belongs to */
  project?: string;
  /** an app started by AtlasOS keeps running when the server stops (and is found again after a restart); default true */
  keepRunning?: boolean;
}

export interface MachineConfig {
  id: string;
  name: string;
  /** address for health checks and links */
  host?: string;
}

export interface KnowledgeSource {
  id: string;
  name: string;
  /** a Kiwix .zim file, or a folder of them */
  path: string;
  enabled: boolean;
}

export interface Config {
  server: { port: number; host: string; https: boolean; httpsPort: number; allowedHosts: string[] };
  /** this machine */
  machine: { id: string; name: string };
  machines: MachineConfig[];
  places: PlaceConfig[];
  apps: AppConfig[];
  providers: {
    claude: { enabled: boolean; path: string; model: string };
    codex: { enabled: boolean; path: string; model: string };
    local: {
      enabled: boolean;
      /** OpenAI-compatible endpoint of the local model server */
      baseUrl: string;
      model: string;
      /** command line that starts the model server, if AtlasOS should manage it */
      start: string;
      contextTokens: number;
    };
  };
  /** fallbackModel: the Claude model (alias or id) Core and opted-in utility jobs use on Claude */
  core: {
    provider: 'local' | 'claude'; fallback: 'claude' | 'none'; language: string; fallbackModel: string;
    /** owner-only actions handed to Core, by action name: 'ask' = each call waits for the owner's yes, 'yes' = Core just does it */
    allow?: Record<string, 'ask' | 'yes'>;
  };
  knowledge: {
    kiwixServe: string; port: number; sources: KnowledgeSource[];
    /** let pages from the archives run their own scripts in the browser; only for archives you trust (default false) */
    contentScripts?: boolean;
  };
  /** command that opens a path in the editor; {path} is replaced */
  editor: string;
  /** git executable, for branch, changes and last commit of projects */
  git: string;
  limits: { memoryChars: number; briefingSectionChars: number; startContextChars: number };
}

export const ROOT = resolve(import.meta.dirname, '../../../..');
export const DATA_DIR = process.env.ATLAS_DATA ?? join(ROOT, 'data');
export const CONFIG_FILE = process.env.ATLAS_CONFIG ?? join(ROOT, 'atlas.config.json');

const first = (...paths: string[]) => paths.find((p) => p && existsSync(p)) ?? '';

/** Values found on this machine. Used wherever the file is silent. */
export function detect(): Config {
  const home = homedir();
  const win = process.platform === 'win32';
  const exe = win ? '.exe' : '';
  const dev = first(join(home, 'Development'), join(home, 'dev'), join(home, 'Projects'), join(home, 'src'));
  const docs = first(join(home, 'Documents'), join(home, 'Dokumente'));
  const places: PlaceConfig[] = [];
  if (dev) places.push({ id: 'development', name: 'Development', path: dev, kind: 'projects', zone: 'work' });
  if (docs) places.push({ id: 'documents', name: 'Documents', path: docs, kind: 'files', zone: 'read' });
  return {
    server: { port: 4780, host: '0.0.0.0', https: false, httpsPort: 4781, allowedHosts: [] },
    machine: { id: 'workstation', name: hostname() },
    machines: [],
    places,
    apps: [],
    providers: {
      claude: {
        enabled: true,
        path: first(join(home, '.local', 'bin', 'claude' + exe), join(home, '.claude', 'local', 'claude' + exe)) || 'claude',
        model: '',
      },
      codex: {
        enabled: true,
        // the pinned CLI that ships with AtlasOS; a system-wide `codex` works too
        path: first(join(ROOT, 'node_modules', '.bin', win ? 'codex.cmd' : 'codex')) || 'codex',
        model: '',
      },
      local: { enabled: true, baseUrl: 'http://127.0.0.1:9931', model: '', start: '', contextTokens: 32768 },
    },
    core: { provider: 'local', fallback: 'claude', language: 'de', fallbackModel: 'haiku' },
    knowledge: { kiwixServe: 'kiwix-serve', port: 4790, sources: [] },
    editor: 'code "{path}"',
    git: 'git',
    limits: { memoryChars: 6000, briefingSectionChars: 8000, startContextChars: 24000 },
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Objects merge key by key; arrays and scalars from the file replace the detected value. */
function merge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in base ? merge((base as Record<string, unknown>)[k], v) : v;
  return out as T;
}

type Listener = (config: Config, changed: string[]) => void;

export class ConfigStore {
  /** effective configuration: detected values overlaid with the file */
  value: Config;
  /** what the file says, verbatim */
  file: Record<string, unknown> = {};
  problems: string[] = [];
  private listeners: Listener[] = [];
  private lastText = '';

  constructor() {
    this.value = detect();
    this.read();
    if (!existsSync(CONFIG_FILE)) this.writeFile(this.firstRunFile());
    try {
      let timer: NodeJS.Timeout | undefined;
      watch(CONFIG_FILE, () => {
        clearTimeout(timer);
        timer = setTimeout(() => this.reload(), 200);
      });
    } catch { /* file watching is a convenience */ }
  }

  /** The first start writes what was detected, so the owner sees real values to edit. */
  private firstRunFile(): Record<string, unknown> {
    const d = detect();
    return {
      $schema: './harness/config.schema.json',
      server: { port: d.server.port },
      places: d.places,
      machines: [],
      apps: [],
      providers: { local: { baseUrl: d.providers.local.baseUrl } },
      knowledge: { sources: [] },
    };
  }

  private read() {
    this.problems = [];
    if (existsSync(CONFIG_FILE)) {
      try {
        this.lastText = readFileSync(CONFIG_FILE, 'utf8');
        const parsed = JSON.parse(this.lastText.replace(/^\uFEFF/, ''));
        if (!isObj(parsed)) throw new Error('the file must contain one JSON object');
        this.file = parsed;
      } catch (e) {
        this.problems.push(`atlas.config.json could not be read (${(e as Error).message}); the last valid settings stay in use.`);
        return;
      }
    }
    const next = merge(detect(), this.file);
    if (process.env.ATLAS_PORT) next.server.port = Number(process.env.ATLAS_PORT);
    // places on another machine are network paths: checking them here could stall the server; their module reports them
    for (const p of next.places) if (!p.machine && !existsSync(p.path)) this.problems.push(`Place "${p.name}": folder ${p.path} does not exist.`);
    this.value = next;
  }

  private reload() {
    let text = '';
    try { text = readFileSync(CONFIG_FILE, 'utf8'); } catch { return; }
    if (text === this.lastText) return;
    const before = this.value;
    this.read();
    const changed = Object.keys(this.value).filter(
      (k) => JSON.stringify((before as never)[k]) !== JSON.stringify((this.value as never)[k]),
    );
    if (changed.length) for (const l of this.listeners) l(this.value, changed);
  }

  private writeFile(content: Record<string, unknown>) {
    this.file = content;
    this.lastText = JSON.stringify(content, null, 2) + '\n';
    writeFileSync(CONFIG_FILE, this.lastText);
  }

  /** Change one top-level section (e.g. "places", "apps", "providers") and save. */
  set(section: string, value: Json) {
    const before = this.value;
    this.writeFile({ ...this.file, [section]: value });
    this.read();
    const changed = Object.keys(this.value).filter(
      (k) => JSON.stringify((before as never)[k]) !== JSON.stringify((this.value as never)[k]),
    );
    for (const l of this.listeners) l(this.value, changed.length ? changed : [section]);
  }

  /** Called with the names of the top-level sections that changed. */
  onChange(listener: Listener) {
    this.listeners.push(listener);
  }
}
