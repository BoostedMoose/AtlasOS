// Fetching one large file: it goes on where it stopped, also after a restart, and counts only once its SHA-256 matches.
// Until then it is called <name>.part, so nothing half-finished is taken for a model or an archive.
import { createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';
import { createReadStream, renameSync, rmSync, statSync } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { Part } from './sources.ts';

/** Trying again would not help. */
export class Hopeless extends Error {}

export interface Fetching {
  signal: AbortSignal;
  /** bytes of this file that are there */
  got(bytes: number): void;
  /** a silent connection is given up after this long */
  stallMs?: number;
  /** pause before try n, in ms */
  wait?(fails: number): number;
}

const TRIES = 8;
const sizeOf = (p: string) => { try { return statSync(p).size; } catch { return undefined; } };

async function read(file: string, hash: Hash, signal: AbortSignal) {
  for await (const chunk of createReadStream(file, { signal, highWaterMark: 1 << 20 })) hash.update(chunk as Buffer);
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(t); reject(signal.reason); };
  const t = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  signal.addEventListener('abort', stop, { once: true });
});

/** Resolves when the file lies complete and checked in `dir`; true: it was fetched, false: it had been there. */
export async function fetchPart(part: Part, dir: string, o: Fetching): Promise<boolean> {
  const to = join(dir, part.name);
  const tmp = `${to}.part`;
  await mkdir(dir, { recursive: true });
  o.signal.throwIfAborted();
  const there = sizeOf(to);
  if (there !== undefined) {
    const hash = createHash('sha256');
    if (there === part.size) await read(to, hash, o.signal);
    if (there !== part.size || hash.digest('hex') !== part.sha256) throw new Hopeless(`Another file called ${part.name} lies in ${dir} already. Move it away, then try again.`);
    o.got(part.size);
    return false;
  }

  let hash = createHash('sha256');
  let have = sizeOf(tmp) ?? 0;
  if (have > part.size) { rmSync(tmp); have = 0; }
  if (have) await read(tmp, hash, o.signal);
  o.got(have);

  let fails = 0;
  while (have < part.size) {
    const stall = new AbortController();
    const timer = setTimeout(() => stall.abort(new Error('the connection went silent')), o.stallMs ?? 60_000);
    const before = have;
    // not for appending: Windows does not cut off a file opened that way
    const file = await open(tmp, sizeOf(tmp) === undefined ? 'w' : 'r+');
    try {
      const res = await fetch(part.url, { signal: AbortSignal.any([o.signal, stall.signal]), headers: have ? { range: `bytes=${have}-` } : {} });
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw new Hopeless(`${part.name} is not available any more (${res.status}).`);
      if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
      if (have && res.status !== 206) {
        // this server cannot continue: from the start
        await file.truncate(0);
        have = 0;
        hash = createHash('sha256');
      } else if (have && !res.headers.get('content-range')?.startsWith(`bytes ${have}-`)) throw new Error('the server sent another part of the file');
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        timer.refresh();
        if (have + chunk.length > part.size) {
          await file.truncate(0);
          throw new Hopeless(`${part.name} is larger than published; it was thrown away.`);
        }
        for (let at = 0; at < chunk.length;) at += (await file.write(chunk, at, chunk.length - at, have + at)).bytesWritten;
        hash.update(chunk);
        have += chunk.length;
        o.got(have);
      }
      if (have < part.size) throw new Error('the connection ended early');
    } catch (e) {
      o.signal.throwIfAborted();
      if (e instanceof Hopeless) throw e;
      if ((e as NodeJS.ErrnoException).code === 'ENOSPC') throw new Hopeless('The drive is full. Free some space, then go on.');
      // a write that broke off may have left bytes that are not counted
      await file.truncate(have);
      fails = have > before ? 1 : fails + 1;
      if (fails >= TRIES) throw new Error(`The connection failed ${TRIES} times (${(e as Error).message}). What is there is kept; go on when the internet works again.`);
      await pause(o.wait?.(fails) ?? Math.min(60_000, 1000 * 2 ** fails), o.signal);
    } finally {
      clearTimeout(timer);
      await file.close();
    }
  }
  if (hash.digest('hex') !== part.sha256) {
    rmSync(tmp, { force: true });
    throw new Hopeless(`The checksum of ${part.name} does not match the published one; it was thrown away.`);
  }
  renameSync(tmp, to);
  return true;
}
