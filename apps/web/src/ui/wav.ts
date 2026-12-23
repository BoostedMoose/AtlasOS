// A recording for the server: WAV, one channel, 16 bit. The browser's own formats differ from one to the next.

/** the rate speech recognition reads */
export const SPEECH_RATE = 16_000;

/** Several channels are mixed into one. */
export function encodeWav(channels: Float32Array[], rate = SPEECH_RATE): ArrayBuffer {
  const count = channels[0]?.length ?? 0;
  const out = new ArrayBuffer(44 + count * 2);
  const v = new DataView(out);
  const tag = (at: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + count * 2, true); tag(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    for (const c of channels) sum += c[i];
    v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sum / channels.length)) * 32767), true);
  }
  return out;
}

/** What was said goes after what is in the field already. */
export const addSpoken = (before: string, said: string) => (!said ? before : before === '' || /\s$/.test(before) ? before + said : `${before} ${said}`);
