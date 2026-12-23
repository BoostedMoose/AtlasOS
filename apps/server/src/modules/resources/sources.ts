// Where models and archives come from: Hugging Face for models (.gguf), the Kiwix library for archives (.zim).
// Everything here only looks things up; each file comes with its size and its published SHA-256.
import { decodeEntities } from '../knowledge/clean.ts';

/** One file of a download, under the name it gets on the disk. */
export interface Part { name: string; url: string; size: number; sha256: string }
export interface Variant { id: string; bytes: number; vision: boolean; parts: Part[] }
export interface ModelRepo { repo: string; downloads: number }
export interface Archive { file: string; title: string; summary: string; language: string; flavour: string; date: string; articles: number; bytes: number }

const HF = 'https://huggingface.co';
const KIWIX = 'https://download.kiwix.org/zim/';
const LIBRARY = 'https://library.kiwix.org/catalog/v2/entries';
const LOOKUP_MS = 30_000;

export const REPO = /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/;
const ZIM = /^[a-z0-9][\w-]*\/[A-Za-z0-9][\w.()-]*\.zim$/;
/** a name from outside becomes a file name here: no folders, no hidden files */
const SAFE = /^[A-Za-z0-9][\w.+()-]*$/;
const SHA = /^[0-9a-f]{64}$/;

/** The model a new installation is offered. Pinned to one version with its checksums, like every program AtlasOS fetches. */
export const STANDARD = {
  repo: 'Qwara/Qwen4-35B-A3B-Unsloth-abliterated-GGUF',
  variant: 'Qwen4-35B-A3B-UD-Q4_K_M-abliterated',
  title: 'Qwen4 35B A3B',
  about: 'The model AtlasOS is made and tested with. Sees pictures, uses tools, and is a version without built-in refusals. Graphics and main memory together have to be larger than the download.',
  parts: ([
    ['mmproj-F16.gguf', 899283200, '3805de49141d2695d7d399ec67766b9f9d9b5f7b00050c1f3e78b3793be77ac6'],
    ['Qwen4-35B-A3B-UD-Q4_K_M-abliterated-00001-of-00002.gguf', 23664328800, '5df262e43d7f198698bad5e84b41959eaa2b5f0a2328f5b9692455a32f2e0b88'],
    ['Qwen4-35B-A3B-UD-Q4_K_M-abliterated-00002-of-00002.gguf', 11520258240, '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4'],
  ] as const).map(([name, size, sha256]): Part => ({
    name, size, sha256, url: `${HF}/Qwara/Qwen4-35B-A3B-Unsloth-abliterated-GGUF/resolve/987ba302abee8db97868336d394f06eb517776a1/${name}`,
  })),
};

async function ask(url: string, where: string): Promise<Response> {
  let res: Response;
  try { res = await fetch(url, { signal: AbortSignal.timeout(LOOKUP_MS) }); } catch (e) {
    throw new Error(`${where} cannot be reached (${(e as Error).message}). Check the internet connection.`);
  }
  if (res.status === 401 || res.status === 403 || res.status === 404) throw new Error(`${where} has nothing public under this name.`);
  if (!res.ok) throw new Error(`${where} answered ${res.status}. Try again later.`);
  return res;
}

// ── models ──

interface HfFile { rfilename: string; size?: number; lfs?: { sha256?: string; size?: number } }

/** The models of a repository, one per size: the parts of a split model belong together, and its eyes (mmproj) go along. */
export function variantsOf(repo: string, revision: string, files: HfFile[]): Variant[] {
  const all = files.flatMap((f) => {
    const name = f.rfilename.split('/').pop()!;
    const size = f.lfs?.size ?? f.size;
    if (!/\.gguf$/i.test(name) || !SAFE.test(name) || !size || !SHA.test(f.lfs?.sha256 ?? '')) return [];
    return [{ path: f.rfilename, part: { name, size, sha256: f.lfs!.sha256!, url: `${HF}/${repo}/resolve/${revision}/${f.rfilename.split('/').map(encodeURIComponent).join('/')}` } }];
  });
  const eyes = all.filter((f) => /^mmproj/i.test(f.part.name));
  const eye = eyes.find((f) => /f16/i.test(f.part.name) && !/bf16/i.test(f.part.name)) ?? eyes[0];
  const groups = new Map<string, { of: number; parts: Part[] }>();
  for (const { path, part } of all) {
    // helpers for speculative decoding and quantisation are no models of their own
    if (/^(mmproj|mtp|dflash|draft|imatrix)/i.test(part.name)) continue;
    const split = /-(\d{5})-of-(\d{5})\.gguf$/i.exec(path);
    const stem = split ? path.slice(0, split.index) : path.replace(/\.gguf$/i, '');
    const g = groups.get(stem) ?? { of: split ? Number(split[2]) : 1, parts: [] };
    g.parts.push(part);
    groups.set(stem, g);
  }
  return [...groups].filter(([, g]) => g.parts.length === g.of).map(([stem, g]) => {
    // the eyes first: once the model itself is there, it is complete
    const parts = [...(eye ? [eye.part] : []), ...g.parts.sort((a, b) => a.name.localeCompare(b.name))];
    return { id: stem.split('/').pop()!, bytes: parts.reduce((n, p) => n + p.size, 0), vision: !!eye, parts };
  }).sort((a, b) => a.bytes - b.bytes);
}

