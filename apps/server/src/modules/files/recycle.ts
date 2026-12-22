// The recycle bin of the system: the one of Windows, or the trash folder of the desktop (freedesktop.org) elsewhere.
// `recycle` never deletes for good: where there is no bin (a network drive, or something larger than the bin), it throws
// NoBinError and the file stays where it is. `deleteForGood` is for after the owner said yes to exactly that.
import { execFile } from 'node:child_process';
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';

export class RecycleError extends Error {}
/** The recycle bin cannot take this; the message says why. Nothing has happened to it. */
export class NoBinError extends RecycleError {}

export const BIN = process.platform === 'win32' ? 'the Windows recycle bin' : 'the trash';

/** Move a file or folder to the recycle bin; the answer is where the bin keeps it. */
export function recycle(path: string): Promise<string> {
  return process.platform === 'win32' ? recycleWindows(path) : recycleUnix(path);
}

// Explorer's own interface. Windows deletes for good, without a word, what no bin can take. Two checks stand before that:
// the size against the limit of this drive's bin (a single file that is too large is deleted without any sign), and the
// sink, which is told before each step whether it goes to a bin (TSF_DELETE_RECYCLE_IF_POSSIBLE) and stops it if not.
const SHELL = `
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;
[ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IShellItem {
  void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
  void GetParent(out IShellItem ppsi);
  void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
  void GetAttributes(uint mask, out uint attribs);
  void Compare(IShellItem psi, uint hint, out int order);
}
[ComImport, Guid("04b0f1a7-9490-44bc-96e1-4296a31252e2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileOperationProgressSink {
  [PreserveSig] int StartOperations();
  [PreserveSig] int FinishOperations(int hr);
  [PreserveSig] int PreRenameItem(uint f, IShellItem i, [MarshalAs(UnmanagedType.LPWStr)] string n);
  [PreserveSig] int PostRenameItem(uint f, IShellItem i, [MarshalAs(UnmanagedType.LPWStr)] string n, int hr, IShellItem c);
  [PreserveSig] int PreMoveItem(uint f, IShellItem i, IShellItem d, [MarshalAs(UnmanagedType.LPWStr)] string n);
  [PreserveSig] int PostMoveItem(uint f, IShellItem i, IShellItem d, [MarshalAs(UnmanagedType.LPWStr)] string n, int hr, IShellItem c);
  [PreserveSig] int PreCopyItem(uint f, IShellItem i, IShellItem d, [MarshalAs(UnmanagedType.LPWStr)] string n);
  [PreserveSig] int PostCopyItem(uint f, IShellItem i, IShellItem d, [MarshalAs(UnmanagedType.LPWStr)] string n, int hr, IShellItem c);
  [PreserveSig] int PreDeleteItem(uint f, IShellItem i);
  [PreserveSig] int PostDeleteItem(uint f, IShellItem i, int hr, IShellItem c);
  [PreserveSig] int PreNewItem(uint f, IShellItem d, [MarshalAs(UnmanagedType.LPWStr)] string n);
  [PreserveSig] int PostNewItem(uint f, IShellItem d, [MarshalAs(UnmanagedType.LPWStr)] string n, [MarshalAs(UnmanagedType.LPWStr)] string t, uint a, int hr, IShellItem c);
  [PreserveSig] int UpdateProgress(uint total, uint done);
  [PreserveSig] int ResetTimer();
  [PreserveSig] int PauseTimer();
  [PreserveSig] int ResumeTimer();
}
[ComImport, Guid("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileOperation {
  uint Advise(IFileOperationProgressSink sink);
  void Unadvise(uint cookie);
  void SetOperationFlags(uint flags);
  void SetProgressMessage([MarshalAs(UnmanagedType.LPWStr)] string m);
  void SetProgressDialog(IntPtr d);
  void SetProperties(IntPtr p);
  void SetOwnerWindow(IntPtr w);
  void ApplyPropertiesToItem(IShellItem i);
  void ApplyPropertiesToItems(IntPtr i);
  void RenameItem(IShellItem i, [MarshalAs(UnmanagedType.LPWStr)] string n, IFileOperationProgressSink s);
  void RenameItems(IntPtr i, [MarshalAs(UnmanagedType.LPWStr)] string n);
  void MoveItem(IShellItem i, IShellItem d, [MarshalAs(UnmanagedType.LPWStr)] string n, IFileOperationProgressSink s);
  void MoveItems(IntPtr i, IShellItem d);
  void CopyItem(IShellItem i, IShellItem d, [MarshalAs(UnmanagedType.LPWStr)] string n, IFileOperationProgressSink s);
  void CopyItems(IntPtr i, IShellItem d);
  void DeleteItem(IShellItem i, IFileOperationProgressSink s);
  void DeleteItems(IntPtr i);
  void NewItem(IShellItem d, uint a, [MarshalAs(UnmanagedType.LPWStr)] string n, [MarshalAs(UnmanagedType.LPWStr)] string t, IFileOperationProgressSink s);
  [PreserveSig] int PerformOperations();
  [PreserveSig] int GetAnyOperationsAborted([MarshalAs(UnmanagedType.Bool)] out bool aborted);
}
[ComVisible(true)]
public class Sink : IFileOperationProgressSink {
  public bool NoBin; public int Result = -1; public string Kept;
  public int StartOperations() { return 0; }
  public int FinishOperations(int hr) { return 0; }
  public int PreRenameItem(uint f, IShellItem i, string n) { return unchecked((int)0x80004004); }
  public int PostRenameItem(uint f, IShellItem i, string n, int hr, IShellItem c) { return 0; }
  public int PreMoveItem(uint f, IShellItem i, IShellItem d, string n) { return unchecked((int)0x80004004); }
  public int PostMoveItem(uint f, IShellItem i, IShellItem d, string n, int hr, IShellItem c) { return 0; }
  public int PreCopyItem(uint f, IShellItem i, IShellItem d, string n) { return unchecked((int)0x80004004); }
  public int PostCopyItem(uint f, IShellItem i, IShellItem d, string n, int hr, IShellItem c) { return 0; }
  public int PreDeleteItem(uint f, IShellItem i) {
    if ((f & 0x80) != 0) return 0;
    NoBin = true; return unchecked((int)0x80004004);
  }
  public int PostDeleteItem(uint f, IShellItem i, int hr, IShellItem c) {
    Result = hr;
    if (c != null) c.GetDisplayName(0x80058000, out Kept);
    return 0;
  }
  public int PreNewItem(uint f, IShellItem d, string n) { return unchecked((int)0x80004004); }
  public int PostNewItem(uint f, IShellItem d, string n, string t, uint a, int hr, IShellItem c) { return 0; }
  public int UpdateProgress(uint total, uint done) { return 0; }
  public int ResetTimer() { return 0; }
  public int PauseTimer() { return 0; }
  public int ResumeTimer() { return 0; }
}
public static class Bin {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItem item);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool GetVolumePathName(string path, StringBuilder root, int length);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool GetVolumeNameForVolumeMountPoint(string root, StringBuilder name, int length);
  // links are counted as nothing: only the link goes, not what it points to
  static long Size(FileSystemInfo i) {
    if ((i.Attributes & FileAttributes.ReparsePoint) != 0) return 0;
    var f = i as FileInfo; if (f != null) return f.Length;
    long n = 0; foreach (var c in ((DirectoryInfo)i).EnumerateFileSystemInfos()) n += Size(c); return n;
  }
  // what the bin of this drive takes, in bytes; -1: there is none
  static long Room(string path) {
    var root = new StringBuilder(1024); var name = new StringBuilder(1024);
    if (!GetVolumePathName(path, root, 1024) || !GetVolumeNameForVolumeMountPoint(root.ToString(), name, 1024)) return -1;
    string n = name.ToString(); int a = n.IndexOf('{'), b = n.IndexOf('}');
    using (var k = Registry.CurrentUser.OpenSubKey(@"Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\" + n.Substring(a, b - a + 1))) {
      if (k != null && Convert.ToInt64(k.GetValue("NukeOnDelete", 0)) == 1) return -1;
      object max = k == null ? null : k.GetValue("MaxCapacity");
      // never used on this drive: Windows starts with at least 5 percent
      return max == null ? new DriveInfo(root.ToString()).TotalSize / 20 : (Convert.ToInt64(max) & 0xffffffffL) * 1048576L;
    }
  }
  public static string Put(string path) {
    long room = Room(path);
    if (room < 0) return "nobin";
    if (Size(Directory.Exists(path) ? (FileSystemInfo)new DirectoryInfo(path) : new FileInfo(path)) >= room) return "toobig";
    Guid iid = typeof(IShellItem).GUID;
    IShellItem item; SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out item);
    var op = (IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("3ad05575-8857-4850-9277-11b85bdb8e09")));
    // silent, no questions, undo, no error windows, stop at the first failure, recycle
    op.SetOperationFlags(0x4 | 0x10 | 0x40 | 0x400 | 0x100000 | 0x80000);
    var sink = new Sink();
    op.DeleteItem(item, sink);
    int hr = op.PerformOperations();
    if (sink.NoBin) return "nobin";
    if (sink.Result < 0) hr = sink.Result;
    bool aborted; op.GetAnyOperationsAborted(out aborted);
    if (hr < 0 || aborted) return "failed 0x" + hr.ToString("X8");
    return "ok " + sink.Kept;
  }
}`;

