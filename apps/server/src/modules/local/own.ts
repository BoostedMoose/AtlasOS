// The local model as a part of AtlasOS: fetches llama.cpp when it is missing and starts the model with the server.
// Starting, health, crashes and the GPU stay with the app supervisor, where the model is the app "local-model".
import { join } from 'node:path';
import { resourceFolders } from '../../kernel/config.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { findModels, launchOf, modelFolders } from './managed.ts';
import type { ModelFile } from './managed.ts';
import { findLlama, installLlama } from './runtime.ts';
import type { Backend, Installed } from './runtime.ts';

const APP = 'local-model';
const RETRY_MS = 10 * 60_000;
const NOTICE = 'local-model:install';

export interface OwnStatus {
  managed: boolean;
  installed: { version: string; backend: Backend; path: string } | null;
  installing: boolean;
  /** what the installation did so far */
  steps: string[];
  state: 'running' | 'stopped' | 'starting' | 'stopping';
  /** it runs, but not the way the settings say now (another file, a newer llama.cpp, or started elsewhere) */
  outdated: 'settings' | 'outside' | null;
  problem: string | null;
}

export interface Own {
  begin(): Promise<void>;
  /** start it now, whatever "start with AtlasOS" says; the owner is asked when an app holds the GPU */
  start(): Promise<void>;
  install(): Promise<{ ok: true; version: string; backend: Backend; path: string }>;
  status(): OwnStatus;
  files(): Promise<ModelFile[]>;
  /** why the model does not answer, as far as AtlasOS runs it itself */
  why(): string | undefined;
}

interface Deps {
  /** something answers at the model's address (a model that is still loading counts) */
  answers(): Promise<boolean>;
  /** name of another app that holds the GPU */
  gpuTaken(): string | undefined;
  /** put to sleep: it is not started until it wakes up */
  asleep?(): boolean;
  find?: () => Installed | undefined;
  fetch?: (say: (t: string) => void) => Promise<Installed>;
}

export function createOwn(ctx: ModuleContext, deps: Deps): Own {
  const { store, log } = ctx;
  const find = deps.find ?? findLlama;
  const fetchTool = deps.fetch ?? installLlama;
  const cfg = () => ctx.config.value.providers.local;
  const launch = () => launchOf(cfg(), find()?.path ?? '');
  const wanted = () => JSON.stringify([cfg().enabled, cfg().file]);
  let steps: string[] = [];
  let running: Promise<Installed> | undefined;
  let retry: NodeJS.Timeout | undefined;
  let seen = wanted();

  function install(): Promise<Installed> {
    running ??= (async () => {
      clearTimeout(retry);
      steps = [];
      const say = (t: string) => { steps.push(t); store.emit('model.install', { text: t }); log.info(t); };
      try {
        const done = await fetchTool(say);
        store.clear(NOTICE);
        return done;
      } catch (e) {
        say(`Failed: ${(e as Error).message}`);
        throw e;
      } finally {
        running = undefined;
        ctx.use('supervisor')?.reload();
      }
    })();
    return running;
  }

  /** Have the model running: fetch the program if it is missing, then start it unless something speaks against it. */
  async function bringUp(now = false) {
    if (!cfg().enabled) return;
    if (launch().missingTool) {
      try {
        await install();
      } catch (e) {
        store.notice('The local model cannot run: llama.cpp could not be installed', `${(e as Error).message} AtlasOS tries again on its own; Install in Settings → Models does it now.`, undefined, { key: NOTICE, level: 2 });
        clearTimeout(retry);
        retry = setTimeout(() => void bringUp(), RETRY_MS);
        retry.unref();
        return;
      }
    }
    const l = launch();
    const apps = ctx.use('supervisor');
    if (!l.command || !apps || (!now && (!cfg().autostart || deps.asleep?.()))) return;
    await apps.settled();
    const state = apps.look(APP)?.state;
    if (state && state !== 'stopped') return;
    if (await deps.answers()) return;
    const taken = now ? undefined : deps.gpuTaken();
    if (taken) { log.info(`local model not started: ${taken} holds the GPU`); return; }
    log.info('starting the local model');
    await apps.start(APP);
  }
  const begin = () => bringUp().catch((e) => log.warn(`local model not started: ${(e as Error).message}`));

  ctx.config.onChange((_c, changed) => {
    if (!changed.includes('providers') || wanted() === seen) return;
    seen = wanted();
    void begin();
  });
  ctx.onStop(() => clearTimeout(retry));

  return {
    begin,
    start: () => bringUp(true),
    async install() {
      const i = await install();
      // the first installation: the model was waiting for it
      if (ctx.use('supervisor')?.look(APP)?.state === 'stopped') void begin();
      return { ok: true, version: i.tag, backend: i.backend, path: i.path };
    },
    status() {
      const l = launch();
      const i = find();
      const app = ctx.use('supervisor')?.look(APP);
      const state = app?.state ?? 'stopped';
      const up = l.managed && (state === 'running' || state === 'starting');
      return {
        managed: l.managed, installed: i ? { version: i.tag, backend: i.backend, path: i.path } : null, installing: !!running, steps: [...steps],
        state, outdated: !up || !l.command ? null : !app?.command ? 'outside' : app.command !== l.command ? 'settings' : null,
        problem: l.problem ?? null,
      };
    },
    files: () => findModels(modelFolders(cfg().file, resourceFolders(ctx.config.value).map((d) => join(d, 'models')))),
    why() {
      const l = launch();
      if (!l.managed) return undefined;
      if (running && l.missingTool) return 'AtlasOS is installing llama.cpp, the program that runs the local model.';
      if (l.problem) return l.problem;
      return ctx.use('supervisor')?.look(APP)?.state === 'stopped' ? 'The local model is stopped. Start it in Settings → Models or under Apps.' : undefined;
    },
  };
}
