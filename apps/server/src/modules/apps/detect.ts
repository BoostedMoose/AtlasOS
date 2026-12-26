// app.detect: well-known local apps, offered as ready-made entries for the apps section of the settings.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AppConfig } from '../../kernel/config.ts';
import { optionValue, splitCommand } from './cmdline.ts';
import { probe } from './health.ts';

export interface Suggestion {
  app: AppConfig;
  /** where it was found, in plain words */
  reason: string;
  /** an app with the same address or folder is already in the settings */
  configured: boolean;
  /** it answers right now */
  running: boolean;
  note?: string;
}

const WIN = process.platform === 'win32';

const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const subdirs = (p: string) => { try { return readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(p, e.name)); } catch { return []; } };

/** The python line of a ComfyUI portable launcher (run_nvidia_gpu.bat and friends). */
export function comfyCommandFromBat(text: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/python(\.exe)?\b/i.test(line) && /main\.py/i.test(line) && !/^(rem|::|echo)\b/i.test(line)) return line;
  }
  return undefined;
}

function comfyFrom(dir: string): { start: string; port: number; gpu: boolean; note?: string } | undefined {
  const portable = existsSync(join(dir, 'ComfyUI', 'main.py'));
  const checkout = existsSync(join(dir, 'main.py')) && isDir(join(dir, 'comfy'));
  if (!portable && !checkout) return undefined;
  let start = '';
  let gpu = true;
  let note: string | undefined;
  if (portable) {
    const bats = ['run_nvidia_gpu.bat', 'run_amd_gpu.bat', 'run_cpu.bat'].filter((b) => existsSync(join(dir, b)));
    const bat = bats[0];
    if (bat) {
      gpu = !/cpu/i.test(bat);
      const line = comfyCommandFromBat(readFileSync(join(dir, bat), 'utf8'));
      if (line) {
        // the portable build opens a browser window on start; AtlasOS opens it instead
        start = /--windows-standalone-build/.test(line) && !/--disable-auto-launch/.test(line) ? `${line} --disable-auto-launch` : line;
        note = `Start command taken from ${bat}.`;
      } else {
        start = bat;
      }
    }
  } else {
    const py = [
      join(dir, 'venv', 'Scripts', 'python.exe'), join(dir, '.venv', 'Scripts', 'python.exe'),
      join(dir, 'venv', 'bin', 'python'), join(dir, '.venv', 'bin', 'python'),
    ].find(existsSync);
    start = `${py ? `"${py}"` : WIN ? 'python' : 'python3'} main.py`;
    if (!py) note = 'No virtual environment found next to it; the start command uses the system Python.';
  }
  if (!start) return undefined;
  const args = splitCommand(start, 'linux') ?? splitCommand(start) ?? [];
  const port = Number(optionValue(args, '--port')) || 8188;
  return { start, port, gpu, note };
}

/** ComfyUI folders under the home folder, the Desktop and a few usual places, two levels deep. */
function findComfy(): { dir: string; start: string; port: number; gpu: boolean; note?: string }[] {
  const home = homedir();
  const bases = [home, join(home, 'Desktop'), join(home, 'OneDrive', 'Desktop'), join(home, 'Documents'), join(home, 'Downloads'), join(home, 'AI'), join(home, 'ai')]
    .filter(isDir);
  const seen = new Set<string>();
  const out: { dir: string; start: string; port: number; gpu: boolean; note?: string }[] = [];
  for (const base of bases) {
    for (const d of subdirs(base).filter((p) => /comfy/i.test(p.slice(base.length)))) {
      for (const cand of [d, ...subdirs(d).filter((p) => /comfy/i.test(p.slice(d.length)))]) {
        const key = cand.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const found = comfyFrom(cand);
        if (found) { out.push({ dir: cand, ...found }); break; }
      }
    }
  }
  return out;
}

async function json(url: string): Promise<unknown> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return undefined;
    return await res.json();
  } catch {
    return undefined;
  }
}

