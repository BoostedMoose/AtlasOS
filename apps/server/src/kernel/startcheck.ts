// The start check: `node apps/server/src/index.ts --check` loads the kernel and every module and sets them up, then ends
// with exit code 0, or 1 and the reason. The keeper asks this before it starts changed code (keeper.ts).
// It may run next to the real server, so it must touch nothing of it: this file is the first import of index.ts and
// turns every folder to a throwaway one, lets no program start and no connection leave.
import childProcess from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

export const CHECKING = process.argv.includes('--check');

/** Without these the owner cannot sign in, or no agent can repair the rest. Every other part may be missing: AtlasOS
 *  then says so and runs without it. */
export const ESSENTIAL = ['access', 'harness', 'agents'];

export function missing(loaded: { id: string; ok: boolean; error?: string }[]): string[] {
  return ESSENTIAL.flatMap((id) => {
    const m = loaded.find((x) => x.id === id);
    return m?.ok ? [] : [`"${id}" ${m ? `did not start: ${m.error}` : 'is not there'}`];
  });
}

/** quiet settings: no folders to index, no provider, model or archive to start */
const SETTINGS = {
  places: [], apps: [], machines: [], connections: [], map: { pins: [] }, desktop: { trayIcon: false }, gateway: { enabled: false }, web: { enabled: false },
  providers: { claude: { enabled: false }, codex: { enabled: false }, local: { enabled: false, autostart: false } }, knowledge: { sources: [] },
};

function throwawayFolders() {
  // named like the folders of tests, so that the storage module removes what a killed check left behind
  const dir = mkdtempSync(join(tmpdir(), `atlas-test-${process.pid}-`));
  process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* the storage module does it later */ } });
  const at = (name: string) => { const d = join(dir, name); mkdirSync(d, { recursive: true }); return d; };
  const harness = resolve(import.meta.dirname, '../../../../harness');
  if (existsSync(harness)) cpSync(harness, at('harness'), { recursive: true });
  const config = join(dir, 'atlas.config.json');
  writeFileSync(config, JSON.stringify(SETTINGS));
  const home = at('home');
  for (const name of Object.keys(process.env)) if (name.startsWith('ATLAS_')) delete process.env[name];
  Object.assign(process.env, {
    ATLAS_DATA: at('data'), ATLAS_CONFIG: config, ATLAS_HARNESS: at('harness'), ATLAS_MEMORY: at('memory'), ATLAS_RESOURCES: at('resources'),
    ATLAS_PROPOSALS: at('proposals'), ATLAS_SCRATCH: at('scratch'), ATLAS_HOME: home, ATLAS_CLAUDE_SETTINGS: join(home, 'settings.json'),
    HOME: home, USERPROFILE: home, CODEX_HOME: at('home/.codex'), CLAUDE_CONFIG_DIR: at('home/.claude'),
  });
}

/** Every program is one that is not installed, and every address refuses: the code has to cope with both anyway. */
function shutIn() {
  const NOTHING = 'atlas-start-check-runs-no-programs';
  const real = { ...childProcess };
  const gone = () => Object.assign(new Error(`spawn ${NOTHING} ENOENT`), { code: 'ENOENT', errno: -4058, syscall: `spawn ${NOTHING}`, path: NOTHING });
  const none = () => real.spawn(NOTHING, [], { windowsHide: true });
  const answering = () => {
    const f = (...args: unknown[]) => real.execFile(NOTHING, [], { windowsHide: true }, args.findLast((a) => typeof a === 'function') as never);
    return Object.assign(f, { [promisify.custom]: () => Promise.reject(gone()) });
  };
  Object.assign(childProcess, {
    spawn: none, fork: none, exec: answering(), execFile: answering(),
    spawnSync: () => real.spawnSync(NOTHING, [], { windowsHide: true }),
    execSync: () => { throw gone(); }, execFileSync: () => { throw gone(); },
  });
  net.Socket.prototype.connect = function (this: net.Socket) {
    process.nextTick(() => this.destroy(Object.assign(new Error('the start check has no network'), { code: 'ECONNREFUSED' })));
    return this;
  } as never;
  syncBuiltinESMExports();
}

if (CHECKING) {
  throwawayFolders();
  shutIn();
}
