// Calls to the file system that may never come back. Node has four threads for them, for the whole server, and a call to
// a dead share holds one until the system gives up. So a drive gets one question at a time, one that hangs gets no
// further ones, and what hangs is counted here for everybody.

/** hanging calls, with the drive they were for */
const hanging = new Map<object, string>();
/** drives with an open question */
const open = new Map<string, Promise<unknown>>();

/** with this many calls hanging, nothing new is begun behind the network, nor any folder listed */
export const MAX_HANGING = 2;

export class LateError extends Error {}

export const hangs = (drive: string) => [...hanging.values()].includes(drive);
export const hangingCalls = () => hanging.size;

/** The answer, or undefined when it does not come in time or is an error. */
export function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), ms); });
  return Promise.race([p.catch(() => undefined), late]).finally(() => clearTimeout(timer));
}

/** The answer or its error; a LateError when it does not come in time. Until it does come, it counts as hanging. */
export async function timed<T>(call: Promise<T>, ms: number, drive = ''): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = Symbol();
  const first = await Promise.race([call, new Promise<typeof late>((r) => { timer = setTimeout(() => r(late), ms); })]).finally(() => clearTimeout(timer));
  if (first !== late) return first as T;
  const mark = {};
  hanging.set(mark, drive);
  const back = () => { hanging.delete(mark); };
  call.then(back, back);
  throw new LateError(`no answer within ${ms} ms`);
}

/** One question to a drive, after the ones before it. undefined: no answer in time, or it was not asked because an
 *  earlier one hangs. An error of the question itself is thrown. */
export async function askDrive<T>(drive: string, network: boolean, question: () => Promise<T>, ms: number): Promise<T | undefined> {
  const until = Date.now() + ms;
  // a disk may still be asked while shares hang, but the last thread stays free
  const refused = () => hangs(drive) || hanging.size >= (network ? MAX_HANGING : MAX_HANGING + 1);
  while (!refused()) {
    const before = open.get(drive);
    const left = until - Date.now();
    if (before) {
      if (left <= 0) return undefined;
      await within(before, left);
      continue;
    }
    const call = question();
    const done = call.then(() => undefined, () => undefined).then(() => { open.delete(drive); });
    open.set(drive, done);
    try {
      return await timed(call, Math.max(left, 1), drive);
    } catch (e) {
      if (e instanceof LateError) return undefined;
      throw e;
    }
  }
  return undefined;
}
