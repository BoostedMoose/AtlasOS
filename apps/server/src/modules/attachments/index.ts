// Files and pictures the owner adds to messages: upload, serving, and the `attachments` service the chats, Atlas and
// the agents use to hand them to a model.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import type { FastifyReply } from 'fastify';
import type { Attachment, Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import { DATA_DIR } from '../../kernel/config.ts';
import type { PlaceConfig } from '../../kernel/config.ts';
import { defineModule } from '../../kernel/module.ts';
import { GuardError, PlaceGuard } from '../files/guard.ts';
import { AttachmentStore, GIVE_UP_BYTES, MAX_BYTES, TooLarge } from './store.ts';

/** How an attachment is answered: pictures inline, everything else only as a download, nothing ever as a page. */
export function serveHeaders(a: Attachment): Record<string, string> {
  const inline = a.kind === 'image';
  return {
    'Content-Type': inline ? a.mime : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${a.name.replace(/[^\x20-\x7e]|["\\%;]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(a.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    'Content-Length': String(a.size),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, max-age=86400, immutable',
  };
}

export default defineModule({
  id: 'attachments',
  name: 'Attachments',
  description: 'Files and pictures added to messages for Atlas, chats and agents.',
  order: 5,
  async setup(ctx) {
    const store = new AttachmentStore(ctx.db, ctx.dataDir());
    ctx.provide('attachments', store);
    ctx.store.onSessionGone((id) => store.release(`session:${id}`));
    await store.tidy();
    const sweep = () => { store.sweep().catch((e) => ctx.log.warn('old uploads could not be removed:', (e as Error).message)); };
    sweep();
    const timer = setInterval(sweep, 3_600_000);
    ctx.onStop(() => clearInterval(timer));

    ctx.http.route('POST', '/api/attachments', async (req, reply) => {
      const tooLarge = () => reply.code(413).send({ ok: false, error: new TooLarge().message });
      if (Number(req.headers['content-length']) > GIVE_UP_BYTES) return tooLarge();
      const { name } = req.query as { name?: string };
      try {
        return await store.add(typeof name === 'string' ? name : '', (req.body ?? req.raw) as Readable);
      } catch (e) {
        if (e instanceof TooLarge) return tooLarge();
        throw e;
      }
    }, { raw: true });

    ctx.http.route('GET', '/api/attachments/:id', async (req, reply): Promise<FastifyReply> => {
      const a = store.get((req.params as { id: string }).id);
      const there = a && (await stat(store.file(a.id)).then(() => true, () => false));
      if (!a || !there) return reply.code(404).send({ ok: false, error: 'There is no such attachment.' });
      return reply.headers(serveHeaders(a)).send(createReadStream(store.file(a.id)));
    });

    const guard = new PlaceGuard<PlaceConfig>(() => ctx.config.value.places, () => [resolve(DATA_DIR)], (real) => ctx.use('policy')?.zoneOf(real));
    ctx.action({
      name: 'attachment.fromFile',
      description: 'Make an attachment for a message from a file inside a registered place.',
      audience: 'owner',
      params: { type: 'object', properties: { path: { type: 'string', description: 'full path of the file' } }, required: ['path'] },
      handler: async (p, caller) => {
        if (caller.kind !== 'owner' || caller.via) throw new ActionError('Only the owner can attach files to a message.');
        try {
          const { real, path } = await guard.resolve(p.path, { caller: caller.kind });
          const st = await stat(real);
          if (!st.isFile()) throw new ActionError('That is a folder, not a file.');
          if (st.size > MAX_BYTES) throw new TooLarge();
          return (await store.add(basename(path), createReadStream(real))) as unknown as Json;
        } catch (e) {
          if (e instanceof GuardError) throw new ActionError(e.message);
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new ActionError('That file does not exist.');
          throw e;
        }
      },
    });
  },
});
