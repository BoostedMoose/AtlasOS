// The local model asleep: its server is stopped, so the graphics card and the memory are free. The owner puts it to
// sleep, for a while or until woken, or it goes by itself when another program needs the graphics card, and comes
// back once that program is done. Asleep is remembered over a restart of AtlasOS.
import type { Db } from '../../kernel/db.ts';
import type { Log } from '../../kernel/module.ts';
import { needsGpu } from './gpuusers.ts';
import type { GpuUser } from './gpuusers.ts';

export interface Asleep {
  /** the owner wanted it, or another program needs the graphics card */
  why: 'owner' | 'gpu';
  since: number;
  /** owner: wakes then; without it only when woken */
  until?: number;
  /** gpu: name of the program */
  by?: string;
  /** gpu: the app of AtlasOS, or the process, it makes room for */
  app?: string;
  pid?: number;
}

interface Deps {
  db: Db;
  log: Pick<Log, 'info' | 'warn'>;
  /** AtlasOS runs the model, and it runs or loads now */
  running(): boolean;
  /** somebody is being answered: Atlas, an agent, a chat */
  busy(): boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** may go to sleep by itself */
  auto(): boolean;
  /** a running app of AtlasOS, other than the model, that needs the graphics card */
  app(): { id: string; name: string } | undefined;
  /** load of the graphics card, when it was measured while the model did nothing */
  load(): number | undefined;
  users(): Promise<GpuUser[] | undefined>;
  alive(pid: number): boolean;
  changed(): void;
}

