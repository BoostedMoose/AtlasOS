// Knowledge: offline Wikipedia and other Kiwix archives for Atlas and the owner.
// Runs kiwix-serve (kiwix-tools) as a child process on loopback, offers search and reading as actions and as the
// `knowledge` service, and shows the archives to the owner's browser through a read-only proxy behind the login.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect, createServer } from 'node:net';
import { join, parse } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Json } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import { slug } from '../../kernel/store.ts';
import { resourceFolders } from '../../kernel/config.ts';
import type { KnowledgeSource } from '../../kernel/config.ts';
import type { Knowledge } from '../../kernel/services.ts';
import { cleanArticle, decodeEntities, fit } from './clean.ts';
import { GIB, detectZims, zimHeader } from './detect.ts';
import { contentPath, makeRef, parseRef, refFromLink } from './ref.ts';
import { TOOL_DIR, findKiwixServe, installKiwixServe } from './tool.ts';

/** URL root kiwix-serve is started with. It is also the address under which AtlasOS serves the archives to the browser. */
export const ROOT_URL = '/api/knowledge/kiwix';
const READY_TIMEOUT_MS = 5 * 60_000;
const INSTALL_RETRY_MS = 10 * 60_000;
const DEFAULT_CHARS = 8000;
const MAX_CHARS = 100_000;
const MAX_HTML_BYTES = 24 * 1024 * 1024;

interface Book {
  /** the name kiwix-serve uses in its URLs */
  name: string;
  uuid: string;
  /** the archive's own name (the same for two editions of Wikipedia), used to avoid duplicate search hits */
  family: string;
  title: string;
  summary: string;
  articles: number;
  file: string;
  sourceId: string;
}

type SourceProblem = 'missing' | 'drive' | 'empty' | 'damaged';

interface SourceState {
  src: KnowledgeSource;
  files: string[];
  sizeBytes: number;
  problem?: { kind: SourceProblem; text: string };
}

const tidy = (p: string) => p.trim().replace(/^"(.*)"$/, '$1');

/** Is the drive or mount the path lives on missing (as opposed to just the file)? */
function driveMissing(path: string): boolean {
  if (process.platform === 'win32') {
    const root = parse(path).root;
    return !!root && /^[a-zA-Z]:\\$/.test(root) && !existsSync(root);
  }
  const m = /^(\/(?:run\/media\/[^/]+|media\/[^/]+|mnt))\/([^/]+)/.exec(path);
  return !!m && !existsSync(join(m[1], m[2]));
}

function zimFilesIn(dir: string, depth = 0): string[] {
  const out: string[] = [];
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isFile() && /\.zim$/i.test(e.name)) out.push(full);
    else if (e.isDirectory() && depth < 1) out.push(...zimFilesIn(full, depth + 1));
  }
  return out.sort();
}

function resolveSource(src: KnowledgeSource): SourceState {
  const path = tidy(src.path ?? '');
  const state: SourceState = { src, files: [], sizeBytes: 0 };
  if (!path) { state.problem = { kind: 'missing', text: 'No path is set.' }; return state; }
  let st;
  try { st = statSync(path); } catch {
    state.problem = driveMissing(path)
      ? { kind: 'drive', text: `The drive holding ${path} is not connected.` }
      : { kind: 'missing', text: `${path} does not exist.` };
    return state;
  }
  const candidates = st.isDirectory() ? zimFilesIn(path) : [path];
  if (st.isDirectory() && !candidates.length) { state.problem = { kind: 'empty', text: `There is no .zim file in ${path}.` }; return state; }
  const bad: string[] = [];
  for (const f of candidates) {
    if (zimHeader(f).ok) { state.files.push(f); state.sizeBytes += statSync(f).size; } else bad.push(f);
  }
  if (bad.length) {
    state.problem = { kind: 'damaged', text: `${bad.length === 1 ? bad[0] : `${bad.length} files in ${path}`} ${bad.length === 1 ? 'is not a valid' : 'are not valid'} ZIM file${bad.length === 1 ? '' : 's'} (damaged, or still downloading).` };
  }
  return state;
}

