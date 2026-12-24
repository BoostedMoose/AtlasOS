// What AtlasOS keeps on the disk: how much each thing takes, and what goes by itself after some time.
// Other modules add their own part through the `storage` service; this one brings runs, files, the log and the folders.
import { existsSync, readdirSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Json } from '@atlas/protocol';
import { DATA_DIR, ROOT } from '../../kernel/config.ts';
import { defineModule } from '../../kernel/module.ts';
import type { StoragePart } from '../../kernel/services.ts';
import { folderSize, testLeftovers } from './folders.ts';

const DAY = 86_400_000;
/** what is past its time is looked for this often */
const CHECK_MS = 6 * 3_600_000;

export default defineModule({
  id: 'storage',
  name: 'Storage',
  description: 'What AtlasOS keeps on the disk, and removing it after some time.',
  order: 1,
  setup(ctx) {
    const { db, store } = ctx;
    const parts = new Map<string, StoragePart>();
    const part = (p: StoragePart) => { parts.set(p.id, p); };
    ctx.provide('storage', { part });

    const sum = (sql: string, ...params: unknown[]) => {
      const r = db.get<{ n: number; b: number | null }>(sql, ...params);
      return { bytes: r?.b ?? 0, count: r?.n ?? 0 };
    };
    /** runs with their steps; the count is that of the runs */
    const runs = (own: boolean) => sum(
      `SELECT (SELECT count(*) FROM sessions WHERE json_extract(json, '$.controllable') = ?1) n,
        (SELECT sum(length(json)) FROM items WHERE session IN (SELECT id FROM sessions WHERE json_extract(json, '$.controllable') = ?1)) b`, own ? 1 : 0);
    part({
      id: 'runs', name: 'Runs of your agents', about: 'The steps of every run AtlasOS started. The entry in the list and the task report stay.',
      usage: () => runs(true), clean: ({ own }) => (own ? store.forgetSteps(own, true) : 0),
    });
    part({
      id: 'observed', name: 'Runs seen from outside', about: 'Copies of runs in VS Code or a terminal. The originals belong to Claude Code and Codex and are not touched.',
      usage: () => runs(false), clean: ({ observed }) => (observed ? store.forgetSteps(observed, false) : 0),
    });
    part({
      id: 'attachments', name: 'Pictures and files in messages', about: 'They go together with the run, chat or message they belong to.',
      usage: () => folderSize(join(DATA_DIR, 'attachments')),
    });
    part({
      id: 'questions', name: 'Settled questions', about: 'Approvals and notices you have answered. Removed as late as the steps of your own runs.',
      usage: () => sum("SELECT count(*) n, sum(length(json)) b FROM attention WHERE state <> 'open'"), clean: ({ own }) => (own ? store.pruneSettled(own) : 0),
    });
    part({
      id: 'events', name: 'Log', about: 'What happened when. Single tool calls and file changes go after 14 days, the rest stays.',
      usage: () => sum('SELECT count(*) n, sum(length(type) + length(coalesce(text, \'\')) + length(coalesce(data, \'\')) + 40) b FROM events'),
    });
    part({
      id: 'copies', name: 'Working copies of projects', about: 'One per mandate or proposal that has not been put away. You remove them where they are listed, because work may be in them.',
      usage: async () => ({ bytes: (await folderSize(join(DATA_DIR, 'harness', 'worktrees'))).bytes }),
    });
    part({
      id: 'backups', name: 'Backups', about: 'Folders named backup-… in the data folder. Of its own daily ones AtlasOS keeps the last 7 and one for each of 4 weeks; others stay until you remove them.',
      usage: async () => {
        const names = existsSync(DATA_DIR) ? readdirSync(DATA_DIR).filter((n) => n.startsWith('backup-')) : [];
        const sizes = await Promise.all(names.map((n) => folderSize(join(DATA_DIR, n))));
        return { bytes: sizes.reduce((a, s) => a + s.bytes, 0), count: names.length };
      },
    });
    part({
      id: 'tools', name: 'Programs AtlasOS brought along', about: 'Its own llama.cpp, Kiwix and Node, in the folder .tools. They are needed.',
      usage: async () => ({ bytes: (await folderSize(join(ROOT, '.tools'))).bytes }),
    });
    part({
      id: 'model', name: 'Local model', about: 'The model file you chose in Settings → Models. It lies where you put it.',
      usage: async () => {
        const { file } = ctx.config.value.providers.local;
        return { bytes: file ? await stat(file).then((s) => s.size, () => 0) : 0 };
      },
    });
    part({
      id: 'tests', name: 'Leftovers of tests', about: 'Temporary folders of test runs that were broken off.',
      usage: async () => {
        const dirs = testLeftovers(tmpdir());
        const sizes = await Promise.all(dirs.map((d) => folderSize(d)));
        return { bytes: sizes.reduce((a, s) => a + s.bytes, 0), count: dirs.length };
      },
      clean: async () => {
        const dirs = testLeftovers(tmpdir());
        for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
        return dirs.length;
      },
    });

    let cleaning: Promise<{ removed: { id: string; name: string; count: number }[]; freed: number }> | undefined;
    const clean = () => cleaning ??= (async () => {
      const { observedDays, ownDays } = ctx.config.value.storage;
      const ago = (days: number) => (days ? Date.now() - days * DAY : 0);
      const limits = { observed: ago(observedDays), own: ago(ownDays) };
      const removed: { id: string; name: string; count: number }[] = [];
      for (const p of parts.values()) {
        try {
          const count = (await p.clean?.(limits)) ?? 0;
          if (count) removed.push({ id: p.id, name: p.name, count });
        } catch (e) { ctx.log.warn(`${p.name}: not cleaned up:`, (e as Error).message); }
      }
      store.pruneEvents();
      const freed = db.compact();
      if (removed.length || freed) ctx.log.info(`cleaned up: ${removed.map((r) => `${r.name} ${r.count}`).join(', ') || 'nothing past its time'}; ${Math.round(freed / 1024)} KB of the database given back`);
      return { removed, freed };
    })().finally(() => { cleaning = undefined; });

    ctx.action({
      name: 'storage.usage',
      description: 'How much disk space AtlasOS uses and for what, in bytes, and how long runs are kept.',
      handler: async () => {
        const list = await Promise.all([...parts.values()].map(async (p) => {
          const u = await Promise.resolve(p.usage()).catch(() => ({ bytes: 0 }) as { bytes: number; count?: number });
          return { id: p.id, name: p.name, about: p.about, bytes: u.bytes, count: u.count ?? null, cleans: !!p.clean };
        }));
        const data = await folderSize(DATA_DIR);
        return { parts: list, data: { path: DATA_DIR, bytes: data.bytes, spare: db.spare() }, keep: { ...ctx.config.value.storage } } as unknown as Json;
      },
    });
    ctx.action({
      name: 'storage.clean',
      description: 'Remove now what is past its time (Settings → Storage), instead of waiting for the next check.',
      audience: 'owner',
      handler: async () => (await clean()) as unknown as Json,
    });

    const timer = setInterval(() => void clean(), CHECK_MS);
    // not while everything is starting
    const first = setTimeout(() => void clean(), 60_000);
    timer.unref();
    first.unref();
    ctx.onStop(async () => { clearInterval(timer); clearTimeout(first); await cleaning?.catch(() => {}); });
  },
});
