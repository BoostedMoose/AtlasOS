// Once a day a backup of what cannot be made anew: the database, the settings and the owner's rules (backup.ts).
// Putting one back is done by hand, with AtlasOS switched off: docs/BUILD.md, "Starting, keeper, fallback, backups".
import { join } from 'node:path';
import type { Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import { CONFIG_FILE, DATA_DIR, ROOT } from '../../kernel/config.ts';
import { defineModule } from '../../kernel/module.ts';
import { folderSize } from '../storage/folders.ts';
import { backups, dayOf, makeBackup, tidy } from './backup.ts';

/** not while everything is starting */
const FIRST_MS = 5 * 60_000;
const LOOK_MS = 3_600_000;

export default defineModule({
  id: 'backup',
  name: 'Backups',
  description: 'Backs up the database, the settings and the rules once a day.',
  setup(ctx) {
    const harness = process.env.ATLAS_HARNESS ?? join(ROOT, 'harness');
    const files = [
      { name: 'atlas.config.json', from: CONFIG_FILE },
      ...['policy.json', 'policy.local.json'].map((name) => ({ name, from: join(harness, name) })),
    ];
    let going: ReturnType<typeof makeBackup> | undefined;
    const make = () => going ??= makeBackup(DATA_DIR, files).then((b) => {
      const gone = tidy(DATA_DIR);
      ctx.log.info(`${b.name} made${gone.length ? `, ${gone.join(', ')} removed` : ''}`);
      ctx.store.clear('backup:failed');
      return b;
    }).finally(() => { going = undefined; });

    const daily = () => {
      if (backups(DATA_DIR).some((b) => b.day === dayOf())) return;
      make().catch((e) => {
        ctx.log.error('failed:', e);
        const last = backups(DATA_DIR)[0];
        ctx.store.notice('The daily backup failed', `${(e as Error).message}. ${last ? `The newest backup is from ${last.day}.` : 'There is no backup yet.'} AtlasOS tries again every hour.`, undefined, { level: 2, key: 'backup:failed' });
      });
    };
    const first = setTimeout(daily, FIRST_MS);
    const timer = setInterval(daily, LOOK_MS);
    first.unref();
    timer.unref();
    ctx.onStop(async () => { clearTimeout(first); clearInterval(timer); await going?.catch(() => {}); });

    ctx.action({
      name: 'backup.now',
      description: 'Back up the database, the settings and the rules of AtlasOS now. Replaces the backup of today, if there is one.',
      handler: async () => {
        try { return (await make()) as unknown as Json; } catch (e) { throw new ActionError(`The backup failed: ${(e as Error).message}`); }
      },
    });
    ctx.action({
      name: 'backup.list',
      description: 'The backups AtlasOS has made of its database, settings and rules, the newest first, with their size.',
      handler: async () => (await Promise.all(backups(DATA_DIR).map(async (b) => ({ ...b, bytes: (await folderSize(join(DATA_DIR, b.name))).bytes })))) as unknown as Json,
    });
  },
});
