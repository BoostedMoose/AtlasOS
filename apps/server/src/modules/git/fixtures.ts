// Real repositories in temporary folders, for the tests of this module. Nothing of this computer's git settings counts.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AttentionItem, Json, Session } from '@atlas/protocol';
import { Actions } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import type { Services } from '../../kernel/services.ts';
import { Store } from '../../kernel/store.ts';
import { tempDir } from '../../testing/temp.ts';

const settings = join(tempDir('gitconfig-'), 'config');
writeFileSync(settings, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: settings, GIT_CONFIG_NOSYSTEM: '1' });

export const NOREPLY = '1234+ada@users.noreply.github.com';

export function sh(dir: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`);
  return r.stdout.trimEnd();
}

export function put(dir: string, path: string, text: string | Buffer) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

/** A repository with a public identity and, unless `empty`, a first commit. */
export function repo(opts: { empty?: boolean; email?: string } = {}): string {
  const dir = tempDir('repo-');
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.name', 'Ada');
  sh(dir, 'config', 'user.email', opts.email ?? NOREPLY);
  sh(dir, 'config', 'core.autocrlf', 'false');
  if (!opts.empty) { put(dir, 'a.txt', 'one\ntwo\nthree\n'); save(dir, 'First'); }
  return dir;
}

export function save(dir: string, message: string): string {
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', message);
  return sh(dir, 'rev-parse', 'HEAD');
}

/** A bare repository beside it as `origin`, with what is in `dir` pushed. */
export function remote(dir: string): string {
  const bare = tempDir('bare-');
  sh(bare, 'init', '-q', '--bare', '-b', 'main');
  sh(dir, 'remote', 'add', 'origin', bare);
  sh(dir, 'push', '-q', '-u', 'origin', 'main');
  return bare;
}

export interface World {
  store: Store;
  call: <T = any>(name: string, params?: Record<string, Json>, caller?: Caller) => Promise<T>;
  /** a run that has begun in the project's folder */
  start: (id: string, more?: Partial<Session>) => Session;
  /** a step of a run */
  step: (session: string, tool: { name: string; input?: Json; output?: string; status?: 'ok' | 'error' | 'denied'; files?: string[] }) => void;
  asked: AttentionItem[];
  secrets: Map<string, string>;
}

/** The module on a project "demo" at `dir`; `zone` is the zone of its place. */
export async function world(dir: string, opts: { zone?: 'read' | 'work' | 'request'; grants?: Record<string, 'ask' | 'yes'>; actions?: Record<string, () => Json> } = {}): Promise<World> {
  const db = new Db(join(tempDir('db-'), 'a.db')), store = new Store(db), actions = new Actions(store);
  actions.grants = () => opts.grants ?? {};
  const thing = { id: 'project:demo', kind: 'project', name: 'demo', source: 'projects', attrs: { path: dir }, updatedAt: 0 };
  store.upsert(thing);
  const secrets = new Map<string, string>();
  const services: Partial<Services> = {
    projects: { resolve: (ref) => (ref === 'demo' || ref === thing.id ? thing : undefined), forPath: () => thing, pathOf: () => dir, relationDecision: () => undefined },
    secrets: { get: (n) => secrets.get(n), set: (n, v) => { if (v) secrets.set(n, v); else secrets.delete(n); } },
  };
  for (const [name, handler] of Object.entries(opts.actions ?? {})) actions.register('test', { name, description: name, handler });
  const ctx = {
    id: 'git', db, store, actions, log: { info() {}, warn() {}, error() {} },
    config: { value: { git: 'git', places: [{ id: 'dev', name: 'Dev', path: dirname(dir), kind: 'projects', zone: opts.zone ?? 'work' }] } },
    action: (def: Parameters<Actions['register']>[1]) => actions.register('git', def),
    call: actions.call.bind(actions), use: (name: keyof Services) => services[name],
  } as unknown as ModuleContext;
  await (await import('./index.ts')).default.setup(ctx);
  const asked: AttentionItem[] = [];
  store.on('attention.added', () => { for (const i of store.attention.values()) if (!asked.includes(i)) { asked.push(i); setTimeout(() => store.resolveAttention(i.id, 'allow'), 1); } });
  let n = 0;
  return {
    store, asked, secrets,
    call: (name, params = {}, caller = { kind: 'owner' }) => actions.call(name, { ...(name.startsWith('git.run.') ? {} : { project: 'demo' }), ...params }, caller) as Promise<any>,
    start: (id, more = {}) => {
      const s: Session = { id, provider: 'claude', project: thing.id, cwd: dir, title: `Agent ${id}`, state: 'running', controllable: true, startedAt: Date.now(), updatedAt: Date.now(), ...more };
      store.saveSession(s);
      store.emit('agent.started', { thing: `agent:${id}`, data: { session: id, by: 'owner' } });
      return s;
    },
    step: (session, t) => store.saveItem({ id: `i-${++n}`, session, turn: 1, ts: Date.now(), type: 'tool', tool: { status: 'ok', ...t } }),
  };
}