export const times = {
  /** the model finishes what it is doing, but not for longer than this */
  finishMs: 2 * 60_000,
  /** nothing asked for this long: it is done (an agent pauses between two steps) */
  quietMs: 4000,
  /** a program has to need the graphics card for this long */
  needMs: 15_000,
  /** and be done for this long before the model comes back */
  freeMs: 30_000,
  /** how often a program that is still there is looked at */
  lookMs: 60_000,
  stepMs: 500,
};
/** load from which it is worth asking who causes it */
const LOAD_PCT = 20;
/** a program that is still there but holds no more than this is done with the graphics card */
const HELD_GB = 0.8;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createSleep(d: Deps) {
  d.db.migrate('local-sleep', ['CREATE TABLE model_sleep (one INTEGER PRIMARY KEY CHECK (one = 1), json TEXT NOT NULL)']);
  const row = d.db.get<{ json: string }>('SELECT json FROM model_sleep');
  let state: Asleep | undefined = row ? JSON.parse(row.json) : undefined;
  let moving: Promise<void> | undefined;
  let ticking = false;
  let suspect: { pid: number; at: number } | undefined;
  let freeSince: number | undefined;
  let lookedAt = 0;
  let held = true;
  /** woken by the owner although these use the graphics card: they do not send it back to sleep */
  const tolerated = new Set<string | number>();

  function set(next: Asleep | undefined) {
    state = next;
    freeSince = suspect = undefined;
    lookedAt = 0;
    held = true;
    if (next) d.db.run('INSERT INTO model_sleep (one, json) VALUES (1, ?) ON CONFLICT (one) DO UPDATE SET json = excluded.json', JSON.stringify(next));
    else d.db.run('DELETE FROM model_sleep');
    d.changed();
  }

  /** One change at a time; the later one waits. */
  function move(job: () => Promise<void>): Promise<void> {
    const before = moving ?? Promise.resolve();
    const mine = before.catch(() => {}).then(job).finally(() => { if (moving === mine) moving = undefined; });
    moving = mine;
    return mine;
  }

  async function finished() {
    const end = Date.now() + times.finishMs;
    let quiet = Date.now();
    while (Date.now() < end) {
      // asked right before deciding: a pause can take much longer than it should when the computer is loaded
      if (d.busy()) quiet = Date.now();
      else if (Date.now() - quiet >= times.quietMs) return;
      await pause(times.stepMs);
    }
  }

  function sleep(next: Omit<Asleep, 'since'>): Promise<void> {
    // from now on nobody new is sent to it
    const mine = { ...next, since: Date.now() };
    set(mine);
    if (next.why === 'owner') tolerated.clear();
    return move(async () => {
      if (state !== mine) return;
      if (d.running()) {
        await finished();
        if (state !== mine) return;
        try {
          await d.stop();
        } catch (e) {
          if (d.running()) { if (state === mine) set(undefined); throw e; }
          d.log.warn(`local model, sleep: ${(e as Error).message}`);
        }
      }
      d.log.info(`the local model sleeps${mine.by ? ` while ${mine.by} uses the graphics card` : mine.until ? ` until ${new Date(mine.until).toLocaleTimeString()}` : ''}`);
    });
  }

  function wake(): Promise<void> {
    const before = state;
    const app = d.app();
    if (app) tolerated.add(app.id);
    if (before?.pid) tolerated.add(before.pid);
    set(undefined);
    return move(async () => {
      if (state || d.running()) return;
      d.log.info('the local model wakes up');
      try {
        await d.start();
      } catch (e) {
        // the owner kept the other app: it comes back once that one is done
        if (before?.why === 'gpu' && !state && !d.running()) { tolerated.clear(); set(before); }
        throw e;
      }
    });
  }

  /** What still needs the graphics card, so the model stays asleep. */
  async function inUse(s: Asleep): Promise<Partial<Asleep> | undefined> {
    const app = d.app();
    if (app) return { by: app.name, app: app.id, pid: undefined };
    const alive = !!s.pid && d.alive(s.pid);
    if (alive && Date.now() - lookedAt < times.lookMs) return held ? s : undefined;
    if (!alive && (d.load() ?? 0) < LOAD_PCT) return undefined;
    lookedAt = Date.now();
    const users = await d.users();
    // it does not say: a program that is still there counts
    held = alive && (!users || users.some((u) => u.pid === s.pid && u.memGb > HELD_GB));
    if (held) return s;
    const other = users?.find(needsGpu);
    return other && { by: other.name, pid: other.pid, app: undefined };
  }

  async function lookAsleep(s: Asleep) {
    // started by hand, under Apps for example
    if (d.running()) { set(undefined); return; }
    if (s.why === 'owner' && (!s.until || Date.now() < s.until)) return;
    const use = await inUse(s);
    if (state !== s) return;
    if (use) {
      freeSince = undefined;
      if (s.why === 'owner' || use.by !== s.by || use.pid !== s.pid || use.app !== s.app) {
        const seen = { lookedAt, held };
        set({ why: 'gpu', since: s.since, by: use.by, app: use.app, pid: use.pid });
        ({ lookedAt, held } = seen);
      }
      return;
    }
    freeSince ??= Date.now();
    if (s.why === 'gpu' && Date.now() - freeSince < times.freeMs) return;
    await wake();
  }

  async function lookAwake() {
    const app = d.app();
    for (const t of tolerated) if (typeof t === 'number' ? !d.alive(t) : app?.id !== t) tolerated.delete(t);
    if (!d.auto() || !d.running() || d.busy()) { suspect = undefined; return; }
    if (app && !tolerated.has(app.id)) { await sleep({ why: 'gpu', by: app.name, app: app.id }); return; }
    if ((d.load() ?? 0) < LOAD_PCT) { suspect = undefined; return; }
    const user = (await d.users())?.filter((u) => needsGpu(u) && !tolerated.has(u.pid)).sort((a, b) => b.utilPct - a.utilPct)[0];
    if (state || moving) return;
    if (!user) { suspect = undefined; return; }
    if (suspect?.pid !== user.pid) { suspect = { pid: user.pid, at: Date.now() }; return; }
    if (Date.now() - suspect.at >= times.needMs && !d.busy()) await sleep({ why: 'gpu', by: user.name, pid: user.pid });
  }

  return {
    state: () => state,
    moving: () => !!moving,
    sleep,
    wake,
    /** Called every few seconds. */
    async tick() {
      if (ticking || moving) return;
      ticking = true;
      try {
        await (state ? lookAsleep(state) : lookAwake());
      } catch (e) {
        d.log.warn(`local model, sleep: ${(e as Error).message}`);
      } finally {
        ticking = false;
      }
    },
  };
}

const clock = (t: number) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

/** Why it does not answer, in plain words. */
export const asleepText = (s: Asleep) => s.why === 'gpu'
  ? `The local model sleeps while ${s.by ?? 'another program'} uses the graphics card, and wakes up by itself afterwards.`
  : s.until ? `The local model sleeps until ${clock(s.until)}.` : 'The local model sleeps until you wake it.';
