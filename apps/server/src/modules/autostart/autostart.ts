// Starting AtlasOS with the computer, through what the system itself offers for it: the user's own startup entry on
// Windows (it also shows in Task Manager), a systemd user unit on Linux. Neither needs administrator rights.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type Exec = (file: string, args: string[]) => Promise<{ code: number; out: string; err: string }>;

export interface AutostartStatus {
  /** this system can do it here */
  available: boolean;
  /** why not, in plain words */
  reason?: string;
  enabled: boolean;
  /** login: once the user signs in. boot: before that. */
  when?: 'login' | 'boot';
  /** something the owner should know, e.g. that the entry starts another folder */
  note?: string;
}

export interface Autostart {
  status(): Promise<AutostartStatus>;
  set(on: boolean): Promise<AutostartStatus>;
}

// ── Windows ──

const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
/** where Task Manager and the Windows settings remember that the user switched an entry off */
const APPROVED = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
const NAME = 'AtlasOS';

/** Without a window: AtlasOS is reached through its icon next to the clock (modules/tray). What it would print there
 *  goes into data/server.log, written anew at each sign-in (see start-background.cmd). */
export const windowsCommand = (root: string, script = 'start-signin.cmd') => `conhost.exe --headless cmd.exe /c call "${join(root, script)}"`;
/** The start with the computer, before anyone signs in. It needs administrator rights, so boot-start.ps1 sets it up. */
export const BOOT_TASK = 'AtlasOS at boot';

/** reg.exe answers in the console's code page: compare only what every code page writes the same */
const comparable = (s: string) => s.toLowerCase().replace(/[^\x20-\x7e]+/g, '?');

export function windows(root: string, exec: Exec): Autostart {
  const read = async (key: string) => {
    const r = await exec('reg.exe', ['query', key, '/v', NAME]);
    return r.code === 0 ? /REG_\w+\s+(.*\S)/.exec(r.out)?.[1] : undefined;
  };
  const fail = (r: { out: string; err: string }) => new Error(`Windows did not accept the startup entry: ${(r.err || r.out).trim() || 'no reason given'}`);
  async function status(): Promise<AutostartStatus> {
    const boot = (await exec('schtasks.exe', ['/query', '/tn', BOOT_TASK])).code === 0;
    const s = await signin();
    if (!boot) return s;
    if (!s.enabled) return { ...s, note: 'AtlasOS still starts with the computer, before anyone signs in. To end that, run boot-start.ps1 -Remove in its folder.' };
    return { ...s, when: 'boot' };
  }
  async function signin(): Promise<AutostartStatus> {
    const command = await read(RUN);
    if (!command) return { available: true, enabled: false, when: 'login' };
    // the first byte is even while the entry is on, odd once it was switched off there
    const approved = await read(APPROVED);
    if (approved && parseInt(approved.slice(0, 2), 16) % 2 === 1) {
      return { available: true, enabled: false, when: 'login', note: 'It was switched off in Task Manager or the Windows settings. Switch it on here to use it again.' };
    }
    // entries from before start-signin.cmd start the same server
    const other = ![windowsCommand(root), windowsCommand(root, 'start-background.cmd')].map(comparable).includes(comparable(command));
    return { available: true, enabled: true, when: 'login', ...(other ? { note: 'The entry starts AtlasOS from another folder. Switch it off and on again to use this one.' } : {}) };
  }
  return {
    status,
    async set(on) {
      if (on) {
        const r = await exec('reg.exe', ['add', RUN, '/v', NAME, '/t', 'REG_SZ', '/d', windowsCommand(root), '/f']);
        if (r.code !== 0) throw fail(r);
      } else if (await read(RUN)) {
        const r = await exec('reg.exe', ['delete', RUN, '/v', NAME, '/f']);
        if (r.code !== 0) throw fail(r);
      }
      if (await read(APPROVED)) await exec('reg.exe', ['delete', APPROVED, '/v', NAME, '/f']);
      return status();
    },
  };
}

// ── Linux ──

const UNIT = 'atlasos.service';

/** systemd reads % and \ and quotes in its own way */
const quoted = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;

export const linuxUnit = (root: string) => `[Unit]
Description=AtlasOS
After=network-online.target

[Service]
ExecStart=/bin/sh ${quoted(`${root}/start.sh`)}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;

export function linux(root: string, exec: Exec, home: string, user: string): Autostart {
  const file = join(home, '.config', 'systemd', 'user', UNIT);
  const ctl = (...args: string[]) => exec('systemctl', ['--user', ...args]);
  async function status(): Promise<AutostartStatus> {
    if ((await ctl('show-environment')).code !== 0) return { available: false, enabled: false, reason: 'This needs systemd with user services, which does not answer here.' };
    const enabled = existsSync(file) && (await ctl('is-enabled', UNIT)).out.trim() === 'enabled';
    const boot = /Linger=yes/.test((await exec('loginctl', ['show-user', user, '--property=Linger'])).out);
    const other = enabled && readFileSync(file, 'utf8') !== linuxUnit(root);
    return {
      available: true, enabled, when: boot ? 'boot' : 'login',
      ...(other ? { note: 'The service file was changed or starts another folder. Switch it off and on again to use this one.' } : {}),
    };
  }
  return {
    status,
    async set(on) {
      if (on) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, linuxUnit(root));
        await ctl('daemon-reload');
        // enabled, not started: AtlasOS is running already
        const r = await ctl('enable', UNIT);
        if (r.code !== 0) throw new Error(`systemd did not accept the service: ${(r.err || r.out).trim() || 'no reason given'}`);
        // without this it waits for the first sign-in; not every system lets a user switch it on
        await exec('loginctl', ['enable-linger', user]);
      } else if (existsSync(file)) {
        const r = await ctl('disable', UNIT);
        if (r.code !== 0) throw new Error(`systemd did not remove the service: ${(r.err || r.out).trim() || 'no reason given'}`);
        rmSync(file);
        await ctl('daemon-reload');
      }
      return status();
    },
  };
}

export function none(reason: string): Autostart {
  const s: AutostartStatus = { available: false, enabled: false, reason };
  return { status: async () => s, set: async () => { throw new Error(reason); } };
}
