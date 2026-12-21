// Reports how long AtlasOS has been running and what is on the map.
import { defineModule } from '../../apps/server/src/kernel/module.ts';
import { formatUptime } from './uptime.ts';

export default defineModule({
  id: 'status',
  name: 'Status',
  description: 'Tells how long AtlasOS has been running and what is loaded.',
  setup(ctx) {
    const startedAt = new Date();
    ctx.action({
      name: 'atlas.status',
      description: 'How long AtlasOS has been running (start time, uptime) and how many things are on the map per kind.',
      params: { type: 'object', properties: {} },
      handler: () => {
        const ms = Math.max(0, Date.now() - startedAt.getTime());
        const counts: Record<string, number> = {};
        for (const t of ctx.store.things.values()) counts[t.kind] = (counts[t.kind] ?? 0) + 1;
        return {
          startedAt: startedAt.toISOString(),
          uptimeSeconds: Math.floor(ms / 1000),
          uptime: formatUptime(ms),
          thingsByKind: counts,
        };
      },
    });
  },
});