const gb = (bytes: number) => Math.round((bytes / GIB) * 10) / 10;
const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${Math.round(n / 1e3)} k` : String(n));

/** Windows lets a program bind 127.0.0.1:port next to one that listens on 0.0.0.0:port, so a bind test alone is not enough: also see whether anything answers. */
async function portFree(port: number): Promise<boolean> {
  const answers = await new Promise<boolean>((resolve) => {
    const s = connect({ host: '127.0.0.1', port });
    s.setTimeout(1000, () => { s.destroy(); resolve(false); });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
  if (answers) return false;
  for (const host of ['127.0.0.1', '0.0.0.0']) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = createServer();
      s.once('error', () => resolve(false));
      s.listen(port, host, () => s.close(() => resolve(true)));
    });
    if (!ok) return false;
  }
  return true;
}

const xmlText = (s: string) => decodeEntities(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/\s+/g, ' ').trim();
const tag = (xml: string, name: string) => new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(xml)?.[1];

export function parseCatalog(xml: string): { uuid: string; name: string; family: string; title: string; summary: string; articles: number }[] {
  const out = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const uuid = /<id>urn:uuid:([^<]+)<\/id>/.exec(e)?.[1];
    const name = /<link[^>]*type="text\/html"[^>]*href="[^"]*\/content\/([^"]+)"/.exec(e)?.[1] ?? /href="[^"]*\/content\/([^"]+)"[^>]*type="text\/html"/.exec(e)?.[1];
    if (!uuid || !name) continue;
    out.push({
      uuid, name: decodeURIComponent(name), family: xmlText(tag(e, 'name') ?? name),
      title: xmlText(tag(e, 'title') ?? name), summary: xmlText(tag(e, 'summary') ?? ''), articles: Number(tag(e, 'articleCount') ?? 0) || 0,
    });
  }
  return out;
}

export function parseSearch(xml: string): { title: string; snippet: string; link: string }[] {
  const out = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const e = m[1];
    const title = xmlText(tag(e, 'title') ?? '');
    const link = xmlText(tag(e, 'link') ?? '');
    const raw = tag(e, 'description') ?? '';
    const snippet = decodeEntities(raw.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim().replace(/^\.{3}\s*/, '… ').replace(/\s*\.{3,}$/, ' …').trim();
    if (title && link) out.push({ title, snippet, link });
  }
  return out;
}

let begin: (() => void) | undefined;

export default defineModule({
  id: 'knowledge',
  name: 'Knowledge',
  description: 'Offline Wikipedia and other Kiwix archives for Atlas and the owner (kiwix-serve).',
  order: 120,
  setup(ctx: ModuleContext) {
    const { config, store, log } = ctx;

    let proc: ChildProcess | null = null;
    let runKey = '';
    let port = 0;
    let books: Book[] = [];
    let sources: SourceState[] = [];
    let phase: 'idle' | 'starting' | 'running' | 'failed' = 'idle';
    let phaseReason = '';
    let toolPath = '';
    let ready: Promise<void> | null = null;
    let lastFail = 0;
    let failures = 0;
    let installing = false;
    /** when a missing kiwix-serve may be fetched again after a failed try */
    let nextInstall = 0;
    let installError = '';
    const installLog: string[] = [];
    let startedAt = 0;
    let readyMs = 0;
    let stderrTail: string[] = [];
    let retryTimer: NodeJS.Timeout | undefined;

    // ── notices: one per problem, not again while it stays open or was dismissed ──
    interface Problem { title: string; detail: string; thing?: string }
    const raised = new Map<string, string>();
    let fromSettings = new Map<string, Problem>();
    let fromRuntime = new Map<string, Problem>();
    const applyProblems = () => {
      const all = new Map([...fromSettings, ...fromRuntime]);
      for (const [key, p] of all) {
        if (raised.has(key)) continue;
        const { item } = store.ask({ kind: 'notice', key: `knowledge:${key}`, level: 3, title: p.title, detail: p.detail, thing: p.thing, options: [{ id: 'ok', label: 'OK' }], data: { source: 'knowledge', key } });
        raised.set(key, item.id);
      }
      for (const [key, id] of [...raised]) {
        if (all.has(key)) continue;
        store.withdrawAttention(id);
        raised.delete(key);
      }
    };
    const forgetProblems = () => {
      for (const id of raised.values()) store.withdrawAttention(id);
      raised.clear();
    };

    const thingId = (s: KnowledgeSource) => `knowledge:${slug(s.id)}`;

    function showOnMap() {
      const list = config.value.knowledge.sources ?? [];
      store.sync('knowledge', 'knowledge', list.map((src) => {
        const st = sources.find((s) => s.src.id === src.id);
        const mine = books.filter((b) => b.sourceId === src.id);
        const articles = mine.reduce((n, b) => n + b.articles, 0);
        const title = mine.length ? mine.map((b) => b.title).join(' + ') : '';
        let state: 'running' | 'starting' | 'stopped' | 'offline' | 'bad' | 'warn' = 'stopped';
        let summary = 'Switched off';
        if (src.enabled !== false) {
          if (st?.problem) {
            state = st.problem.kind === 'damaged' ? 'bad' : 'offline';
            summary = st.problem.text;
          } else if (phase === 'running' && mine.length) {
            state = 'running';
            summary = `${count(articles)} articles · ${gb(st?.sizeBytes ?? 0)} GB`;
          } else if (phase === 'starting') {
            state = 'starting';
            summary = 'Opening the archive …';
          } else if (phase === 'failed') {
            state = 'warn';
            summary = phaseReason;
          }
        }
        return {
          id: thingId(src), name: src.name || src.id, parent: `machine:${config.value.machine.id}`, state, summary,
          attrs: { path: tidy(src.path ?? ''), sizeGb: gb(st?.sizeBytes ?? 0), title, articles, enabled: src.enabled !== false },
        };
      }));
    }

    // ── the kiwix-serve child process ──

    async function stopServer() {
      clearTimeout(retryTimer);
      const p = proc;
      proc = null;
      runKey = '';
      books = [];
      ready = null;
      if (!p || p.exitCode !== null) return;
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 4000);
        p.once('exit', () => { clearTimeout(t); resolve(); });
        try { p.kill(); } catch { resolve(); }
      });
    }

    const base = () => `http://127.0.0.1:${port}${ROOT_URL}`;

    async function get(path: string, ms = 30_000) {
      return fetch(base() + path, { signal: AbortSignal.timeout(ms) });
    }

    async function waitReady(child: ChildProcess): Promise<void> {
      const t0 = Date.now();
      let exited = false;
      child.once('exit', () => { exited = true; });
      while (Date.now() - t0 < READY_TIMEOUT_MS) {
        if (exited) throw new Error(stderrTail.slice(-4).join(' ').trim() || 'kiwix-serve stopped right after it started.');
        try {
          const res = await get('/catalog/v2/entries?count=500', 5000);
          if (res.ok) return;
        } catch { /* not listening yet */ }
        await new Promise((r) => setTimeout(r, 150));
      }
      throw new Error('kiwix-serve did not answer in time.');
    }

    async function start(exe: string, files: string[], key: string) {
      port = config.value.knowledge.port;
      stderrTail = [];
      phase = 'starting';
      phaseReason = '';
      showOnMap();
      const args = ['-i', '127.0.0.1', '-p', String(port), '-r', ROOT_URL, '-z', '-k', '-a', String(process.pid), ...files];
      const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      proc = child;
      runKey = key;
      startedAt = Date.now();
      const eat = (chunk: Buffer) => { for (const l of String(chunk).split(/\r?\n/)) if (l.trim() && !/is running and can be accessed|^\s*- https?:\/\//.test(l)) { stderrTail.push(l.trim()); if (stderrTail.length > 20) stderrTail.shift(); } };
      child.stdout?.on('data', eat);
      child.stderr?.on('data', eat);
      child.on('error', (e) => { stderrTail.push(e.message); });
      child.on('exit', (code) => {
        if (proc !== child) return;
        proc = null;
        runKey = '';
        books = [];
        ready = null;
        failures++;
        lastFail = Date.now();
        phase = 'failed';
        phaseReason = `The archive server stopped unexpectedly (exit code ${code}). ${stderrTail.slice(-2).join(' ')}`.trim();
        log.warn(phaseReason);
        fromRuntime = new Map([['crash', { title: 'The knowledge server stopped', detail: `${phaseReason} AtlasOS will try again.` }]]);
        applyProblems();
        showOnMap();
        const delay = failures <= 3 ? [2000, 5000, 15000][failures - 1] : 5 * 60_000;
        retryTimer = setTimeout(() => void sync(), delay);
      });

      ready = (async () => {
        await waitReady(child);
        const res = await get('/catalog/v2/entries?count=500');
        const entries = parseCatalog(await res.text());
        const byUuid = new Map<string, string>();
        for (const f of files) {
          const h = zimHeader(f);
          if (h.uuid) byUuid.set(h.uuid, f);
        }
        const found: Book[] = [];
        for (const e of entries) {
          const file = byUuid.get(e.uuid);
          if (!file) continue;
          const owner = sources.find((s) => s.files.includes(file));
          found.push({ ...e, file, sourceId: owner?.src.id ?? '' });
        }
        books = found;
        readyMs = Date.now() - startedAt;
        phase = 'running';
        failures = 0;
        log.info(`kiwix-serve is up on port ${port} after ${(readyMs / 1000).toFixed(1)} s with ${books.length} archive(s).`);
        const served = new Set(books.map((b) => b.file));
        fromRuntime = new Map();
        for (const s of sources) {
          for (const f of s.files) {
            if (!served.has(f) && files.includes(f)) {
              fromRuntime.set(`skipped:${f}`, { title: `Knowledge: ${f} could not be opened`, detail: 'kiwix-serve refused this file. It may be damaged or an incomplete download. Replace it, or switch the source off in Settings → Knowledge.', thing: thingId(s.src) });
            }
          }
        }
        applyProblems();
        showOnMap();
      })().catch(async (e: Error) => {
        if (proc === child) {
          phase = 'failed';
          phaseReason = `The archive server did not start: ${e.message}`;
          fromRuntime = new Map([['start', { title: 'The knowledge server did not start', detail: phaseReason }]]);
          await stopServer();
          lastFail = Date.now();
          failures++;
          applyProblems();
        }
        showOnMap();
        throw e;
      });
      ready.catch(() => {});
      return ready;
    }

    /** Fetch kiwix-serve into AtlasOS's own tools folder: when it is missing, or when the owner asks. */
    async function install() {
      if (installing) throw new ActionError('The installation is already running.');
      installing = true;
      installLog.length = 0;
      const say = (t: string) => { installLog.push(t); store.emit('knowledge.install', { text: t }); log.info(t); };
      try {
        // a running copy cannot be overwritten; it is started again afterwards
        await stopServer();
        if (phase === 'running' || phase === 'starting') phase = 'idle';
        const done = await installKiwixServe(say);
        installError = '';
        return { ok: true, path: done.path, version: done.version, file: done.file, steps: [...installLog] };
      } catch (e) {
        installError = (e as Error).message;
        nextInstall = Date.now() + INSTALL_RETRY_MS;
        say(`Failed: ${installError}`);
        throw new ActionError(installError);
      } finally {
        installing = false;
        void sync();
      }
    }

    // ── reconcile the process with the settings ──

    let chain: Promise<unknown> = Promise.resolve();
    const sync = (): Promise<unknown> => (chain = chain.then(reconcile, reconcile));

    async function reconcile() {
      try {
        const cfg = config.value.knowledge;
        sources = (cfg.sources ?? []).filter((s) => s.enabled !== false).map(resolveSource);
        fromSettings = new Map();
        for (const s of sources) {
          if (!s.problem) continue;
          const hint = s.problem.kind === 'drive' ? ' It is picked up again when the drive is back.' : ' Check the path in Settings → Knowledge.';
          fromSettings.set(`src:${s.src.id}:${s.problem.kind}`, { title: `Knowledge: "${s.src.name || s.src.id}" is not available`, detail: s.problem.text + hint, thing: thingId(s.src) });
        }
        const files = [...new Set(sources.flatMap((s) => s.files))].sort();
        const exe = findKiwixServe();
        toolPath = exe ?? '';
        const finish = () => { applyProblems(); showOnMap(); };

        if (!files.length) {
          await stopServer();
          phase = 'idle';
          phaseReason = '';
          fromRuntime = new Map();
          return finish();
        }
        if (!exe) {
          await stopServer();
          if (!installing && Date.now() >= nextInstall) void install().catch(() => {});
          phase = 'failed';
          phaseReason = installing ? 'AtlasOS is downloading kiwix-serve, the program that opens the archives.' : 'kiwix-serve, the program that opens the archives, is missing.';
          fromRuntime = installing ? new Map() : new Map([['tool', { title: 'Knowledge: kiwix-serve could not be installed', detail: `${installError} AtlasOS tries again on its own; Install in Settings → Knowledge does it now.`.trim() }]]);
          return finish();
        }
        const key = JSON.stringify([exe, cfg.port, files]);
        if (proc && runKey === key) return finish();

        await stopServer();
        fromRuntime = new Map();
        if (!(await portFree(cfg.port))) {
          phase = 'failed';
          phaseReason = `Port ${cfg.port} is used by another program.`;
          fromRuntime = new Map([['port', { title: `Knowledge: port ${cfg.port} is taken`, detail: `Another program already uses port ${cfg.port}, so the archive server cannot start. Choose a different port in Settings → Knowledge.` }]]);
          return finish();
        }
        start(exe, files, key).catch(() => {});
        finish();
      } catch (e) {
        log.error('reconcile failed', e);
        phase = 'failed';
        phaseReason = (e as Error).message;
        fromRuntime = new Map([['internal', { title: 'Knowledge could not be set up', detail: phaseReason }]]);
        applyProblems();
        showOnMap();
      }
    }

    begin = () => {
      // notices left open by an earlier run belong to this module: keep them while they still apply, withdraw them otherwise
      for (const a of store.attention.values()) {
        if (a.state === 'open' && a.data?.source === 'knowledge' && typeof a.data.key === 'string') raised.set(a.data.key, a.id);
      }
      void sync();
    };

    config.onChange((_c, changed) => {
      if (!changed.includes('knowledge')) return;
      forgetProblems();
      failures = 0;
      void sync();
    });

    // a drive that comes back, a file that finishes downloading, a crashed server after its pause
    const tick = setInterval(() => {
      const cfg = config.value.knowledge;
      const now = (cfg.sources ?? []).filter((x) => x.enabled !== false).map(resolveSource);
      const files = [...new Set(now.flatMap((x) => x.files))].sort();
      const exe = findKiwixServe();
      const want = files.length && exe ? JSON.stringify([exe, cfg.port, files]) : '';
      const changed = JSON.stringify(now.map((x) => x.problem?.kind ?? '')) !== JSON.stringify(sources.map((x) => x.problem?.kind ?? ''));
      const backoff = Math.min(300_000, 15_000 * 2 ** failures);
      if (files.length && !exe && !installing && Date.now() >= nextInstall) return void sync();
      if (changed || (want !== runKey && !(phase === 'failed' && Date.now() - lastFail < backoff))) void sync();
    }, 30_000);
    tick.unref();

    ctx.onStop(async () => {
      clearInterval(tick);
      clearTimeout(retryTimer);
      await stopServer();
    });

    // ── search and read ──

    async function running(): Promise<void> {
      if (phase === 'idle' || !ready) {
        const anyOn = (config.value.knowledge.sources ?? []).some((s) => s.enabled !== false);
        throw new ActionError(anyOn
          ? `The knowledge archives are not available right now: ${phaseReason || sources.find((s) => s.problem)?.problem?.text || 'see Settings → Knowledge'}`
          : 'No knowledge archive is switched on. Get one in Settings → Resources, or add a Kiwix .zim file in Settings → Knowledge.');
      }
      try {
        await Promise.race([ready, new Promise((_, rej) => setTimeout(() => rej(new Error('still opening')), 120_000))]);
      } catch (e) {
        throw new ActionError(`The knowledge archives are ${(e as Error).message === 'still opening' ? 'still opening (large archives take a while on first use); try again in a minute' : `not available: ${phaseReason || (e as Error).message}`}.`);
      }
    }

    const sourceLabel = (b: Book) => {
      const src = (config.value.knowledge.sources ?? []).find((s) => s.id === b.sourceId);
      const name = src?.name || b.sourceId || b.title;
      return books.filter((x) => x.sourceId === b.sourceId).length > 1 ? `${name}: ${b.title}` : name;
    };

    type Hit = { title: string; snippet: string; ref: string; source: string; family: string };

    async function suggest(b: Book, query: string, limit: number): Promise<{ value: string; path: string }[]> {
      const res = await get(`/suggest?content=${encodeURIComponent(b.name)}&term=${encodeURIComponent(query)}&count=${limit}`).catch(() => null);
      if (!res?.ok) return [];
      const list = (await res.json().catch(() => [])) as { value?: string; path?: string; kind?: string }[];
      return list.filter((x) => x.path && x.kind === 'path').map((x) => ({ value: decodeEntities(x.value ?? x.path!).trim(), path: x.path! }));
    }

    /** Wikipedia-style archives address an article by its title with underscores; ask for that address directly. */
    async function directTitle(b: Book, query: string): Promise<{ value: string; path: string }[]> {
      const asTyped = query.trim().replace(/\s+/g, '_');
      const paths = [...new Set([asTyped, asTyped.charAt(0).toUpperCase() + asTyped.slice(1)])].filter((p) => p && !p.includes('/') && p.length < 200);
      const found = await Promise.all(paths.map(async (path) => {
        const res = await fetch(base() + contentPath(ROOT_URL, b.name, path).slice(ROOT_URL.length), { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(10_000) }).catch(() => null);
        return res && (res.status === 200 || (res.status >= 300 && res.status < 400)) ? { value: path.replace(/_/g, ' '), path } : null;
      }));
      return found.filter((x): x is { value: string; path: string } => !!x);
    }

    async function searchBook(b: Book, query: string, limit: number): Promise<Hit[]> {
      const [res, titles, direct] = await Promise.all([
        get(`/search?pattern=${encodeURIComponent(query)}&books.name=${encodeURIComponent(b.name)}&format=xml&pageLength=${limit}`).catch(() => null),
        suggest(b, query, 5),
        directTitle(b, query),
      ]);
      const source = sourceLabel(b);
      const hits: Hit[] = [];
      if (res?.ok) {
        for (const h of parseSearch(await res.text())) {
          const ref = refFromLink(h.link, ROOT_URL);
          if (ref) hits.push({ title: h.title, snippet: h.snippet, ref, source, family: b.family });
        }
      }
      // an article whose title is exactly what was asked for goes first (full-text ranking alone can bury it); archives without a full-text index answer by title only
      const norm = (t: string) => t.toLowerCase().replace(/[\s_]+/g, ' ').trim();
      const exact = [...direct, ...titles].filter((t) => norm(t.value) === norm(query)).sort((x, y) => Number(y.value === query) - Number(x.value === query));
      const byTitle = res?.ok ? exact : [...direct, ...titles];
      const front: Hit[] = [];
      for (const t of byTitle) {
        if (front.some((f) => f.ref === makeRef(b.name, t.path))) continue;
        const ref = makeRef(b.name, t.path);
        const i = hits.findIndex((h) => h.ref === ref);
        front.push(i >= 0 ? hits.splice(i, 1)[0] : { title: t.value, snippet: '', ref, source, family: b.family });
      }
      return [...front, ...hits];
    }

    async function search(query: string, limit = 8) {
      const q = String(query ?? '').trim();
      if (!q) throw new ActionError('"query" is empty. Say what to look up.');
      const n = Math.max(1, Math.min(25, Math.floor(Number(limit) || 8)));
      await running();
      const per = await Promise.all(books.map((b) => searchBook(b, q, n)));
      const seen = new Set<string>();
      const out: { title: string; snippet: string; ref: string; source: string }[] = [];
      for (let i = 0; out.length < n; i++) {
        let any = false;
        for (const list of per) {
          const h = list[i];
          if (!h) continue;
          any = true;
          const k = `${h.family}|${h.title.toLowerCase()}`;
          if (seen.has(k)) continue;
          seen.add(k);
          out.push({ title: h.title, snippet: h.snippet, ref: h.ref, source: h.source });
          if (out.length >= n) break;
        }
        if (!any) break;
      }
      return out;
    }

    async function read(ref: string, maxChars = DEFAULT_CHARS) {
      const r = String(ref ?? '').trim();
      if (!r) throw new ActionError('"ref" is empty. Use the ref of a search result.');
      const limit = Math.max(500, Math.min(MAX_CHARS, Math.floor(Number(maxChars) || DEFAULT_CHARS)));
      await running();
      // the address of a page in the artifact tile is a ref too
      let parsed = parseRef(refFromLink(r, ROOT_URL) ?? r);
      if (!parsed || !books.some((b) => b.name === parsed!.book)) {
        const asked = r.replace(/_/g, ' ');
        const hits = await search(asked, 3);
        const hit = hits.find((h) => h.title === asked) ?? hits.find((h) => h.title.toLowerCase() === asked.toLowerCase()) ?? hits[0];
        parsed = hit ? parseRef(hit.ref) : null;
        if (!parsed) throw new ActionError(`Nothing in the archives matches "${r}". Search with other words first.`);
      }
      const res = await get(contentPath(ROOT_URL, parsed.book, parsed.path).slice(ROOT_URL.length), 60_000).catch((e: Error) => { throw new ActionError(`The article could not be fetched: ${e.message}`); });
      if (res.status === 404) throw new ActionError(`The article "${parsed.path}" does not exist in ${parsed.book}. Search again to get a valid ref.`);
      if (!res.ok) throw new ActionError(`The archive answered ${res.status} for that article.`);
      const type = res.headers.get('content-type') ?? '';
      if (!/html|xml/.test(type)) throw new ActionError(`That entry is not a text article (${type || 'unknown type'}).`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_HTML_BYTES) throw new ActionError('That article is too large to read.');
      const cleaned = cleanArticle(buf.toString('utf8'));
      const fitted = fit(cleaned.blocks, limit);
      const finalRef = refFromLink(new URL(res.url).pathname, ROOT_URL) ?? makeRef(parsed.book, parsed.path);
      const final = parseRef(finalRef) ?? parsed;
      const rest = fitted.totalChars - fitted.text.length;
      const text = fitted.cut
        ? `${fitted.text}\n\n[Cut here: about ${rest} more characters follow. Ask again with a larger maxChars to read on.]`
        : fitted.text;
      const book = books.find((b) => b.name === final.book);
      return {
        title: cleaned.title || final.path.replace(/_/g, ' '),
        text,
        url: contentPath(ROOT_URL, final.book, final.path),
        ref: finalRef,
        source: book ? sourceLabel(book) : final.book,
        truncated: fitted.cut,
        totalChars: fitted.totalChars,
      };
    }

    const service: Knowledge = {
      available: () => phase === 'running' && books.length > 0,
      search,
      read: async (ref, maxChars) => {
        const { title, text, url } = await read(ref, maxChars);
        return { title, text, url };
      },
    };
    ctx.provide('knowledge', service);

    // ── actions ──

    ctx.action({
      name: 'knowledge.status',
      description: 'Are the offline knowledge archives (Wikipedia and others) available? Lists the sources, whether each is running, and why not if it is not.',
      handler: () => {
        const list = config.value.knowledge.sources ?? [];
        const reason = phase === 'running' ? undefined
          : installing ? 'kiwix-serve is being installed.'
          : !list.some((s) => s.enabled !== false) ? 'No archive is switched on. Add a .zim file in Settings → Knowledge.'
          : phaseReason || sources.find((s) => s.problem)?.problem?.text || (phase === 'starting' ? 'The archives are opening.' : 'Not running.');
        return {
          ok: phase === 'running' && books.length > 0,
          reason,
          sources: list.map((src) => {
            const st = sources.find((s) => s.src.id === src.id) ?? resolveSource(src);
            const mine = books.filter((b) => b.sourceId === src.id);
            return {
              id: src.id, name: src.name, path: tidy(src.path ?? ''), sizeGb: gb(st.sizeBytes), running: phase === 'running' && mine.length > 0,
              enabled: src.enabled !== false, problem: src.enabled === false ? undefined : st.problem?.text,
              books: mine.map((b) => ({ ref: b.name, title: b.title, articles: b.articles })),
            };
          }),
          tool: { found: !!toolPath, path: toolPath || undefined, installDir: TOOL_DIR },
          port: config.value.knowledge.port,
          starting: phase === 'starting',
          installing,
          installLog,
          openedInSeconds: readyMs ? Math.round(readyMs / 100) / 10 : undefined,
          browseUrl: ROOT_URL + '/',
        } as unknown as Json;
      },
    });

    ctx.action({
      name: 'knowledge.search',
      description: 'Full-text search in the offline encyclopedia (Wikipedia and other archives the owner added). Returns title, snippet and a ref for knowledge.read. Use it for facts, definitions, technical background.',
      params: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'search words' },
          limit: { type: 'number', description: 'number of results, default 8, at most 25' },
        },
        required: ['query'],
      },
      handler: async ({ query, limit }) => (await search(String(query), limit === undefined ? undefined : Number(limit))) as unknown as Json,
    });

    ctx.action({
      name: 'knowledge.read',
      description: 'Read one article of the offline encyclopedia as plain text. `ref` comes from knowledge.search (a plain article title works too). Long articles are cut at a paragraph boundary at maxChars (default 8000); the result says when it was cut. `url` opens the full article in the owner\'s browser.',
      params: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'ref from knowledge.search, or an article title' },
          maxChars: { type: 'number', description: 'maximum length of the text, default 8000' },
        },
        required: ['ref'],
      },
      handler: async ({ ref, maxChars }) => (await read(String(ref), maxChars === undefined ? undefined : Number(maxChars))) as unknown as Json,
    });

    ctx.action({
      name: 'knowledge.detect',
      description: 'Look for Kiwix .zim files on this computer (every drive\'s top folders, folders named Kiwix, the Kiwix Desktop library). Returns what was found, ready to add as sources.',
      audience: 'owner',
      handler: async () => {
        const have = new Set((config.value.knowledge.sources ?? []).map((s) => tidy(s.path ?? '').toLowerCase()));
        const { found, incomplete } = await detectZims(undefined, resourceFolders(config.value).map((d) => join(d, 'knowledge')));
        return {
          incomplete,
          note: incomplete.length ? `Only part of ${incomplete.join(', ')} was searched (slow drive). Add a file by its path if it is missing.` : undefined,
          files: found.map((f) => ({
            ...f,
            added: have.has(f.path.toLowerCase()),
            suggestion: { id: slug(f.path.replace(/\.zim$/i, '').split(/[\\/]/).pop() ?? 'archive'), name: f.title, path: f.path, enabled: true },
          })),
        } as unknown as Json;
      },
    });

    ctx.action({
      name: 'knowledge.install',
      description: 'Download kiwix-serve (the program that opens Kiwix archives) from download.kiwix.org into AtlasOS\'s own tools folder. Only the owner may do this.',
      audience: 'owner',
      handler: async () => (await install()) as unknown as Json,
    });

    // ── the archives in the owner's browser: read-only, behind the login, nothing rewritten ──

    const FORWARD = ['accept', 'accept-language', 'accept-encoding', 'range', 'if-range', 'if-none-match', 'if-modified-since', 'user-agent'];
    const DROP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'access-control-allow-origin', 'content-security-policy']);

    const proxy = (req: FastifyRequest, reply: FastifyReply) => {
      if (phase !== 'running' || !proc) {
        const why = phase === 'starting' ? 'The archives are still opening; reload in a moment.' : 'The knowledge archives are not running. Check Settings → Knowledge.';
        return reply.code(503).header('retry-after', '10').type('text/plain; charset=utf-8').send(why);
      }
      const headers: Record<string, string> = {};
      for (const h of FORWARD) {
        const v = req.headers[h];
        if (typeof v === 'string') headers[h] = v;
      }
      return new Promise((resolve) => {
        const up = httpRequest({ host: '127.0.0.1', port, path: req.url, method: req.method, headers }, (res) => {
          const out: Record<string, string | string[]> = {};
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined && !DROP.has(k)) out[k] = v;
          // These pages share the origin of AtlasOS, so a script in them could act with the owner's sign-in.
          // kiwix-serve's own reader (a fixed part of the program) may run its scripts; whatever comes out of an
          // archive may not, unless the owner allows it for archives they trust (knowledge.contentScripts).
          const path = (req.url.split('?')[0] ?? '').slice(ROOT_URL.length);
          const reader = path === '/' || path === '/viewer' || path === '/nojs' || path === '/viewer_settings.js' || path.startsWith('/skin/');
          const scripts = reader || ctx.config.value.knowledge.contentScripts === true ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'none'";
          out['content-security-policy'] = `default-src 'self' data: blob:; ${scripts}; object-src 'none'; style-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'self'`;
          out['x-content-type-options'] = 'nosniff';
          resolve(reply.code(res.statusCode ?? 502).headers(out).send(res));
        });
        up.on('error', () => resolve(reply.code(502).type('text/plain; charset=utf-8').send('The knowledge archives did not answer.')));
        req.raw.on('close', () => { if (!reply.raw.writableEnded) up.destroy(); });
        up.end();
      });
    };
    ctx.http.route('GET', ROOT_URL, (req, reply) => reply.redirect(ROOT_URL + '/' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''), 302));
    ctx.http.route('GET', ROOT_URL + '/*', proxy);
  },

  ready() {
    // after every module is set up, so the map has its machine and notices have a home
    begin?.();
  },
});