export async function modelVariants(repo: string): Promise<Variant[]> {
  if (!REPO.test(repo)) throw new Error('Name the model as Hugging Face does: maker/model.');
  const j = await (await ask(`${HF}/api/models/${repo}?blobs=true`, 'Hugging Face')).json() as { sha?: string; gated?: unknown; siblings?: HfFile[] };
  if (j.gated) throw new Error('This model needs a sign-in at Hugging Face, which AtlasOS does not do. Choose another copy of it.');
  if (!/^[0-9a-f]{40}$/.test(j.sha ?? '')) throw new Error('Hugging Face did not say which version this is.');
  const list = variantsOf(repo, j.sha!, j.siblings ?? []);
  if (!list.length) throw new Error(`${repo} has no .gguf files. Look for a repository whose name ends in GGUF.`);
  return list;
}

export async function searchModels(query: string): Promise<ModelRepo[]> {
  const j = await (await ask(`${HF}/api/models?filter=gguf&sort=downloads&limit=20&search=${encodeURIComponent(query)}`, 'Hugging Face')).json() as { id?: string; downloads?: number; gated?: unknown }[];
  return (Array.isArray(j) ? j : []).filter((m) => REPO.test(m.id ?? '') && !m.gated).map((m) => ({ repo: m.id!, downloads: Number(m.downloads) || 0 }));
}

// ── archives ──

export function parseLibraryFeed(xml: string): Archive[] {
  const text = (s = '') => decodeEntities(s).replace(/\s+/g, ' ').trim();
  const out: Archive[] = [];
  for (const [, e] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    // the author has a <name> of its own further down; the first one is the archive's
    const tag = (n: string) => text(new RegExp(`<${n}>([\\s\\S]*?)</${n}>`).exec(e)?.[1]);
    const link = (e.match(/<link\b[^>]*>/g) ?? []).find((l) => l.includes('opds-spec.org/acquisition'));
    const file = /href="[^"]*\/zim\/([^"]+?\.zim)(?:\.meta4)?"/.exec(link ?? '')?.[1];
    const bytes = Number(/length="(\d+)"/.exec(link ?? '')?.[1]);
    if (!file || !ZIM.test(file) || !bytes) continue;
    out.push({ file, bytes, title: tag('title'), summary: tag('summary'), language: tag('language'), flavour: tag('flavour'), date: /_(\d{4}-\d{2})\.zim$/.exec(file)?.[1] ?? '', articles: Number(tag('articleCount')) || 0 });
  }
  return out;
}

/** Without a word to look for: the Wikipedias of the language, whole ones first. */
export async function searchArchives(query: string, language: string): Promise<Archive[]> {
  const p = new URLSearchParams({ count: '60', ...(/^[a-z]{3}$/.test(language) ? { lang: language } : {}), ...(query ? { q: query } : { category: 'wikipedia' }) });
  const list = parseLibraryFeed(await (await ask(`${LIBRARY}?${p}`, 'The Kiwix library')).text());
  return list.sort((a, b) => b.articles - a.articles || b.bytes - a.bytes);
}

export async function archivePart(file: string): Promise<Part> {
  if (!ZIM.test(file) || file.includes('..')) throw new Error('Name the archive as the Kiwix library does: category/name.zim.');
  const url = KIWIX + file;
  const sha256 = (await (await ask(`${url}.sha256`, 'Kiwix')).text()).trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!SHA.test(sha256)) throw new Error(`Kiwix publishes no checksum for ${file}; it was not downloaded.`);
  let size = 0;
  try { size = Number((await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(LOOKUP_MS) })).headers.get('content-length')); } catch { /* said below */ }
  if (!size) throw new Error(`Kiwix does not say how large ${file} is. Try again later.`);
  return { name: file.split('/')[1], url, size, sha256 };
}

/** "wikipedia_en_all_maxi" for every edition of the same archive */
export const familyOf = (path: string) => (path.split(/[\\/]/).pop() ?? '').replace(/\.zim$/i, '').replace(/_\d{4}-\d{2}$/, '').toLowerCase();
