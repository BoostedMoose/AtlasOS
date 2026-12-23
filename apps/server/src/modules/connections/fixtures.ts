// For the tests of gateway and connections: the kernel with a settings object in memory and modules set up by hand.
import { rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Json } from '@atlas/protocol';
import { Actions } from '../../kernel/actions.ts';
import { detect } from '../../kernel/config.ts';
import type { Config, ConfigStore } from '../../kernel/config.ts';
import { Db } from '../../kernel/db.ts';
import { Http } from '../../kernel/http.ts';
import type { ModuleContext, ModuleDef } from '../../kernel/module.ts';
import type { Services } from '../../kernel/services.ts';
import { Store } from '../../kernel/store.ts';
import { tempDir } from '../../testing/temp.ts';

export const freePort = () => new Promise<number>((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => resolve(port)); });
});

export async function world(t: TestContext, modules: ModuleDef[], services: Partial<Services> = {}, settings: Partial<Config> = {}) {
  const dir = tempDir('atlas-conn-');
  const db = new Db(join(dir, 'atlas.db'));
  const store = new Store(db);
  const actions = new Actions(store);
  const base = detect();
  const listeners: ((c: Config, changed: string[]) => void)[] = [];
  const config = {
    value: { ...base, places: [], ...settings, server: { ...base.server, host: '127.0.0.1', port: await freePort(), https: false } } as Config,
    file: {} as Record<string, unknown>,
    onChange: (fn: (c: Config, changed: string[]) => void) => { listeners.push(fn); },
    set(section: string, value: Json) {
      // through JSON, as the file does
      const v = JSON.parse(JSON.stringify(value));
      this.file = { ...this.file, [section]: v };
      this.value = { ...this.value, [section]: v };
      for (const l of listeners) l(this.value, [section]);
    },
  };
  const http = new Http(config as unknown as ConfigStore, store, actions);
  http.access = () => services.access;
  const stops: (() => unknown)[] = [];
  const said: string[] = [];
  const log = (...a: unknown[]) => { said.push(a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ')); };
  const contexts = modules.map((def) => ({
    def,
    ctx: {
      id: def.id, config, db, store, http, actions, log: { info: log, warn: log, error: log },
      action: (d) => actions.register(def.id, d), call: actions.call.bind(actions),
      provide: (name, impl) => { services[name] = impl; }, use: (name) => services[name],
      dataDir: () => dir, onStop: (fn) => { stops.push(fn); },
    } as ModuleContext,
  }));
  for (const { def, ctx } of contexts) await def.setup(ctx);
  t.after(async () => {
    for (const fn of stops.reverse()) await fn();
    await http.close();
    db.raw.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir, db, store, actions, config, http, said, services, url: `http://127.0.0.1:${config.value.server.port}`,
    ready: async () => { for (const { def, ctx } of contexts) await def.ready?.(ctx); },
    owner: <T = Json>(name: string, params: Record<string, unknown> = {}) => actions.call(name, params as Record<string, Json>, { kind: 'owner' }) as Promise<T>,
  };
}
