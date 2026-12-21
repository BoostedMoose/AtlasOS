// Machine stats of this machine: CPU, RAM, and the GPU (nvidia-smi when present, systeminformation otherwise).
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { cpus, freemem, totalmem } from 'node:os';

export interface GpuSample { name: string; utilPct: number; vramUsedGb: number; vramTotalGb: number }

const gb = (mib: number) => Math.round((mib / 1024) * 10) / 10;

/** A number from an nvidia-smi field; "[N/A]", "[Not Supported]" and units are tolerated. */
function num(field: string | undefined): number | undefined {
  if (!field) return undefined;
  const m = /-?\d+(?:\.\d+)?/.exec(field.replace(',', '.'));
  return m ? Number(m[0]) : undefined;
}

/**
 * Parse `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits`.
 * One line per GPU. The last three fields are numbers; the name is everything before them (it may hold commas).
 * Lines that do not parse (warnings, a header, an error text) are skipped.
 */
export function parseNvidiaSmi(text: string): GpuSample[] {
  const out: GpuSample[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const f = line.split(',').map((s) => s.trim());
    if (f.length < 4) continue;
    const total = num(f[f.length - 1]);
    const used = num(f[f.length - 2]);
    const util = num(f[f.length - 3]);
    const name = f.slice(0, f.length - 3).join(', ');
    if (total === undefined || !(total > 0) || !name || /^name$/i.test(name)) continue;
    out.push({
      name,
      utilPct: util !== undefined ? Math.max(0, Math.min(100, util)) : 0,
      vramUsedGb: used !== undefined ? gb(Math.max(0, used)) : 0,
      vramTotalGb: gb(total),
    });
  }
  return out;
}

/** Several GPUs are shown as one: the first name, summed memory, highest utilisation. */
export function combineGpus(list: GpuSample[]): GpuSample | undefined {
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  return {
    name: `${list[0].name} ×${list.length}`,
    utilPct: Math.max(...list.map((g) => g.utilPct)),
    vramUsedGb: Math.round(list.reduce((s, g) => s + g.vramUsedGb, 0) * 10) / 10,
    vramTotalGb: Math.round(list.reduce((s, g) => s + g.vramTotalGb, 0) * 10) / 10,
  };
}

function nvidiaSmiCandidates(): string[] {
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
    const sys = process.env.SystemRoot ?? 'C:\\Windows';
    return ['nvidia-smi', `${sys}\\System32\\nvidia-smi.exe`, `${pf}\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe`];
  }
  return ['nvidia-smi', '/usr/bin/nvidia-smi', '/usr/local/bin/nvidia-smi'];
}

const QUERY = ['--query-gpu=name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'];

export class MachineSampler {
  private lastCpu = cpus().map((c) => c.times);
  private smi: string | null | undefined; // undefined: not looked for yet; null: absent
  private smiRetryAt = 0;
  private siGpu: { at: number; gpu?: GpuSample } = { at: 0 };

  cpuPct(): number {
    const now = cpus().map((c) => c.times);
    let idle = 0;
    let total = 0;
    now.forEach((t, i) => {
      const p = this.lastCpu[i];
      if (!p) return;
      const sum = (x: typeof t) => x.user + x.nice + x.sys + x.idle + x.irq;
      total += sum(t) - sum(p);
      idle += t.idle - p.idle;
    });
    this.lastCpu = now;
    return total > 0 ? Math.round((1 - idle / total) * 1000) / 10 : 0;
  }

  ram(): { usedGb: number; totalGb: number } {
    const total = totalmem();
    let free = freemem();
    if (process.platform === 'linux' && existsSync('/proc/meminfo')) {
      const m = /MemAvailable:\s+(\d+)\s*kB/.exec(readFileSync('/proc/meminfo', 'utf8'));
      if (m) free = Number(m[1]) * 1024;
    }
    const g = (b: number) => Math.round((b / 1024 ** 3) * 10) / 10;
    return { usedGb: g(total - free), totalGb: g(total) };
  }

  private run(file: string): Promise<string | null> {
    return new Promise((resolve) => {
      execFile(file, QUERY, { windowsHide: true, timeout: 4000 }, (err, stdout) => resolve(err ? null : String(stdout)));
    });
  }

  async gpu(): Promise<GpuSample | undefined> {
    if (this.smi === undefined || (this.smi === null && Date.now() > this.smiRetryAt)) {
      this.smi = null;
      for (const c of nvidiaSmiCandidates()) {
        if (c.includes('\\') || c.includes('/')) { if (!existsSync(c)) continue; }
        const out = await this.run(c);
        if (out !== null && parseNvidiaSmi(out).length) { this.smi = c; break; }
      }
      if (this.smi === null) this.smiRetryAt = Date.now() + 5 * 60_000;
    }
    if (this.smi) {
      const out = await this.run(this.smi);
      const list = out ? parseNvidiaSmi(out) : [];
      if (list.length) return combineGpus(list);
    }
    return this.gpuFromSi();
  }

  /** Without nvidia-smi: systeminformation, at most once a minute (it is slow). */
  private async gpuFromSi(): Promise<GpuSample | undefined> {
    if (Date.now() - this.siGpu.at < 60_000) return this.siGpu.gpu;
    this.siGpu.at = Date.now();
    try {
      const si = (await import('systeminformation')).default;
      const g = await si.graphics();
      const c = g.controllers.filter((x) => (x.vram ?? 0) > 0 || x.memoryTotal).sort((a, b) => (b.memoryTotal ?? b.vram ?? 0) - (a.memoryTotal ?? a.vram ?? 0))[0];
      if (!c) return (this.siGpu.gpu = undefined);
      const total = c.memoryTotal ?? c.vram ?? 0;
      this.siGpu.gpu = {
        name: c.model || c.vendor || 'GPU',
        utilPct: c.utilizationGpu ?? 0,
        vramUsedGb: gb(c.memoryUsed ?? 0),
        vramTotalGb: gb(total),
      };
    } catch {
      this.siGpu.gpu = undefined;
    }
    return this.siGpu.gpu;
  }
}
