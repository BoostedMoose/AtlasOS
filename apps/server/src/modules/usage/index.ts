// Token use: every model call AtlasOS makes is counted here, whoever made it. The providers report to the `usage`
// service; runs started outside AtlasOS are not counted (the limits of the subscription include them).
import type { Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import { defineModule } from '../../kernel/module.ts';
import { Ledger } from './ledger.ts';

export default defineModule({
  id: 'usage',
  name: 'Token use',
  description: 'Counts the tokens Claude, Codex and the local model read and write for AtlasOS.',
  order: 2,
  setup(ctx) {
    const ledger = new Ledger(ctx.db);
    ledger.prune();
    ctx.provide('usage', {
      // counting must never get in the way of an answer
      add: (u) => { try { ledger.add(u); } catch (e) { ctx.log.warn('tokens not counted:', (e as Error).message); } },
    });
    ctx.action({
      name: 'usage.get',
      description: 'Tokens used through AtlasOS per day, provider, model and purpose. read includes cached.',
      params: { type: 'object', properties: { days: { type: 'number', description: 'last days, today included; default 1' } } },
      handler: ({ days }) => {
        const n = days === undefined || days === null ? 1 : Math.floor(Number(days));
        if (!(n >= 1 && n <= 366)) throw new ActionError('"days" must be between 1 and 366.');
        return { begun: ledger.begun(), rows: ledger.list(n) } as unknown as Json;
      },
    });
  },
});
