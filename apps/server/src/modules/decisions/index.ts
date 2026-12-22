// Open decision sheets belong in front of the owner: each one becomes an attention item whose buttons are the
// sheet's options. Choosing there is the same as choosing in the sheet (sheet.decide).
import type { Json, Sheet } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';

const attentionId = (sheet: string) => `decision:${sheet}`;
let offerSheet: ((id: string) => Promise<void>) | undefined;

export default defineModule({
  id: 'decisions',
  name: 'Decisions',
  description: 'Puts open decision sheets into the attention queue.',
  order: 200,
  setup(ctx) {
    const { store } = ctx;

    async function offer(sheetId: string) {
      const sheet = (await ctx.call('sheet.get', { id: sheetId }).catch(() => null)) as unknown as Sheet | null;
      const id = attentionId(sheetId);
      // a sheet that cannot be read right now (its place is offline) keeps its item
      if (!sheet) return;
      if (sheet.template !== 'decision' || sheet.decision) { store.withdrawAttention(id); return; }
      const content = (sheet.content ?? {}) as { question?: string; context?: string; recommend?: string; why?: string; options?: Json[] };
      const options = (Array.isArray(content.options) ? content.options : []).slice(0, 6).map((o, i) => {
        const obj = (o && typeof o === 'object' && !Array.isArray(o) ? o : { title: String(o) }) as Record<string, Json>;
        const letter = String(obj.id ?? String.fromCharCode(65 + i));
        return { id: letter, label: `${letter}: ${String(obj.title ?? obj.label ?? letter)}`.slice(0, 60), recommended: letter === content.recommend };
      });
      if (options.length < 2) { store.withdrawAttention(id); return; }
      const { answer } = store.ask({
        id, kind: 'decision', thing: sheet.thing,
        title: content.question ?? sheet.title,
        detail: [content.context, content.recommend ? `Recommended: ${content.recommend}${content.why ? ` (${content.why})` : ''}` : ''].filter(Boolean).join('\n\n'),
        options: options.map((o) => ({ id: o.id, label: o.label, style: o.recommended ? ('primary' as const) : ('plain' as const) })),
        data: { sheet: sheetId },
      });
      const choice = await answer;
      if (choice === 'withdrawn') return;
      await ctx.call('sheet.decide', { id: sheetId, option: choice }, { kind: 'owner' }).catch((e) => store.notice('The decision could not be recorded', (e as Error).message, sheet.thing, { level: 2, key: `decide:${sheetId}` }));
    }

    offerSheet = offer;
    store.on('sheet.published', (e) => {
      if (e.data?.template === 'decision' && typeof e.data.sheet === 'string') void offer(e.data.sheet);
    });
    for (const type of ['sheet.decided', 'sheet.removed']) {
      store.on(type, (e) => {
        if (typeof e.data?.sheet === 'string') store.withdrawAttention(attentionId(e.data.sheet));
      });
    }
  },
  async ready(ctx) {
    // decisions that were already open when the server started
    const sheets = (await ctx.call('sheet.list', {}).catch(() => [])) as unknown as Sheet[];
    for (const s of Array.isArray(sheets) ? sheets : []) {
      if (s.template === 'decision') void offerSheet?.(s.id);
    }
  },
});
