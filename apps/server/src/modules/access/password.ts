// Password hashing: scrypt from node:crypto with a random salt per password.
// The parameters travel with the hash, so they can be raised later without locking anyone out.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { ScryptOptions } from 'node:crypto';

export interface PasswordHash {
  algo: 'scrypt';
  N: number;
  r: number;
  p: number;
  /** hex */
  salt: string;
  /** hex */
  hash: string;
}

export const MIN_PASSWORD = 8;
const COST = { N: 1 << 15, r: 8, p: 1 };
const KEYLEN = 64;

function derive(password: string, salt: Buffer, cost: { N: number; r: number; p: number }): Promise<Buffer> {
  const opts: ScryptOptions = { ...cost, maxmem: 256 * cost.N * cost.r };
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFC'), salt, KEYLEN, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** Plain-words reason why a new password is not acceptable, or null. */
export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) return `The password needs at least ${MIN_PASSWORD} characters.`;
  if (password.length > 1024) return 'The password is too long (at most 1024 characters).';
  return null;
}

export async function hashPassword(password: string): Promise<PasswordHash> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST);
  return { algo: 'scrypt', ...COST, salt: salt.toString('hex'), hash: key.toString('hex') };
}

/** Constant-time comparison; false for anything malformed. */
export async function verifyPassword(password: unknown, stored: PasswordHash | null | undefined): Promise<boolean> {
  if (typeof password !== 'string' || !stored || stored.algo !== 'scrypt' || password.length > 1024) return false;
  try {
    const expected = Buffer.from(stored.hash, 'hex');
    const key = await derive(password, Buffer.from(stored.salt, 'hex'), { N: stored.N, r: stored.r, p: stored.p });
    return expected.length === key.length && timingSafeEqual(expected, key);
  } catch {
    return false;
  }
}
