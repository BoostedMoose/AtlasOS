// Chats with any model, beside Atlas: see chats.ts for the rules and tree.ts for how versions are kept.
import type { Json, ParamSchema } from '@atlas/protocol';
import { fitModel } from '../../kernel/modelname.ts';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { Chats, PROVIDERS } from './chats.ts';

const json = (v: unknown) => v as Json;

const made = new WeakMap<ModuleContext, Chats>();

export default defineModule({
  id: 'chats',
  name: 'Chats',
  description: 'Direct conversations with the local model, Claude or Codex. They can search the web, nothing else.',
  order: 20,
  setup(ctx) {
    const chats = new Chats({ db: ctx.db, store: ctx.store, config: ctx.config, use: ctx.use, log: ctx.log, projects: () => ctx.store.byKind('project') });
    made.set(ctx, chats);
    ctx.onStop(() => chats.end());

    const chat = { type: 'string' as const, description: 'chat id from chat.list' };
    const entry = { type: 'string' as const, description: 'entry id from chat.history' };
    const provider = { type: 'string' as const, description: 'which model provider', enum: [...PROVIDERS] };
    const model = { type: 'string' as const, description: 'model id; empty: the default' };
    const think = { type: 'boolean' as const, description: 'reason before answering' };
    const web = { type: 'boolean' as const, description: 'may search the web; default yes' };
    const system = { type: 'string' as const, description: 'standing instruction for the model' };
    const attachments = { type: 'array' as const, items: { type: 'string' as const }, description: 'ids of uploaded files (owner only)' };
    const params = (properties: ParamSchema['properties'], ...required: string[]): ParamSchema => ({ type: 'object', properties, required });

    ctx.action({
      name: 'chat.list',
      description: 'Chats with models, newest first, the owner\'s too; query searches titles and messages.',
      params: params({ query: { type: 'string', description: 'words to look for' }, limit: { type: 'number', description: 'how many (Atlas)' } }),
      handler: (p, c) => chats.list({ query: p.query ? String(p.query) : undefined, limit: p.limit === undefined ? undefined : Number(p.limit) }, c),
    });
    ctx.action({
      name: 'chat.history',
      description: 'Read a chat, latest messages first.',
      params: params({ chat, limit: { type: 'number', description: 'how many messages (Atlas)' }, reasoning: { type: 'boolean', description: 'include the model\'s reasoning (Atlas)' } }, 'chat'),
      handler: (p, c) => chats.history({ chat: p.chat!, limit: p.limit === undefined ? undefined : Number(p.limit), reasoning: p.reasoning === true }, c),
    });
    ctx.action({
      name: 'chat.create',
      asks: true,
      description: 'Open a chat with a model (it can search the web, but has no files and no other tools), for a second opinion or a text. Then use chat.send.',
      params: params({ provider, model, title: { type: 'string', description: 'short title' }, think, web, system }, 'provider'),
      handler: async (p, c) => {
        // a name from Atlas may be outdated; the owner picks from the list
        const model = c.kind !== 'owner' && p.provider && p.model ? (await fitModel(ctx.use, String(p.provider), String(p.model))).model ?? '' : p.model;
        return json(chats.create({ ...p, ...(model === undefined ? {} : { model }) }, c));
      },
    });
    ctx.action({
      name: 'chat.send',
      description: 'Send a message in a chat you started; returns the model\'s answer.',
      params: params({ chat, text: { type: 'string', description: 'the message' }, attachments }, 'chat'),
      handler: (p, c) => chats.send({ chat: p.chat!, text: p.text, attachments: p.attachments }, c),
    });
    ctx.action({
      name: 'chat.stop',
      description: 'Stop the answer being written in a chat; what is there stays.',
      params: params({ chat }, 'chat'),
      handler: (p, c) => chats.stop(p.chat!, c),
    });
    ctx.action({
      name: 'chat.update', audience: 'owner',
      description: 'Change title, model, thinking, web access, instruction, pin or project of a chat; a new model applies from the next answer.',
      params: params({ chat, provider, model, title: { type: 'string', description: 'new title' }, think, web, system, pinned: { type: 'boolean', description: 'keep at the top' }, project: { type: 'string', description: 'project id it stands under in the list; empty: none' } }, 'chat'),
      handler: (p, c) => json(chats.update(p, c)),
    });
    ctx.action({
      name: 'chat.delete', audience: 'owner',
      description: 'Delete a chat with everything in it.',
      params: params({ chat }, 'chat'),
      preview: (p, c) => `${chats.title(p.chat, c)}\nIt cannot be brought back.`,
      handler: (p, c) => chats.delete(p.chat!, c),
    });
    ctx.action({
      name: 'chat.edit', audience: 'owner',
      description: 'Write a new version of a message and have it answered; the old version stays.',
      params: params({ chat, entry, text: { type: 'string', description: 'the new text' }, attachments: { ...attachments, description: 'ids of files; left out: those of the old version (owner only)' } }, 'chat', 'entry'),
      handler: (p, c) => chats.edit({ chat: p.chat!, entry: p.entry!, text: p.text, attachments: p.attachments }, c),
    });
    ctx.action({
      name: 'chat.retry', audience: 'owner',
      description: 'Have a message answered again, optionally by another model just this once; the old answer stays.',
      params: params({ chat, entry, provider, model }, 'chat', 'entry'),
      handler: (p, c) => chats.retry({ chat: p.chat!, entry: p.entry!, provider: p.provider, model: p.model }, c),
    });
    ctx.action({
      name: 'chat.select', audience: 'owner',
      description: 'Show the version of the conversation that contains this entry.',
      params: params({ chat, entry }, 'chat', 'entry'),
      handler: (p, c) => chats.select({ chat: p.chat!, entry: p.entry! }, c),
    });
    ctx.action({
      name: 'chat.models', audience: 'owner',
      description: 'Models that can be used in a chat, by provider.',
      handler: async (_p, c) => json(await chats.models(c)),
    });
  },
  // only now is it known which projects there are
  ready(ctx) {
    const sort = () => made.get(ctx)?.sortOld();
    sort();
    ctx.use('projects')?.onScanned?.(sort);
  },
});
