// The drives of this machine: disks, sticks, mapped shares and mounts, with label, file system and used space.
// A share whose machine is off can hold a file call for half a minute, and Node has few threads for those. So a
// network drive is asked only after its machine answered, one at a time, and no longer than REACH_MS.
import si from 'systeminformation';
import { execFile } from 'node:child_process';
import { access, readFile, readdir, realpath, statfs } from 'node:fs/promises';
import { connect } from 'node:net';
import { dirname, join, parse, sep } from 'node:path';
import { isInside } from './guard.ts';
import { askDrive, within } from './probe.ts';

export interface DriveInfo {
  /** `C:` on Windows, `/` or `/mnt/data` on Linux, `\\server\share` for a network share */
  mount: string;
  label: string;
  fsType: string;
  totalGb: number;
  usedGb: number;
  network: boolean;
  /** what a network drive leads to: `\\host\share`, `//host/share` or `host:/path` */
  remote?: string;
  /** offline: does not answer. unknown: not asked yet, or no answer in time */
  state?: 'ok' | 'offline' | 'unknown';
}

/** how long a folder or drive may take to answer before it counts as not reachable for now */
export const REACH_MS = 1500;
const WIN = process.platform === 'win32';
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:`);

const gb = (bytes: number) => Math.round((bytes / 1024 ** 3) * 10) / 10;
const NETWORK_FS = /^(nfs\d?|cifs|smb3?|smbfs|9p|afs|ncpfs|fuse\.sshfs|fuse\.rclone|davfs|fuse\.davfs2?|fuseblk\.smb)$/i;

/** The folder a drive opens with: `C:` alone would be the current folder of that drive. */
export const rootOf = (mount: string) => (mount.endsWith(sep) ? mount : mount + sep);

// ── whose drive it is ──

/** The machine in `\\host\share`, `//host/share`, `user@host:/path` or `[::1]:/path`. */
export function hostOf(remote: string | undefined): string | undefined {
  if (!remote) return undefined;
  const m = /^[\\/]{2}([^\\/@]+)/.exec(remote) ?? /^(?:[^@/]*@)?\[([^\]]+)\]:/.exec(remote) ?? /^(?:[^@/]*@)?([^:/\\[\]]{2,}):/.exec(remote);
  return m?.[1].toLowerCase();
}

/** The same machine: equal, or the same name with and without `.local`. */
export function sameHost(a: string | undefined, b: string | undefined): boolean {
  const plain = (h: string | undefined) => (h ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/\/.*$/, '').replace(/^\[|\]$/g, '').replace(/\.$/, '').replace(/\.local$/, '');
  return !!plain(a) && plain(a) === plain(b);
}

// ── network drives ──

const PORTS: [RegExp, number][] = [[/^(cifs|smb)/i, 445], [/^nfs/i, 2049]];

/** false: nothing listens where the share should be. true also where that cannot be told (a share over https, WSL, sshfs). */
export function serverAnswers(remote: string | undefined, fsType: string): Promise<boolean> {
  const host = hostOf(remote);
  const port = remote?.startsWith('\\\\') ? 445 : PORTS.find(([re]) => re.test(fsType))?.[1];
  if (!host || !port || /^[\\/]{2}[^\\/]*@/.test(remote!) || /^(wsl\$|wsl\.localhost|vmware-host|vboxsvr|tsclient)$/.test(host)) return Promise.resolve(true);
  return new Promise((done) => {
    const socket = connect({ host, port });
    const end = (ok: boolean) => { clearTimeout(timer); socket.destroy(); done(ok); };
    const timer = setTimeout(() => end(false), REACH_MS);
    socket.once('connect', () => end(true)).once('error', () => end(false));
  });
}

async function measure(d: DriveInfo): Promise<DriveInfo> {
  if (d.network && !(await serverAnswers(d.remote, d.fsType))) return { ...d, state: 'offline' };
  try {
    const s = await askDrive(d.mount, d.network, () => statfs(rootOf(d.mount)), REACH_MS);
    if (!s) return { ...d, state: 'unknown' };
    // what root keeps for itself counts as neither used nor free, as in df
    const used = (s.blocks - s.bfree) * s.bsize;
    return { ...d, state: 'ok', totalGb: gb(used + s.bavail * s.bsize), usedGb: gb(used) };
  } catch {
    return { ...d, state: 'offline' };
  }
}

const shareName = (remote: string) => remote.replace(/[\\/]+$/, '').split(/[\\/]|:(?=\/)/).pop() || hostOf(remote) || remote;

// ── Windows ──

