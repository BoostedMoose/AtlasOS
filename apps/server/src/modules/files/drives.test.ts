import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { detectDrives, driveFor, drivesMark, hostOf, parseMounts, parseWindows, sameHost, serverAnswers } from './drives.ts';
import { within } from './probe.ts';

const lines = (...l: string[][]) => l.map((x) => x.join('\t')).join('\r\n') + '\r\n';
const GB = 1024 ** 3;

test('Windows: disks with numbers, a mapped share with its address, empty readers left out', () => {
  const drives = parseWindows(lines(
    ['drive', 'C:', 'Fixed'], ['drive', 'F:', 'Removable'], ['drive', 'G:', 'CDRom'], ['drive', 'H:', 'Fixed'], ['drive', 'P:', 'Network'],
    ['remote', 'n:', '\\\\nas\\films\\'],
    ['info', 'C:', 'NTFS', String(100 * GB), String(25 * GB), 'Windows'],
    ['local'], ['remote', 'P:', '\\\\192.168.100.181\\Devserver'],
  ));
  assert.deepEqual(drives.map((d) => [d.mount, d.state, d.network, d.remote, d.label]), [
    ['C:', 'ok', false, undefined, 'Windows'],
    ['H:', 'offline', false, undefined, ''],
    ['N:', 'unknown', true, '\\\\nas\\films', 'films'],
    ['P:', 'unknown', true, '\\\\192.168.100.181\\Devserver', 'Devserver'],
  ]);
  assert.deepEqual([drives[0].usedGb, drives[0].totalGb], [75, 100]);
});

test('Windows: when the answer breaks off, what was named stays, and nothing at all is no answer', () => {
  const drives = parseWindows(lines(['drive', 'C:', 'Fixed'], ['drive', 'F:', 'Removable'], ['info', 'C:', 'NTFS', '1', '1', '']));
  assert.deepEqual(drives.map((d) => `${d.mount} ${d.state}`), ['C: ok', 'F: unknown']);
  assert.deepEqual(parseWindows('Access denied'), []);
});

test('Linux: disks and shares, without pseudo mounts, images, boot partitions and second mounts', () => {
  const drives = parseMounts([
    'proc /proc proc rw 0 0', 'tmpfs /run tmpfs rw 0 0', 'tmpfs /home/me/cache tmpfs rw 0 0', 'udev /dev devtmpfs rw 0 0',
    '/dev/nvme0n1p2 / ext4 rw 0 0', '/dev/nvme0n1p1 /boot/efi vfat rw 0 0', '/dev/nvme0n1p3 /boot ext4 rw 0 0',
    '/dev/loop3 /snap/core/1 squashfs ro 0 0', '/dev/loop4 /mnt/image ext4 ro 0 0', 'overlay /var/lib/docker/overlay2/x/merged overlay rw 0 0',
    '/dev/sda1 /srv/deep/data ext4 rw 0 0', '/dev/sda1 /data ext4 rw 0 0', '/dev/nvme0n1p2 /home btrfs rw 0 0',
    '/dev/sdb1 /run/media/me/My\\040Stick exfat rw 0 0', 'systemd-1 /mnt/auto autofs rw 0 0',
    '//192.168.100.181/Share /mnt/share cifs rw 0 0', 'nas:/export/films /mnt/films nfs4 rw 0 0', 'me@pi:/home/me /mnt/pi fuse.sshfs rw 0 0',
    'C:\\134 /mnt/c 9p rw 0 0', 'drivers /usr/lib/wsl/drivers 9p ro 0 0', 'gvfsd-fuse /run/user/1000/gvfs fuse.gvfsd-fuse rw 0 0', '',
  ].join('\n'));
  assert.deepEqual(drives.map((d) => [d.mount, d.network, d.remote]), [
    ['/', false, undefined], ['/data', false, undefined], ['/run/media/me/My Stick', false, undefined],
    ['/mnt/share', true, '//192.168.100.181/Share'], ['/mnt/films', true, 'nas:/export/films'], ['/mnt/pi', true, 'me@pi:/home/me'],
    ['/mnt/c', false, undefined],
  ]);
});

test('the machine behind a share', () => {
  assert.equal(hostOf('\\\\192.168.100.181\\Devserver'), '192.168.100.181');
  assert.equal(hostOf('//NAS/films'), 'nas');
  assert.equal(hostOf('me@pi.local:/home/me'), 'pi.local');
  assert.equal(hostOf('[fe80::1]:/x'), 'fe80::1');
  assert.equal(hostOf('C:\\'), undefined);
  assert.equal(hostOf('/dev/sda1'), undefined);
  assert.ok(sameHost('Pi.local', 'pi'));
  assert.ok(sameHost('http://192.168.100.181/', '192.168.100.181'));
  assert.ok(!sameHost('192.168.100.18', '192.168.100.181'));
  assert.ok(!sameHost(undefined, undefined));
});

test('a path on a share is on the drive mapped to that share', { skip: process.platform !== 'win32' }, () => {
  const p = { mount: 'P:', label: 'x', fsType: 'smb', totalGb: 1, usedGb: 1, network: true, remote: '\\\\nas\\Media' };
  assert.equal(driveFor('\\\\NAS\\media\\films', [p]).mount, 'P:');
  assert.equal(driveFor('\\\\nas\\media2\\films', [p]).mount, '\\\\nas\\media2');
});

test('waiting for a drive ends in time, whatever it does', async () => {
  const t0 = Date.now();
  assert.equal(await within(new Promise(() => {}), 30), undefined);
  assert.equal(await within(Promise.reject(new Error('gone')), 30), undefined);
  assert.equal(await within(Promise.resolve(3), 30), 3);
  assert.ok(Date.now() - t0 < 1000);
});

test('a letter that hangs is asked once, and the others are still seen', { skip: process.platform !== 'win32' }, async () => {
  const asked: string[] = [];
  let back = () => {};
  const ask = (root: string) => { asked.push(root); return root === 'B:\\' ? new Promise<void>((r) => { back = r; }) : root === 'C:\\' ? Promise.resolve() : Promise.reject(new Error('none')); };
  assert.equal(await drivesMark([], ask), 'C:');
  assert.equal(await drivesMark([], ask), 'C:');
  assert.equal(asked.filter((r) => r === 'B:\\').length, 1);
  assert.equal(asked.filter((r) => r === 'C:\\').length, 2);
  back();
  await new Promise((r) => setImmediate(r));
  await drivesMark([], ask);
  assert.equal(asked.filter((r) => r === 'B:\\').length, 2);
  back();
});

test('a server without a file share is not asked for files', async () => {
  const probe = createServer().listen(2049, '127.0.0.1');
  const listening = await new Promise<boolean>((r) => { probe.once('listening', () => r(true)).once('error', () => r(false)); });
  if (listening) assert.equal(await serverAnswers('127.0.0.1:/x', 'nfs4'), true);
  await new Promise((r) => probe.close(r));
  if (listening) assert.equal(await serverAnswers('127.0.0.1:/x', 'nfs4'), false);
  assert.equal(await serverAnswers('\\\\wsl.localhost\\Ubuntu', 'smb'), true, 'no port to ask there');
});

test('this machine: the drive of the working folder is found with its size', async () => {
  const drives = await detectDrives();
  assert.ok(drives?.length);
  const here = driveFor(process.cwd(), drives);
  assert.equal(here.state, 'ok');
  assert.ok(here.totalGb > 0 && here.usedGb <= here.totalGb);
});