/** An OpenAI-compatible model server (llama.cpp, Ollama, LM Studio, vLLM, KoboldCpp) on a port of this machine. */
async function modelServer(port: number): Promise<{ kind: string; name: string; health: string; models: string[] } | undefined> {
  const base = `http://127.0.0.1:${port}`;
  const ollama = (await json(`${base}/api/version`)) as { version?: string } | undefined;
  if (ollama?.version) {
    const tags = (await json(`${base}/api/tags`)) as { models?: { name: string }[] } | undefined;
    return { kind: 'ollama', name: 'Ollama', health: '/api/version', models: tags?.models?.map((m) => m.name) ?? [] };
  }
  const list = (await json(`${base}/v1/models`)) as { data?: { id: string }[]; models?: { name?: string; model?: string }[] } | undefined;
  if (!list || (!Array.isArray(list.data) && !Array.isArray(list.models))) return undefined;
  const models = list.data?.map((m) => m.id) ?? list.models?.map((m) => m.name ?? m.model ?? '') ?? [];
  const health = (await json(`${base}/health`)) as { status?: string } | undefined;
  if (health?.status) return { kind: 'llama-server', name: 'llama.cpp server', health: '/health', models };
  if (port === 1234) return { kind: 'lmstudio', name: 'LM Studio', health: '/v1/models', models };
  return { kind: 'openai', name: `Model server on port ${port}`, health: '/v1/models', models };
}

function ollamaBinary(): string | undefined {
  const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
  return (WIN ? [join(local, 'Programs', 'Ollama', 'ollama.exe')] : ['/usr/local/bin/ollama', '/usr/bin/ollama', '/opt/homebrew/bin/ollama']).find(existsSync);
}

const sameUrl = (a?: string, b?: string) => {
  if (!a || !b) return false;
  try {
    const x = new URL(a);
    const y = new URL(b);
    const h = (s: string) => (s === 'localhost' || s === '[::1]' || s === '0.0.0.0' ? '127.0.0.1' : s);
    return h(x.hostname) === h(y.hostname) && (x.port || '80') === (y.port || '80');
  } catch {
    return false;
  }
};

export async function detectApps(input: { apps: AppConfig[]; localBaseUrl: string; localEnabled: boolean; /** projects of the owner that are apps */ projects: () => Promise<Suggestion[]> }): Promise<Suggestion[]> {
  const out: Suggestion[] = [];
  const configured = (s: AppConfig) => input.apps.some((a) => sameUrl(a.url, s.url) || (!!a.cwd && !!s.cwd && a.cwd.toLowerCase() === s.cwd.toLowerCase()));

  for (const c of findComfy()) {
    const app: AppConfig = { id: 'comfyui', name: 'ComfyUI', url: `http://127.0.0.1:${c.port}`, start: c.start, cwd: c.dir, health: '/system_stats', gpu: c.gpu, keepRunning: true };
    const running = (await probe(app.url! + app.health!, 1500)).answered;
    out.push({ app, reason: `ComfyUI folder ${c.dir}`, configured: configured(app), running, note: c.note });
  }

  const ports = [8080, 11434, 1234, 8000, 5001, 5000, 8081];
  const own = (() => { try { return Number(new URL(input.localBaseUrl).port) || undefined; } catch { return undefined; } })();
  if (own && !ports.includes(own)) ports.unshift(own);
  const servers = await Promise.all(ports.map(async (port) => ({ port, s: await modelServer(port) })));
  for (const { port, s } of servers) {
    if (!s) continue;
    const url = `http://127.0.0.1:${port}`;
    const isLocal = input.localEnabled && sameUrl(input.localBaseUrl, url);
    const app: AppConfig = { id: s.kind, name: s.name, url, health: s.health, gpu: true, keepRunning: true };
    if (s.kind === 'ollama') { const bin = ollamaBinary(); if (bin) app.start = `"${bin}" serve`; }
    out.push({
      app, running: true,
      reason: `${s.name} answers on port ${port}${s.models.length ? ` (${s.models.slice(0, 3).join(', ')})` : ''}`,
      configured: configured(app) || isLocal,
      note: isLocal
        ? 'This is the local model server in providers.local; it already appears as the app "Local model". Set providers.local.start to let AtlasOS start and stop it.'
        : s.kind === 'ollama' ? undefined : 'Add its start command if AtlasOS should start and stop it.',
    });
  }

  const bin = ollamaBinary();
  if (bin && !out.some((s) => s.app.id === 'ollama')) {
    const app: AppConfig = { id: 'ollama', name: 'Ollama', url: 'http://127.0.0.1:11434', start: `"${bin}" serve`, health: '/api/version', gpu: true, keepRunning: true };
    out.push({ app, reason: `Ollama is installed at ${bin}`, configured: configured(app), running: false });
  }
  return [...await input.projects(), ...out];
}
