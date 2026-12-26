// Configuration: one file, `atlas.config.json` in the AtlasOS folder.
// Every key is optional. What the file does not say is detected or defaulted, so AtlasOS starts
// without any configuration. The Settings panel edits the same file through `config.get` / `config.set`,
// and edits made by hand are picked up while the server runs.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, realpathSync, renameSync, rmSync, watch, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { Json, RunLimits } from '@atlas/protocol';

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
  /** start is the `web:` line of the Procfile in cwd as the owner confirmed it; the app gets PORT and HOST from url */
  procfile?: boolean;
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

/** One tool of a connection: off = Atlas does not see it, ask = every use waits for the owner, yes = Atlas just uses it. */
export interface ConnectionTool {
  level: 'off' | 'ask' | 'yes';
  /** fingerprint of the tool as the owner saw it; when the service changes the tool, the choice no longer counts */
  seen: string;
}

/** A request the owner wrote down for a service without MCP. {name} in the path takes the parameter of that name;
 *  the others go into the query (GET, DELETE) or the JSON body. */
export interface ConnectionRequest {
  name: string;
  description: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  params: { name: string; type: 'string' | 'number' | 'boolean'; description?: string; required?: boolean }[];
}

/** A service Atlas can use. Its secret is not here but in data/connections. */
export interface ConnectionConfig {
  id: string;
  name: string;
  enabled: boolean;
  /** mcp: MCP server at an address. command: MCP server started as a program on this machine. http: requests written by the owner. */
  kind: 'mcp' | 'command' | 'http';
  /** kind mcp and http */
  url?: string;
  /** header the secret is sent in, and what stands before it; default: Authorization, "Bearer " */
  header?: string;
  prefix?: string;
  /** kind command: the program, started without a shell */
  command?: string;
  args?: string[];
  cwd?: string;
  /** environment variable the secret is handed over in */
  secretEnv?: string;
  requests?: ConnectionRequest[];
  tools: Record<string, ConnectionTool>;
}

/** A folder that stays large on the map; without a name it is called like its place or folder. */
export interface PinConfig { path: string; name?: string }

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
      /** the model (.gguf) AtlasOS runs with its own llama.cpp; empty: another model server answers at baseUrl */
      file: string;
      /** with file: start the model together with AtlasOS */
      autostart: boolean;
      /** with file: the model goes to sleep when another program needs the GPU, and comes back afterwards */
      autoSleep: boolean;
      /** with file: further arguments for llama-server */
      args: string;
      /** without file: command line that starts the other model server, if AtlasOS should start and stop it */
      start: string;
      contextTokens: number;
    };
  };
  /** fallbackModel: the Claude model (alias or id) Atlas and opted-in utility jobs use on Claude */
  core: {
    provider: 'local' | 'claude'; fallback: 'claude' | 'none';
    /** what Atlas and the agents write to the owner in, e.g. de */
    language: string; fallbackModel: string;
    /** let the model reason before it answers, and show the reasoning in the conversation (slower) */
    think: boolean;
    /** what Atlas may do, by action name: 'ask' = each call waits for the owner's yes, 'yes' = Atlas just does it, 'no' = not at all.
     *  Without an entry an owner-only action is closed to Atlas, and one open to Atlas follows its own default (ActionDef.asks). */
    allow?: Record<string, 'ask' | 'yes' | 'no'>;
  };
  knowledge: {
    port: number; sources: KnowledgeSource[];
    /** let pages from the archives run their own scripts in the browser; only for archives you trust (default false) */
    contentScripts?: boolean;
  };
  /** the one folder for models and archives alike, for example on another drive; empty: AtlasOS's own resources/ */
  resources: { folder: string };
  /** Atlas searches the internet and reads pages; searxngUrl: a SearXNG of the owner's own, for engine 'searxng' */
  web: { enabled: boolean; engine: 'duckduckgo' | 'searxng'; searxngUrl: string };
  /** other services may use Atlas and the models, each with a key the owner made (Settings → Connections) */
  gateway: { enabled: boolean };
  /** services Atlas can use; change them under Settings → Connections, which also confirms them */
  connections: ConnectionConfig[];
  /** command that opens a path in the editor; {path} is replaced */
  editor: string;
  /** push notifications, for all devices; quiet hours are in this computer's local time and may span midnight */
  notifications: {
    quietHours: { enabled: boolean; from: string; to: string };
    /** tell the owner when an agent ended normally after at least this many minutes */
    agentFinished: { enabled: boolean; minMinutes: number };
  };
  /** this computer's own screen; trayIcon: an icon next to the clock (Windows only) */
  desktop: { trayIcon: boolean };
  /** pins: the folders shown large on the map, in this order; absent: every place of kind "projects" (see pinsOf) */
  map: { pins?: PinConfig[] };
  /** days until the steps and pictures of a run are removed; 0: never. observed: runs started outside AtlasOS */
  storage: { observedDays: number; ownDays: number };
  agents: {
    /** where a run without a mandate pauses and asks the owner, counted from the owner's last message; 0: no limit */
    limits: Required<RunLimits>;
    /** a run stopped by the provider's subscription limit goes on by itself once that has reset */
    continueAfterReset: boolean;
    /** projects (thing ids) whose Claude Code runs start with hooks and with the MCP servers of the project's .mcp.json; all others start without */
    withHooks: string[];
    /** language agents write files, comments and commit messages in, e.g. en; empty: the one the project already uses */
    filesLanguage: string;
  };
  /** the owner's terminal in the web app; anything but true switches it off */
  terminal: { enabled: boolean };
  /** git executable, for branch, changes and last commit of projects */
  git: string;
  limits: { memoryChars: number; briefingSectionChars: number; startContextChars: number };
}

