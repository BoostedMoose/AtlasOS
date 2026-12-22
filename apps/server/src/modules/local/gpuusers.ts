// Which programs use the graphics card now, and how much. nvidia-smi knows this per program on Linux only; on
// Windows the system's own counters do. One question takes seconds there, so ask only when there is a reason to.
import { execFile } from 'node:child_process';

export interface GpuUser { pid: number; name: string; utilPct: number; memGb: number }

/** what draws the desktop, plays videos, or is the model itself: none of it is a reason to clear the graphics card */
const NOT_A_REASON = /^(llama-server|dwm|csrss|explorer|winlogon|system|xorg|xwayland|gnome-shell|kwin\w*|plasmashell|firefox|chrome|chromium|msedge|msedgewebview2|brave|opera|vivaldi|zen|discord|code|obs64|obs)$/i;

/** It works on the card and holds enough of its memory to be more than a window with an animation. */
export const needsGpu = (u: GpuUser) => u.utilPct >= 25 && u.memGb >= 0.5 && !NOT_A_REASON.test(u.name);

const WINDOWS = `$ErrorActionPreference='Stop'
$u=@{}
function Row($n){ if($n -match '^pid_(\\d+)_'){ $id=[int]$matches[1]; if(-not $u[$id]){ $u[$id]=@{util=0;mem=0} }; $u[$id] } }
Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.UtilizationPercentage -gt 0 -and $_.Name -match 'engtype_(3D|Compute|Cuda|Graphics)' } | ForEach-Object { $r=Row $_.Name; if($r){ $r.util+=$_.UtilizationPercentage } }
Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory | Where-Object { $_.TotalCommitted -gt 200MB } | ForEach-Object { $r=Row $_.Name; if($r){ $r.mem+=$_.TotalCommitted } }
$u.Keys | ForEach-Object { $p=Get-Process -Id $_ -ErrorAction SilentlyContinue; if($p){ '{0}|{1}|{2}|{3}' -f $_,$u[$_].util,$u[$_].mem,$p.ProcessName } }`;

/** Lines "pid|percent|bytes|name". */
export function parseWindows(text: string): GpuUser[] {
  const out: GpuUser[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d+)\|(\d+)\|(\d+)\|(.+)$/.exec(line.trim());
    if (m) out.push({ pid: Number(m[1]), utilPct: Math.min(100, Number(m[2])), memGb: Math.round(Number(m[3]) / 1024 ** 3 * 10) / 10, name: m[4]! });
  }
  return out;
}

/** `nvidia-smi pmon -c 1 -s um`: the columns are named in the first line, "-" stands for nothing. */
export function parsePmon(text: string): GpuUser[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const head = lines.find((l) => /^#.*\bpid\b/.test(l))?.replace('#', ' ').trim().split(/\s+/);
  if (!head) return [];
  const at = (n: string) => head.indexOf(n);
  const users = new Map<number, GpuUser>();
  for (const l of lines) {
    if (l.startsWith('#')) continue;
    const f = l.trim().split(/\s+/);
    const pid = Number(f[at('pid')]);
    if (!pid) continue;
    const num = (n: string) => (at(n) < 0 ? 0 : Number(f[at(n)]) || 0);
    const name = f.slice(at('command')).join(' ').split('/').pop() || String(pid);
    const u = users.get(pid) ?? { pid, name, utilPct: 0, memGb: 0 };
    u.utilPct = Math.min(100, u.utilPct + num('sm'));
    u.memGb = Math.round((u.memGb + num('fb') / 1024) * 10) / 10;
    users.set(pid, u);
  }
  return [...users.values()];
}

/** undefined: this machine does not say */
export function gpuUsers(): Promise<GpuUser[] | undefined> {
  const [file, args, parse] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS], parseWindows] as const
    : ['nvidia-smi', ['pmon', '-c', '1', '-s', 'um'], parsePmon] as const;
  return new Promise((resolve) => {
    execFile(file, [...args], { windowsHide: true, timeout: 30_000 }, (err, out) => resolve(err ? undefined : parse(String(out))));
  });
}
