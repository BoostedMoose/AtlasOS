// The recording as the browser sends it: WAV, one channel, 16 bit, 16000 samples a second, what whisper.cpp reads.

export const RATE = 16_000;
export const MAX_SECONDS = 300;
/** a header with some extra chunks, and the longest recording with a second to spare */
export const MAX_BYTES = 4096 + (MAX_SECONDS + 1) * RATE * 2;
/** quieter than this in every moment (of 32768): nobody spoke. Whisper would invent words for silence. */
const QUIET = 150;
const MOMENT = RATE / 10;

export interface Recording { seconds: number; silent: boolean }

/** undefined: not a recording in that form */
export function readWav(b: Buffer): Recording | undefined {
  if (b.length < 44 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') return undefined;
  let form = false;
  for (let at = 12; at + 8 <= b.length;) {
    const id = b.toString('latin1', at, at + 4);
    const size = b.readUInt32LE(at + 4);
    const from = at + 8;
    if (id === 'fmt ' && size >= 16 && from + 16 <= b.length) {
      form = b.readUInt16LE(from) === 1 && b.readUInt16LE(from + 2) === 1 && b.readUInt32LE(from + 4) === RATE && b.readUInt16LE(from + 14) === 16;
    } else if (id === 'data') {
      if (!form || from + size > b.length) return undefined;
      const count = size >> 1;
      return { seconds: count / RATE, silent: loudest(b, from, count) < QUIET };
    }
    at = from + size + (size & 1);
  }
  return undefined;
}

/** The loudness (root mean square) of the loudest tenth of a second. */
function loudest(b: Buffer, from: number, count: number): number {
  let most = 0;
  for (let i = 0; i < count; i += MOMENT) {
    const n = Math.min(MOMENT, count - i);
    let sum = 0;
    for (let k = 0; k < n; k++) sum += b.readInt16LE(from + (i + k) * 2) ** 2;
    most = Math.max(most, Math.sqrt(sum / n));
  }
  return most;
}
