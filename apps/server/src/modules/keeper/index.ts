// What the keeper (keeper.ts, the process that starts this server) has to tell the owner: that the current version did
// not start and an older one runs in its place, or that the server crashed and was started again.
import type { Json } from '@atlas/protocol';
import { DATA_DIR, KEEPER } from '../../kernel/config.ts';
import { defineModule } from '../../kernel/module.ts';
import { filesIn, readJson } from '../../keeper.ts';
import type { Good, KeeperNotice } from '../../keeper.ts';

export default defineModule({
  id: 'keeper',
  name: 'Keeper',
  description: 'Starts AtlasOS again after a crash, and the last good version when the current one does not start.',
  setup(ctx) {
    const files = filesIn(DATA_DIR);
    ctx.action({
      name: 'keeper.status',
      description: 'Whether AtlasOS is started again after a crash, which version runs (the current one, or the last good one because the current one does not start), and what the last good version is.',
      handler: () => {
        const good = readJson<{ good?: Good }>(files.state)?.good;
        return {
          kept: KEEPER.here,
          running: KEEPER.fallback ? 'last good version' : 'current version',
          lastGood: good ? { commit: good.commit, at: good.at } : null,
          notices: (readJson<KeeperNotice[]>(files.notices) ?? []).map((n) => ({ title: n.title, text: n.text })),
        } as unknown as Json;
      },
    });
  },
  ready(ctx) {
    const list = KEEPER.here ? readJson<KeeperNotice[]>(filesIn(DATA_DIR).notices) ?? [] : [];
    // a crash stays until the owner has seen it; the version that runs is a state, and this start says what it is
    if (!list.some((n) => n.key === 'keeper:start')) ctx.store.clear('keeper:start');
    for (const n of list) ctx.store.notice(n.title, n.text, undefined, { key: n.key, level: n.level });
  },
});
