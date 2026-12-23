// Dictation: the browser records, this computer turns the recording into text, and the text goes back into the field
// it was spoken for. Nothing leaves the computer, and the recording is deleted as soon as it was read.
import { randomUUID } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import { defineModule } from '../../kernel/module.ts';
import { buildFor, downloadMb, findWhisper, installWhisper, transcribe } from './whisper.ts';
import { MAX_BYTES, MAX_SECONDS, readWav } from './wav.ts';

/** undefined: larger than a recording may be */
async function collect(body: Readable): Promise<Buffer | undefined> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of body) {
    size += (part as Buffer).length;
    if (size > MAX_BYTES) return undefined;
    parts.push(part as Buffer);
  }
  return Buffer.concat(parts);
}

export default defineModule({
  id: 'dictation',
  name: 'Dictation',
  description: 'Turns what the owner says into text, on this computer.',
  setup(ctx) {
    const dir = ctx.dataDir();
    // recordings a crash left behind
    for (const n of readdirSync(dir)) if (n.endsWith('.wav')) rmSync(join(dir, n), { force: true });

    let installing: Promise<void> | undefined;
    let step = '';
    let problem = '';
    const status = () => ({ installed: !!findWhisper(), installing: !!installing, step, problem, supported: !!buildFor(), downloadMb: downloadMb(), maxSeconds: MAX_SECONDS });

    ctx.action({
      name: 'dictation.status',
      description: 'Whether dictation is installed, and how far an installation is.',
      audience: 'owner',
      handover: false,
      handler: () => status() as unknown as Json,
    });
    ctx.action({
      name: 'dictation.install',
      description: 'Download the speech recognition (whisper.cpp and its model) into .tools/whisper. It goes on in the background; dictation.status says how far it is.',
      audience: 'owner',
      handover: false,
      handler: () => {
        if (!installing && !findWhisper()) {
          problem = '';
          step = 'Starting the download ...';
          installing = installWhisper((t) => { step = t; ctx.log.info(t); })
            .then(() => { step = ''; }, (e) => { problem = (e as Error).message; ctx.log.warn('installation failed:', problem); })
            .finally(() => { installing = undefined; });
        }
        return status() as unknown as Json;
      },
    });

    const stopping = new AbortController();
    ctx.onStop(() => stopping.abort());
    /** one at a time: each uses most of the processor */
    let last: Promise<unknown> = Promise.resolve();

    ctx.http.route('POST', '/api/dictation', async (req, reply) => {
      const whisper = findWhisper();
      if (!whisper) throw new ActionError('Dictation is not installed yet.');
      const wav = await collect((req.body ?? req.raw) as Readable);
      if (!wav) return reply.code(413).send({ ok: false, error: `The recording is longer than ${MAX_SECONDS / 60} minutes.` });
      const heard = readWav(wav);
      if (!heard) throw new ActionError('This is not a recording AtlasOS can read.');
      if (heard.silent) return { text: '' };

      const gone = new AbortController();
      reply.raw.on('close', () => { if (!reply.raw.writableFinished) gone.abort(); });
      const signal = AbortSignal.any([gone.signal, stopping.signal]);
      const mine = last.then(async () => {
        if (signal.aborted) return '';
        const file = join(dir, `${randomUUID()}.wav`);
        try {
          await writeFile(file, wav, { mode: 0o600 });
          return await transcribe(whisper, file, signal);
        } finally {
          await rm(file, { force: true, maxRetries: 5, retryDelay: 100 });
        }
      });
      last = mine.catch(() => {});
      try {
        return { text: await mine };
      } catch (e) {
        if (signal.aborted) return { text: '' };
        throw new ActionError(`The recording could not be turned into text: ${(e as Error).message}.`);
      }
    }, { raw: true });
  },
});
