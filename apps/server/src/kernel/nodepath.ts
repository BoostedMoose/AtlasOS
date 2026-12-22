// AtlasOS brings its own Node. Where the machine has none, agents get this one, so that `node`, `npm` and the tests
// of a project work in their shells. A Node of the owner's own always comes first.
import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

const NAMES = process.platform === 'win32' ? ['node.exe', 'node.cmd'] : ['node'];

/** The same environment, with AtlasOS's Node at the end of PATH when no other is on it. */
export function withNode<T extends Record<string, string | undefined>>(env: T, own = dirname(process.execPath), has: (file: string) => boolean = existsSync): T {
  // Windows calls it "Path", and a second key of another spelling would hide the first
  const key = Object.keys(env).find((k) => (process.platform === 'win32' ? k.toUpperCase() === 'PATH' : k === 'PATH'));
  if (!key) return env;
  const dirs = (env[key] ?? '').split(delimiter).filter(Boolean);
  if (dirs.some((d) => NAMES.some((n) => has(join(d, n))))) return env;
  return { ...env, [key]: [...dirs, own].join(delimiter) };
}