// Written line by line: when a drive does not answer and the time is up, what was said before still counts.
// Network drives are only named here, never opened.
const SCRIPT = `$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
function Say { [Console]::Out.WriteLine(($args -join [char]9)) }
$all = [IO.DriveInfo]::GetDrives()
foreach ($d in $all) { Say 'drive' $d.Name.Substring(0, 2) $d.DriveType }
Get-ChildItem HKCU:\\Network | ForEach-Object { Say 'remote' ($_.PSChildName + ':') $_.GetValue('RemotePath') }
foreach ($d in $all) { if ($d.DriveType -ne 'Network' -and $d.IsReady) { Say 'info' $d.Name.Substring(0, 2) $d.DriveFormat $d.TotalSize $d.TotalFreeSpace $d.VolumeLabel } }
Say 'local'
Get-CimInstance Win32_NetworkConnection | Where-Object LocalName | ForEach-Object { Say 'remote' $_.LocalName $_.RemoteName }`;

/** The lines of SCRIPT. Network drives come back unasked; an empty card reader or disc drive is left out. */
export function parseWindows(out: string): DriveInfo[] {
  const types = new Map<string, string>();
  const remotes = new Map<string, string>();
  const infos = new Map<string, string[]>();
  let complete = false;
  for (const line of out.split(/\r?\n/)) {
    const [what, letter = '', ...rest] = line.split('\t');
    const mount = letter.toUpperCase();
    if (what === 'local') complete = true;
    if (!/^[A-Z]:$/.test(mount)) continue;
    if (what === 'drive') types.set(mount, rest[0]);
    else if (what === 'remote' && rest[0]) remotes.set(mount, rest[0].replace(/\\+$/, ''));
    else if (what === 'info') infos.set(mount, rest);
  }
  if (!types.size) return [];
  // a mapped drive Windows could not connect has no letter yet, only its entry
  for (const mount of remotes.keys()) if (!types.has(mount)) types.set(mount, 'Network');
  const drives: DriveInfo[] = [];
  for (const [mount, type] of [...types].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (type === 'Network') {
      const remote = remotes.get(mount);
      drives.push({ mount, label: remote ? shareName(remote) : '', fsType: 'smb', totalGb: 0, usedGb: 0, network: true, ...(remote ? { remote } : {}), state: 'unknown' });
      continue;
    }
    const info = infos.get(mount);
    if (!info && complete && type !== 'Fixed') continue;
    const [fsType = '', total = '0', free = '0', label = ''] = info ?? [];
    drives.push({ mount, label, fsType, totalGb: gb(Number(total)), usedGb: gb(Number(total) - Number(free)), network: false, state: info ? 'ok' : complete ? 'offline' : 'unknown' });
  }
  return drives;
}

function askWindows(): Promise<DriveInfo[]> {
  const program = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((done) => {
    execFile(program, ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true, encoding: 'utf8', timeout: 15_000 }, (_e, stdout) => done(parseWindows(stdout)));
  });
}

// ── Linux ──

const SYSTEM_DIRS = ['/proc', '/sys', '/dev', '/run', '/snap', '/var/snap', '/var/lib', '/boot', '/efi', '/etc', '/usr', '/init', '/tmp'];

/** /proc/mounts writes a space as \\040 */
const plain = (s: string) => s.replace(/\\(\d{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)));

/** What of /proc/mounts is a drive to a person: no pseudo file systems, images, boot partitions or second mounts of the same disk. */
export function parseMounts(text: string): (DriveInfo & { source: string })[] {
  const found: (DriveInfo & { source: string })[] = [];
  for (const line of text.split('\n')) {
    const [source, mount, fsType] = line.split(' ').map(plain);
    if (!mount || !fsType) continue;
    const media = isInside('/run/media', mount);
    if (mount !== '/' && !media && SYSTEM_DIRS.some((d) => isInside(d, mount))) continue;
    // WSL shows the Windows drives as a 9p mount of "C:\"
    const network = NETWORK_FS.test(fsType) && !!hostOf(source);
    const disk = source.startsWith('/dev/') && !/^\/dev\/(loop|fuse|zram|ram)/.test(source) && !/^(squashfs|erofs|cramfs)$/.test(fsType);
    if (mount !== '/' && !network && !disk && !/^(zfs|bcachefs|virtiofs|vboxsf|fuse\.vmhgfs-fuse)$/.test(fsType) && !/^[A-Z]:/i.test(source)) continue;
    const at = found.findIndex((d) => d.mount === mount || (d.source === source && (disk || network)));
    const entry = { source, mount, label: network ? shareName(source) : '', fsType, totalGb: 0, usedGb: 0, network, ...(network ? { remote: source } : {}), state: 'unknown' as const };
    if (at < 0) found.push(entry);
    // mounted over something, or a shorter way to the same disk
    else if (found[at].mount === mount || mount.length < found[at].mount.length) found[at] = entry;
  }
  return found;
}