/** the folder this code lies in: the installation, or the copy of the last good version (see keeper.ts) */
export const CODE = resolve(import.meta.dirname, '../../../..');
/** what the keeper says about this run; nothing of it is passed on to the programs AtlasOS starts */
const said = (name: string) => { const v = process.env[name]; delete process.env[name]; return v || undefined; };
/** the installation: settings, data, memory, tools and packages */
export const ROOT = resolve(said('ATLAS_ROOT') ?? CODE);
export const WEB_DIST = said('ATLAS_WEB') ?? join(ROOT, 'apps', 'web', 'dist');
export const KEEPER = {
  /** the keeper started this server, so it is started again when it ends */
  here: !!said('ATLAS_KEEPER'),
  /** there is a last good version to fall back to: rather end than run without the parts the owner needs to get in */
  strict: !!said('ATLAS_STRICT'),
  /** this is the last good version (its commit), because the current one did not start */
  fallback: said('ATLAS_FALLBACK'),
};
export const DATA_DIR = process.env.ATLAS_DATA ?? join(ROOT, 'data');
/** where AtlasOS keeps what it downloads for itself: models/ and knowledge/ (see resources/README.md) */
export const RESOURCES_DIR = resolve(process.env.ATLAS_RESOURCES ?? join(ROOT, 'resources'));
export const CONFIG_FILE = process.env.ATLAS_CONFIG ?? join(ROOT, 'atlas.config.json');
/** the settings before the last change */
const BACKUP_FILE = `${CONFIG_FILE}.bak`;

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
        // the Claude Code that ships with AtlasOS's own SDK knows the current models; one installed elsewhere may be old
        path: first(join(ROOT, 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`, 'claude' + exe), join(home, '.local', 'bin', 'claude' + exe), join(home, '.claude', 'local', 'claude' + exe)) || 'claude',
        model: '',
      },
      codex: {
        enabled: true,
        // the pinned CLI that ships with AtlasOS; a system-wide `codex` works too
        path: first(join(ROOT, 'node_modules', '.bin', win ? 'codex.cmd' : 'codex')) || 'codex',
        model: '',
      },
      local: { enabled: true, baseUrl: 'http://127.0.0.1:9931', model: '', file: '', autostart: true, autoSleep: true, args: '', start: '', contextTokens: 32768 },
    },
    core: { provider: 'local', fallback: 'claude', language: 'de', fallbackModel: 'haiku', think: false },
    knowledge: { port: 4790, sources: [] },
    resources: { folder: '' },
    web: { enabled: true, engine: 'duckduckgo', searxngUrl: '' },
    gateway: { enabled: false },
    connections: [],
    editor: 'code "{path}"',
    git: 'git',
    desktop: { trayIcon: true },
    notifications: { quietHours: { enabled: true, from: '23:00', to: '07:00' }, agentFinished: { enabled: true, minMinutes: 5 } },
    map: {},
    storage: { observedDays: 30, ownDays: 90 },
    // far above a normal task: they end a loop or a run nobody looks at, not long work
    agents: { limits: { steps: 1000, minutes: 240, costUsd: 0, tokens: 0 }, continueAfterReset: false, withHooks: [], filesLanguage: '' },
    terminal: { enabled: true },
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

/** The settings as text, indented and with line ends like the text that stood there before. */
export function written(content: Record<string, unknown>, before: string): string {
  const indent = /^\uFEFF?\s*\{\r?\n([ \t]+)"/.exec(before)?.[1] ?? '  ';
  const text = JSON.stringify(content, null, indent) + '\n';
  return before.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text;
}

const wait = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/** Write a file in one go: after a crash or a power cut it holds the old text or the new one, never half of it. */
export function writeWhole(file: string, text: string) {
  // a settings file that is a link stays one
  let target = file;
  try { target = realpathSync(file); } catch { /* it does not exist yet */ }
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    const f = openSync(tmp, 'w');
    try { writeFileSync(f, text); fsyncSync(f); } finally { closeSync(f); }
    // on Windows an editor or a virus scanner can hold the file for a moment
    for (let i = 0; ; i++) {
      try { renameSync(tmp, target); return; } catch (e) {
        if (i === 5 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
        wait(20 * 2 ** i);
      }
    }
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** The settings in a text; throws when they are not one JSON object. */
function parse(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!isObj(parsed)) throw new Error('the file must contain one JSON object');
  return parsed;
}

/** A problem in the settings. `key` names the matter for the notice about it (store.notice). */
export interface ConfigIssue { key: string; title: string; text: string; level: 1 | 2; thing?: string }

/** Values the notifier cannot work with are replaced by the defaults and reported. */
export function checkNotifications(n: unknown, defaults: Config['notifications']): { value: Config['notifications']; issues: ConfigIssue[] } {
  const value = structuredClone(defaults);
  const wrong: string[] = [];
  const obj = (v: unknown) => (isObj(v) ? v : {});
  const quiet = obj(obj(n).quietHours);
  const done = obj(obj(n).agentFinished);
  const take = <T>(name: string, v: unknown, ok: (x: unknown) => x is T, set: (x: T) => void, want: string) => {
    if (v === undefined) return;
    if (ok(v)) set(v); else wrong.push(`${name} must be ${want}, not ${JSON.stringify(v)}`);
  };
  const bool = (x: unknown): x is boolean => typeof x === 'boolean';
  const time = (x: unknown): x is string => typeof x === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x);
  const minutes = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1440;
  take('quietHours.enabled', quiet.enabled, bool, (x) => { value.quietHours.enabled = x; }, 'true or false');
  take('quietHours.from', quiet.from, time, (x) => { value.quietHours.from = x; }, 'a time like 23:00');
  take('quietHours.to', quiet.to, time, (x) => { value.quietHours.to = x; }, 'a time like 07:00');
  take('agentFinished.enabled', done.enabled, bool, (x) => { value.agentFinished.enabled = x; }, 'true or false');
  take('agentFinished.minMinutes', done.minMinutes, minutes, (x) => { value.agentFinished.minMinutes = x; }, 'a number of minutes from 0 to 1440');
  return {
    value,
    issues: wrong.length ? [{ key: 'settings:notifications', title: 'Notification settings are not valid', text: `Notifications: ${wrong.join('; ')}. The default is used instead.`, level: 2 }] : [],
  };
}

/** A number of days nobody can mean is replaced by the default: a typing error must not delete runs early. */
export function checkStorage(s: unknown, defaults: Config['storage']): { value: Config['storage']; issues: ConfigIssue[] } {
  const value = { ...defaults };
  const wrong: string[] = [];
  for (const k of ['observedDays', 'ownDays'] as const) {
    const v = isObj(s) ? s[k] : undefined;
    if (v === undefined) continue;
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 3650) value[k] = v;
    else wrong.push(`${k} must be a whole number of days from 0 (never) to 3650, not ${JSON.stringify(v)}`);
  }
  return { value, issues: wrong.length ? [{ key: 'settings:storage', title: 'Storage settings are not valid', text: `Storage: ${wrong.join('; ')}. The default is used instead.`, level: 2 }] : [] };
}

/** A limit nobody can mean is replaced by the default, so that a typing error never lets a run go on without one. */
export function checkAgents(a: unknown, defaults: Config['agents']): { value: Config['agents']; issues: ConfigIssue[] } {
  const value = structuredClone(defaults);
  const wrong: string[] = [];
  const given = isObj(a) ? a : {};
  const limits = isObj(given.limits) ? given.limits : {};
  for (const k of Object.keys(value.limits) as (keyof RunLimits)[]) {
    const v = limits[k];
    if (v === undefined) continue;
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) value.limits[k] = v;
    else wrong.push(`limits.${k} must be a number from 0 (no limit), not ${JSON.stringify(v)}`);
  }
  if (typeof given.continueAfterReset === 'boolean') value.continueAfterReset = given.continueAfterReset;
  else if (given.continueAfterReset !== undefined) wrong.push(`continueAfterReset must be true or false, not ${JSON.stringify(given.continueAfterReset)}`);
  if (Array.isArray(given.withHooks)) value.withHooks = given.withHooks.filter((x): x is string => typeof x === 'string');
  else if (given.withHooks !== undefined) wrong.push('withHooks must be a list of projects');
  if (typeof given.filesLanguage === 'string') value.filesLanguage = given.filesLanguage.trim();
  else if (given.filesLanguage !== undefined) wrong.push(`filesLanguage must be a language such as en, not ${JSON.stringify(given.filesLanguage)}`);
  return { value, issues: wrong.length ? [{ key: 'settings:agents', title: 'Agent settings are not valid', text: `Agents: ${wrong.join('; ')}. The default is used instead.`, level: 2 }] : [] };
}

/** An entry that is no folder path is left out and named; the others stay. */
export function checkMap(m: unknown): { value: Config['map']; issues: ConfigIssue[] } {
  const wrong: string[] = [];
  const given = isObj(m) ? m.pins : undefined;
  if (m !== undefined && !isObj(m)) wrong.push('map must be an object with "pins"');
  if (given !== undefined && !Array.isArray(given)) wrong.push(`pins must be a list, not ${JSON.stringify(given)}`);
  const pins: PinConfig[] = [];
  for (const p of Array.isArray(given) ? given : []) {
    if (!isObj(p) || typeof p.path !== 'string' || !isAbsolute(p.path)) { wrong.push(`${JSON.stringify(p)} needs a "path" with the full path of a folder`); continue; }
    if (p.name !== undefined && typeof p.name !== 'string') wrong.push(`the name of ${p.path} must be text`);
    pins.push({ path: p.path, ...(typeof p.name === 'string' && p.name.trim() ? { name: p.name.trim() } : {}) });
  }
  return {
    value: Array.isArray(given) ? { pins } : {},
    issues: wrong.length ? [{ key: 'settings:map', title: 'Pinned folders are not valid', text: `Map: ${wrong.join('; ')}.`, level: 2 }] : [],
  };
}

/** The resources folder in effect first; models and archives both go there. When it is not AtlasOS's own, that one is still
 *  looked into, so that nothing which lies there disappears. */
export function resourceFolders(config: Partial<Pick<Config, 'resources'>>): string[] {
  const chosen = config.resources?.folder;
  return [...new Set([...(typeof chosen === 'string' && isAbsolute(chosen) ? [resolve(chosen)] : []), RESOURCES_DIR])];
}

/** The pinned folders in effect. */
export const pinsOf = (config: Pick<Config, 'places'> & Partial<Pick<Config, 'map'>>): PinConfig[] =>
  config.map?.pins ?? config.places.filter((p) => p.kind === 'projects').map((p) => ({ path: p.path, name: p.name }));

/** how long `ConfigStore.checked` waits for the folders of the places */
const CHECK_MS = 1500;
/** places asked at the same time */
const ASK_AT_ONCE = 3;
/** Whether a folder is there; undefined: no answer in time. */
type Ask = (path: string) => Promise<boolean | undefined>;

type Listener = (config: Config, changed: string[]) => void;

export class ConfigStore {
  /** effective configuration: detected values overlaid with the file */
  value: Config;
  /** what the file says, verbatim */
  file: Record<string, unknown> = {};
  /** `file` holds settings that were read from the disk */
  private known = false;
  /** what is wrong with the settings right now */
  issues: ConfigIssue[] = [];
  private issueListeners: ((issues: ConfigIssue[]) => void)[] = [];
  private listeners: Listener[] = [];
  private lastText = '';
  /** the start found no settings it could read: saving one section would lose all others */
  private lost = false;
  private ask?: Ask;
  /** what is known about the folders of places, by path; a path without an entry has not answered yet */
  private missing = new Map<string, boolean>();
  private asking = new Map<string, Promise<void>>();
  private queue: { path: string; done: () => void }[] = [];
  private open = 0;

  constructor() {
    this.value = detect();
    this.read();
    if (!existsSync(CONFIG_FILE) && !existsSync(BACKUP_FILE)) this.writeFile(this.firstRunFile());
    try {
      let timer: NodeJS.Timeout | undefined;
      // the folder, not the file: each save puts a new file in its place
      watch(dirname(CONFIG_FILE), { persistent: false }, (_event, name) => {
        if (name !== null && name !== basename(CONFIG_FILE)) return;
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

  get problems(): string[] {
    return this.issues.map((i) => i.text);
  }

  /** Called after every read of the settings, also when the file could not be used, and when the folder of a place answered. */
  onIssues(listener: (issues: ConfigIssue[]) => void) {
    this.issueListeners.push(listener);
  }

  private read() {
    this.readFile();
    for (const l of this.issueListeners) l(this.issues);
    if (!this.issues.some((i) => i.key === 'settings:file')) this.checkPlaces();
  }

  /** Resolves when every place has answered whether its folder is there, or the time is up. */
  async checked(ms = CHECK_MS): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((r) => { timer = setTimeout(r, ms); });
    await Promise.race([Promise.all(this.asking.values()), late]);
    clearTimeout(timer);
  }

  /** Who says whether a folder is there: the file module, which knows the drives. Until then nobody asks. */
  askWith(ask: Ask) {
    this.ask = ask;
    this.checkPlaces();
  }

  /** Nobody waits for this: a share whose machine is off can take half a minute to say so. Every place is asked for itself,
   *  a few at a time and none twice, so one that hangs hides no other. Places of another machine are reported by their module. */
  private checkPlaces() {
    if (!this.ask) return;
    for (const { machine, path } of this.value.places) {
      if (machine || this.asking.has(path)) continue;
      this.asking.set(path, new Promise((done) => { this.queue.push({ path, done }); }));
    }
    this.askNext();
  }

  private askNext() {
    while (this.open < ASK_AT_ONCE && this.queue.length) {
      const { path, done } = this.queue.shift()!;
      this.open++;
      void this.ask!(path).catch(() => undefined).then((there) => {
        this.open--;
        this.asking.delete(path);
        try {
          if (there !== undefined) this.learn(path, !there);
        } finally {
          done();
          this.askNext();
        }
      });
    }
  }

  private learn(path: string, gone: boolean) {
    const before = !!this.missing.get(path);
    this.missing.set(path, gone);
    if (gone === before || this.issues.some((i) => i.key === 'settings:file')) return;
    this.issues = [...this.placeIssues(this.value.places), ...this.issues.filter((i) => !i.key.startsWith('place:'))];
    for (const l of this.issueListeners) l(this.issues);
  }

  private placeIssues(places: PlaceConfig[]): ConfigIssue[] {
    return places.filter((p) => !p.machine && this.missing.get(p.path)).map((p) => (
      { key: `place:${p.id}`, title: `The folder of place "${p.name}" is missing`, text: `Place "${p.name}": folder ${p.path} does not exist.`, level: 2, thing: `place:${p.id}` }));
  }

  private readFile() {
    this.issues = [];
    if (existsSync(CONFIG_FILE) || (!this.known && existsSync(BACKUP_FILE))) {
      try {
        if (!existsSync(CONFIG_FILE)) throw new Error('it is missing');
        this.lastText = readFileSync(CONFIG_FILE, 'utf8');
        this.file = parse(this.lastText);
        this.known = true;
        this.lost = false;
      } catch (e) {
        const why = (e as Error).message;
        const issue = (text: string) => this.issues.push({ key: 'settings:file', title: 'The settings file cannot be read', level: 1, text });
        if (this.known) {
          issue(`atlas.config.json could not be read (${why}); the last valid settings stay in use.`);
          return;
        }
        // the start: without the settings from before, everything the owner set up would seem gone
        try {
          this.file = parse(readFileSync(BACKUP_FILE, 'utf8'));
          this.known = true;
          issue(`atlas.config.json could not be read (${why}). The version before the last change, atlas.config.json.bak, is in use. Check the settings; the next change you save writes the file anew.`);
        } catch {
          this.lost = true;
          issue(`atlas.config.json could not be read (${why}), and there is no earlier version next to it. AtlasOS runs with what it detects and saves no settings until the file is repaired; a copy may be in the backups (data/backup-…).`);
        }
      }
    }
    const next = merge(detect(), this.file);
    if (process.env.ATLAS_PORT) next.server.port = Number(process.env.ATLAS_PORT);
    this.issues.push(...this.placeIssues(next.places));
    const checked = checkNotifications(next.notifications, detect().notifications);
    next.notifications = checked.value;
    this.issues.push(...checked.issues);
    const kept = checkStorage(next.storage, detect().storage);
    next.storage = kept.value;
    this.issues.push(...kept.issues);
    const agents = checkAgents(next.agents, detect().agents);
    next.agents = agents.value;
    this.issues.push(...agents.issues);
    const map = checkMap(next.map);
    next.map = map.value;
    this.issues.push(...map.issues);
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
    const text = written(content, this.lastText);
    this.keepBefore();
    writeWhole(CONFIG_FILE, text);
    this.file = content;
    this.lastText = text;
  }

  /** The version before a change stays as .bak. One that cannot be read never replaces a good one: it goes to .broken. */
  private keepBefore() {
    let before: string;
    try { before = readFileSync(CONFIG_FILE, 'utf8'); } catch { return; }
    let good = true;
    try { parse(before); } catch { good = false; }
    try { writeWhole(good ? BACKUP_FILE : `${CONFIG_FILE}.broken`, before); } catch (e) { console.error('[config] the version before could not be kept:', (e as Error).message); }
  }

  /** Change one top-level section (e.g. "places", "apps", "providers") and save. */
  set(section: string, value: Json) {
    if (this.lost) throw new Error('The settings file cannot be read, so nothing is saved: all other settings would be lost. Repair atlas.config.json or put a backup in its place first.');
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
