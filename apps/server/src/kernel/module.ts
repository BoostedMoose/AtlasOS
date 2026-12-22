// The module contract. A module lives in src/modules/<id>/index.ts and default-exports defineModule({...}).
// It is found by its folder; nothing else has to be edited to add one.
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ConfigStore } from './config.ts';
import { DATA_DIR } from './config.ts';
import type { Db } from './db.ts';
import type { Store } from './store.ts';
import type { ActionDef, Actions } from './actions.ts';
import type { Http } from './http.ts';
import type { Services } from './services.ts';

export interface Log {
  info(...a: unknown[]): void;
  warn(...a: unknown[]): void;
  error(...a: unknown[]): void;
}

export interface ModuleContext {
  id: string;
  config: ConfigStore;
  db: Db;
  store: Store;
  http: Http;
  log: Log;
  /** register an action (UI, HTTP and Atlas tool at once) */
  action(def: ActionDef): void;
  /** call any action as the server itself */
  call: Actions['call'];
  actions: Actions;
  provide<K extends keyof Services>(name: K, impl: Services[K]): void;
  use<K extends keyof Services>(name: K): Services[K] | undefined;
  /** private folder under data/ for this module */
  dataDir(): string;
  /** run when the server stops (end child processes, close watchers) */
  onStop(fn: () => void | Promise<void>): void;
}

export interface ModuleDef {
  id: string;
  /** shown in Settings → Advanced */
  name: string;
  description?: string;
  /** lower runs first; default 100. Services are fetched lazily, so order rarely matters. */
  order?: number;
  setup(ctx: ModuleContext): void | Promise<void>;
  /** after every module has been set up */
  ready?(ctx: ModuleContext): void | Promise<void>;
}

export const defineModule = (def: ModuleDef) => def;

export interface LoadedModule {
  id: string;
  name: string;
  description?: string;
  ok: boolean;
  error?: string;
}

export class ModuleHost {
  loaded: LoadedModule[] = [];
  private services: Partial<Services> = {};
  private stops: (() => void | Promise<void>)[] = [];
  private deps: { config: ConfigStore; db: Db; store: Store; actions: Actions; http: Http };

  constructor(deps: { config: ConfigStore; db: Db; store: Store; actions: Actions; http: Http }) {
    this.deps = deps;
  }

  use<K extends keyof Services>(name: K): Services[K] | undefined {
    return this.services[name] as Services[K] | undefined;
  }

  private context(id: string): ModuleContext {
    const { config, db, store, actions, http } = this.deps;
    const tag = `[${id}]`;
    return {
      id, config, db, store, http, actions,
      log: {
        info: (...a) => console.log(tag, ...a),
        warn: (...a) => console.warn(tag, ...a),
        error: (...a) => console.error(tag, ...a),
      },
      action: (def) => actions.register(id, def),
      call: actions.call.bind(actions),
      provide: (name, impl) => { this.services[name] = impl; },
      use: (name) => this.use(name),
      dataDir: () => {
        const dir = join(DATA_DIR, id);
        mkdirSync(dir, { recursive: true });
        return dir;
      },
      onStop: (fn) => { this.stops.push(fn); },
    };
  }

  /** Load every folder under the given directories that has an index.ts. One failing module does not stop the others. */
  async loadAll(dirs: string[]) {
    const found: { def: ModuleDef; ctx: ModuleContext }[] = [];
    for (const dir of dirs) {
      if (!existsSync(dir)) continue;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const file = join(dir, entry.name, 'index.ts');
        if (!existsSync(file)) continue;
        try {
          const mod = (await import(pathToFileURL(file).href)) as { default?: ModuleDef };
          if (!mod.default?.id || typeof mod.default.setup !== 'function') throw new Error('index.ts must default-export defineModule({ id, name, setup })');
          found.push({ def: mod.default, ctx: this.context(mod.default.id) });
        } catch (e) {
          this.fail(entry.name, entry.name, e);
        }
      }
    }
    found.sort((a, b) => (a.def.order ?? 100) - (b.def.order ?? 100));
    const alive: typeof found = [];
    for (const m of found) {
      try {
        await m.def.setup(m.ctx);
        alive.push(m);
      } catch (e) {
        this.fail(m.def.id, m.def.name, e);
      }
    }
    for (const m of alive) {
      try {
        await m.def.ready?.(m.ctx);
        this.loaded.push({ id: m.def.id, name: m.def.name, description: m.def.description, ok: true });
        this.deps.store.clear(`module:${m.def.id}`);
      } catch (e) {
        this.fail(m.def.id, m.def.name, e);
      }
    }
  }

  private fail(id: string, name: string, e: unknown) {
    const error = e instanceof Error ? e.message : String(e);
    console.error(`[modules] ${id} failed:`, e);
    this.loaded.push({ id, name, ok: false, error });
    this.deps.store.notice(`"${name}" could not start`, `This part of AtlasOS is not working: ${error}`, undefined, { key: `module:${id}`, level: 1 });
  }

  async stopAll() {
    for (const fn of this.stops.reverse()) {
      try { await fn(); } catch (e) { console.error('[modules] stop failed', e); }
    }
  }
}