async function askLinux(): Promise<DriveInfo[]> {
  const mounts = parseMounts(await readFile('/proc/mounts', 'utf8').catch(() => ''));
  const labels = new Map<string, string>();
  const dir = '/dev/disk/by-label';
  for (const name of await readdir(dir).catch(() => [])) {
    const device = await realpath(join(dir, name)).catch(() => '');
    if (device) labels.set(device, name.replace(/\\x([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))));
  }
  return Promise.all(mounts.map(async ({ source, ...d }) => {
    if (d.network || !source.startsWith('/dev/')) return d;
    return { ...d, label: labels.get(await realpath(source).catch(() => source)) ?? '' };
  }));
}

async function askOther(): Promise<DriveInfo[]> {
  const sizes = (await within(si.fsSize(), 20_000)) ?? [];
  return sizes.filter((s) => s.mount && !/^\/(dev|System|private)\b/.test(s.mount)).map((s) => {
    const network = NETWORK_FS.test(s.type) || s.fs.startsWith('//');
    return { mount: s.mount, label: '', fsType: s.type, totalGb: gb(s.size), usedGb: gb(s.used), network, ...(network ? { remote: s.fs } : {}), state: 'ok' as const };
  });
}

// ── all of them ──

/** All drives, undefined when the system did not say. `before`: numbers that stay shown while a drive does not answer.
 *  `shares`: `\\host\share` in use without a letter of their own. */
export async function detectDrives(before: DriveInfo[] = [], shares: string[] = []): Promise<DriveInfo[] | undefined> {
  const found = WIN ? await askWindows() : process.platform === 'linux' ? await askLinux() : await askOther();
  if (!found.length) return undefined;
  for (const share of new Set(shares)) {
    const known = found.some((d) => [d.mount, d.remote].some((x) => x?.toLowerCase() === share.toLowerCase()));
    if (!known) found.push({ mount: share, label: shareName(share), fsType: 'smb', totalGb: 0, usedGb: 0, network: true, remote: share, state: 'unknown' });
  }
  const drives: DriveInfo[] = [];
  for (const d of found) {
    const now = d.network || process.platform === 'linux' ? await measure(d) : d;
    const old = before.find((b) => b.mount === d.mount && b.remote === d.remote);
    drives.push(now.state === 'ok' || !old ? now : { ...now, label: now.label || old.label, fsType: now.fsType || old.fsType, totalGb: old.totalGb, usedGb: old.usedGb });
  }
  return drives;
}

/** What a question about this path is counted for (askDrive): the mount it goes to, also one that is not shown as a drive. */
export async function driveKey(path: string, drives: DriveInfo[]): Promise<string> {
  if (process.platform !== 'linux') return driveFor(path, drives).mount;
  let mount = '/';
  for (const line of (await readFile('/proc/mounts', 'utf8').catch(() => '')).split('\n')) {
    const at = plain(line.split(' ')[1] ?? '');
    if (at.length > mount.length && isInside(at, path)) mount = at;
  }
  return mount;
}

/** Letters by whether they were there, kept while an answer hangs. */
const seen = new Map<string, boolean>();

/** Changes when a drive comes or goes; cheap enough to ask often. Network drives are not looked at, and a letter that
 *  hangs is not asked again before its answer came. */
export async function drivesMark(drives: DriveInfo[], ask: (root: string) => Promise<unknown> = access): Promise<string> {
  if (!WIN) return parseMounts(await readFile('/proc/mounts', 'utf8').catch(() => '')).map((d) => d.mount).join('\n');
  const local = LETTERS.filter((l) => !drives.some((d) => d.network && d.mount === l));
  // one after the other: a dead letter then holds one thread, not one of each letter behind it
  for (const l of local) {
    const there = await askDrive(l, false, () => ask(rootOf(l)).then(() => true, () => false), REACH_MS);
    if (there !== undefined) seen.set(l, there);
  }
  return local.filter((l) => seen.get(l)).join('');
}

/** `\\host\share` of a UNC path */
export const shareOf = (path: string): string | undefined => (path.startsWith('\\\\') ? path.split('\\').slice(0, 4).join('\\') : undefined);

/** The drive that holds a path: the longest mount point that contains it; a UNC path is on the drive mapped to its share, else its own. */
export function driveFor(path: string, drives: DriveInfo[]): DriveInfo {
  const share = shareOf(path);
  if (share) {
    const is = (x: string | undefined) => x?.toLowerCase() === share.toLowerCase();
    return drives.find((d) => is(d.mount)) ?? drives.find((d) => is(d.remote))
      ?? { mount: share, label: '', fsType: 'network', totalGb: 0, usedGb: 0, network: true, remote: share };
  }
  const found = drives
    .filter((d) => isInside(rootOf(d.mount), rootOf(path)))
    .sort((a, b) => b.mount.length - a.mount.length)[0];
  if (found) return found;
  const root = parse(path).root.replace(/[\\/]+$/, '') || dirname(path);
  return { mount: root || '/', label: '', fsType: '', totalGb: 0, usedGb: 0, network: false };
}
