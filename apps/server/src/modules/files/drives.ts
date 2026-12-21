// Drives of this machine: label, mount point, file system, used and free space.
import si from 'systeminformation';
import { readFileSync } from 'node:fs';
import { dirname, parse, sep } from 'node:path';
import { isInside } from './guard.ts';

export interface DriveInfo {
  /** `C:` on Windows, `/` or `/mnt/data` on Linux, `\\server\share` for a network share */
  mount: string;
  label: string;
  fsType: string;
  totalGb: number;
  usedGb: number;
  network: boolean;
}

const gb = (bytes: number) => Math.round((bytes / 1024 ** 3) * 10) / 10;
const NETWORK_FS = /^(nfs\d?|cifs|smb3?|smbfs|9p|afs|ncpfs|fuse\.sshfs|fuse\.rclone|davfs|fuseblk\.smb)$/i;

const within = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms).unref())]).catch(() => undefined);

export async function detectDrives(): Promise<DriveInfo[]> {
  const [sizes, devices] = await Promise.all([within(si.fsSize(), 20000), within(si.blockDevices(), 20000)]);
  const drives: DriveInfo[] = [];
  for (const s of sizes ?? []) {
    if (!s.mount) continue;
    const dev = devices?.find((d) => d.mount && d.mount.toLowerCase() === s.mount.toLowerCase());
    const type = s.type || dev?.fsType || '';
    drives.push({
      mount: s.mount,
      label: dev?.label || '',
      fsType: type,
      totalGb: gb(s.size),
      usedGb: gb(s.used),
      network: dev?.physical === 'Network' || NETWORK_FS.test(type) || s.mount.startsWith('\\\\'),
    });
  }
  if (process.platform !== 'win32') {
    try {
      for (const line of readFileSync('/proc/mounts', 'utf8').split('\n')) {
        const [, mount, fsType] = line.split(' ');
        const d = drives.find((x) => x.mount === mount);
        if (d && NETWORK_FS.test(fsType)) d.network = true;
      }
    } catch { /* not Linux */ }
  }
  return drives;
}

/** The drive that holds a path: the longest mount point that contains it; a UNC path is its own share. */
export function driveFor(path: string, drives: DriveInfo[]): DriveInfo {
  if (path.startsWith('\\\\')) {
    const share = path.split('\\').slice(0, 4).join('\\');
    return drives.find((d) => d.mount.toLowerCase() === share.toLowerCase()) ?? { mount: share, label: '', fsType: 'network', totalGb: 0, usedGb: 0, network: true };
  }
  const found = drives
    .filter((d) => isInside(d.mount.endsWith(sep) || d.mount === '/' ? d.mount : d.mount + sep, path.endsWith(sep) ? path : path + sep))
    .sort((a, b) => b.mount.length - a.mount.length)[0];
  if (found) return found;
  const root = parse(path).root.replace(/[\\/]+$/, '') || dirname(path);
  return { mount: root || '/', label: '', fsType: '', totalGb: 0, usedGb: 0, network: false };
}
