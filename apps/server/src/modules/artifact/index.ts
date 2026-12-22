// The artifact tile: one thing, large, in front of the owner. Atlas opens files and articles in it and draws into it;
// nothing drawn is saved until the owner keeps it (sheet.put, from the browser). Proposed changes to a file: file.propose.
import type { Artifact, Json, Sheet } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { defineModule } from '../../kernel/module.ts';
import { newId } from '../../kernel/store.ts';
import { checkDrawing, DRAWN, FORMATS } from './drawing.ts';

const str = (v: Json | undefined) => (typeof v === 'string' ? v.trim() : '');

export default defineModule({
  id: 'artifact',
  name: 'Artifact tile',
  description: 'Shows one file, article or drawing large in front of the owner.',
  order: 60,
  setup(ctx) {
    const show = (artifact: Artifact) => ctx.store.ui({ c: 'artifact', artifact });
    const screenOnly = (caller: Caller) => {
      if (caller.kind === 'agent') throw new ActionError('Only the owner and Atlas put something into the artifact tile. Publish a sheet instead: .atlas/sheets/.');
    };

    ctx.action({
      name: 'artifact.open',
      description: 'Show the owner one thing large, in the artifact tile: a file, a full article of the offline encyclopedia, or a sheet. Give exactly one of path, article, sheet.',
      params: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'full path of a file (file.search finds it)' },
          article: { type: 'string', description: 'title of the article, or a ref from knowledge.search' },
          sheet: { type: 'string', description: 'sheet id from sheet.list' },
        },
      },
      handler: async (p, caller): Promise<Json> => {
        screenOnly(caller);
        const path = str(p.path), article = str(p.article), sheet = str(p.sheet);
        if ([path, article, sheet].filter(Boolean).length !== 1) throw new ActionError('Give exactly one of "path", "article" and "sheet".');
        if (path) {
          const r = (await ctx.actions.call('file.peek', { path, chars: 200 }, caller)) as { path: string; name: string };
          show({ kind: 'file', path: r.path });
          return { shown: r.path };
        }
        if (article) {
          const k = ctx.use('knowledge');
          if (!k?.available()) throw new ActionError('The offline encyclopedia is not running. Settings → Knowledge says why.');
          const r = await k.read(article, 500);
          show({ kind: 'article', title: r.title, url: r.url });
          return { shown: r.title, start: r.text.slice(0, 400), note: 'The owner sees the full article now.' };
        }
        const s = (await ctx.actions.call('sheet.get', { id: sheet }, caller)) as unknown as Sheet;
        show({ kind: 'sheet', sheet: s });
        return { shown: s.title };
      },
    });

    ctx.action({
      name: 'artifact.draw',
      description: `Draw something for the owner in the artifact tile. You give the content, AtlasOS does layout and colours. Not saved until the owner keeps it; draw again to change it. Content by template: ${DRAWN.map((t) => `${t} ${FORMATS[t]}`).join('; ')}. At most about 25 entries, short labels.`,
      params: {
        type: 'object',
        properties: {
          template: { type: 'string', enum: DRAWN, description: 'kind of drawing' },
          title: { type: 'string', description: 'one line: what it shows' },
          content: { type: 'object', description: 'content of the template; for notes { text }' },
        },
        required: ['template', 'title', 'content'],
      },
      handler: (p, caller) => {
        screenOnly(caller);
        const template = str(p.template), title = str(p.title).slice(0, 200);
        if (!title) throw new ActionError('"title" is missing: one line that says what the drawing shows.');
        const r = checkDrawing(template, p.content);
        if ('problem' in r) throw new ActionError(r.problem);
        const sheet: Sheet = { id: newId('drawn'), template: template as Sheet['template'], title, thing: '', author: 'Atlas', updatedAt: Date.now(), content: r.content };
        show({ kind: 'sheet', sheet, temporary: true });
        return { drawn: title, note: 'The owner sees it now and can keep it in a project.' };
      },
    });
  },
});