const SCRIPT = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -TypeDefinition $env:ATLAS_RECYCLE_CODE
$r = ''
foreach ($n in 1..4) { $r = [Bin]::Put($env:ATLAS_RECYCLE_PATH); if (-not $r.StartsWith('failed')) { break }; Start-Sleep -Milliseconds 250 }
[Console]::Out.Write($r)`;

async function recycleWindows(path: string): Promise<string> {
  const program = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // the path travels in the environment, so nothing in a file name can become part of the command
  const env = { ...process.env, ATLAS_RECYCLE_CODE: SHELL, ATLAS_RECYCLE_PATH: resolve(path) };
  const out = await new Promise<string>((done, fail) => {
    execFile(program, ['-NoProfile', '-NonInteractive', '-STA', '-Command', SCRIPT], { env, windowsHide: true, encoding: 'utf8' }, (e, stdout, stderr) => {
      if (e) fail(new RecycleError(`The Windows recycle bin did not answer: ${stderr.trim().split('\n')[0] || e.message}`)); else done(stdout.trim());
    });
  });
  if (out === 'nobin') throw new NoBinError('Windows has no recycle bin there, as on network drives.');
  if (out === 'toobig') throw new NoBinError('It is larger than the recycle bin of this drive.');
  if (!out.startsWith('ok')) throw new RecycleError(`Nothing was deleted: Windows refused it (${out.replace('failed ', '')}). Perhaps a program still uses the file or folder: an editor, a terminal or an agent session.`);
  if (await exists(path)) throw new RecycleError('Windows reported success, but the file or folder is still there.');
  return out.slice(3);
}

/** Past the recycle bin. First it is renamed: that fails while something inside is in use, so nothing is half deleted. */
export async function deleteForGood(path: string): Promise<void> {
  const from = resolve(path);
  const aside = join(dirname(from), `${basename(from)}.deleting-${Math.random().toString(36).slice(2, 8)}`);
  for (let tries = 4; ; tries--) {
    try { await rename(from, aside); break; } catch (e) {
      if (tries <= 1 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  try {
    await rm(aside, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  } catch (e) {
    await rename(aside, from).catch(() => undefined);
    throw new RecycleError(`Not everything could be deleted (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}). What is left is at ${(await exists(from)) ? from : aside}.`);
  }
}

const exists = (p: string) => lstat(p).then(() => true, () => false);

/** The top folder of the file system `path` lies on. */
async function mountOf(path: string): Promise<string> {
  let at = dirname(resolve(path));
  const { dev } = await lstat(at);
  for (;;) {
    const up = dirname(at);
    if (up === at || (await lstat(up)).dev !== dev) return at;
    at = up;
  }
}

/** freedesktop.org trash: the one in the home folder, or the one of the drive the file lies on. macOS: ~/.Trash. */
export async function recycleUnix(path: string, home = homedir(), xdg = process.env.XDG_DATA_HOME): Promise<string> {
  const from = resolve(path);
  if (process.platform === 'darwin') {
    const to = await freeName(join(home, '.Trash'), basename(from));
    await rename(from, to);
    return to;
  }
  try {
    return await intoTrash(from, join(xdg || join(home, '.local', 'share'), 'Trash'), from);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
  }
  const top = await mountOf(from);
  try {
    return await intoTrash(from, join(top, `.Trash-${process.getuid?.() ?? 0}`), relative(top, from));
  } catch (e) {
    throw new NoBinError(`The drive at ${top} has no trash and none could be made there (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}).`);
  }
}

async function freeName(dir: string, name: string, taken: (p: string) => Promise<boolean> = exists): Promise<string> {
  const ext = extname(name);
  for (let n = 1; ; n++) {
    const p = join(dir, n === 1 ? name : `${name.slice(0, name.length - ext.length)}.${n}${ext}`);
    if (!(await taken(p))) return p;
  }
}

async function intoTrash(from: string, trash: string, origin: string): Promise<string> {
  const files = join(trash, 'files'), info = join(trash, 'info');
  await mkdir(files, { recursive: true, mode: 0o700 });
  await mkdir(info, { recursive: true, mode: 0o700 });
  const note = (p: string) => join(info, `${basename(p)}.trashinfo`);
  const to = await freeName(files, basename(from), async (p) => (await exists(p)) || (await exists(note(p))));
  const d = new Date();
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
  const where = origin.split('/').map(encodeURIComponent).join('/');
  await writeFile(note(to), `[Trash Info]\nPath=${where}\nDeletionDate=${local}\n`, { flag: 'wx', mode: 0o600 });
  try {
    await rename(from, to);
  } catch (e) {
    await rm(note(to), { force: true });
    throw e;
  }
  return to;
}
