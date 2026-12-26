// The symbols of the apps on the launchpad: asked from the app itself while it runs and kept as files, so that a stopped
// app has its symbol too. Only the app's own address is asked, and only what is a picture by its content is kept.
import { mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { join } from 'node:path';

const DAY_MS = 24 * 3600_000;
const TIMEOUT_MS = 4000;
const PAGE_MAX = 512 * 1024;
export const ICON_MAX = 512 * 1024;
const MOVES = 3;
const TYPES = ['png', 'jpg', 'gif', 'webp', 'ico', 'svg'];

/** what the bytes are, whatever the app says they are */
export function pictureType(b: Buffer): string | undefined {
  if (b.length < 8) return undefined;
  if (b.readUInt32BE(0) === 0x89504e47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b.readUInt32BE(0) === 0x00000100) return 'ico';
  if (/^\uFEFF?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(b.toString('utf8', 0, 4096))) return 'svg';
  return undefined;
}

/** The symbols a page names, the best for a large tile first; the usual place last. */
export function iconLinks(html: string, page: string): string[] {
  const found: { href: string; rank: number }[] = [];
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const attr = (name: string) => {
      const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
      return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').replace(/&amp;/g, '&');
    };
    const rel = attr('rel').toLowerCase().split(/\s+/), href = attr('href');
    if (!href) continue;
    const size = Math.max(0, ...[...attr('sizes').matchAll(/(\d+)x\d+/gi)].map((m) => Number(m[1])));
    if (rel.some((r) => r.startsWith('apple-touch-icon'))) found.push({ href, rank: 2000 + size });
    else if (rel.includes('icon')) found.push({ href, rank: /\.svg(\?|$)/i.test(href) || attr('type') === 'image/svg+xml' ? 1500 : Math.min(size, 1000) });
  }
  const origin = new URL(page).origin;
  const list = [...found.sort((a, b) => b.rank - a.rank).map((f) => f.href), '/favicon.ico'].flatMap((href) => {
    try { const u = new URL(href, page); return u.origin === origin ? [u.href] : []; } catch { return []; }
  });
  return [...new Set(list)].slice(0, 5);
}

/** One answer of the app; undefined when it is too large, too slow, somewhere else or not there. */
function get(url: string, max: number, cut = false, moves = MOVES): Promise<{ url: string; body: Buffer } | undefined> {
  return new Promise((resolve) => {
    const u = new URL(url);
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, {
      agent: false, rejectUnauthorized: false, headers: { 'user-agent': 'AtlasOS symbols', accept: '*/*', connection: 'close' },
    }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        done(undefined, false);
        let to: URL | undefined;
        try { to = new URL(res.headers.location, u); } catch { /* no address */ }
        return resolve(to && to.origin === u.origin && moves > 0 ? get(to.href, max, cut, moves - 1) : undefined);
      }
      if (status !== 200) return done(undefined);
      const parts: Buffer[] = [];
      let n = 0;
      res.on('data', (d: Buffer) => {
        parts.push(d);
        n += d.length;
        if (n > max) done(cut ? { url, body: Buffer.concat(parts) } : undefined);
      });
      res.on('end', () => done({ url, body: Buffer.concat(parts) }));
      res.on('error', () => done(undefined));
    });
    const timer = setTimeout(() => done(undefined), TIMEOUT_MS);
    function done(r: { url: string; body: Buffer } | undefined, tell = true) {
      clearTimeout(timer);
      if (tell) resolve(r);
      req.destroy();
    }
    req.on('error', () => done(undefined));
    req.end();
  });
}

export async function fetchIcon(url: string): Promise<{ type: string; body: Buffer } | undefined> {
  const page = await get(url, PAGE_MAX, true);
  if (!page) return undefined;
  for (const link of iconLinks(page.body.toString('utf8'), page.url)) {
    const got = await get(link, ICON_MAX);
    const type = got && pictureType(got.body);
    if (type) return { type, body: got.body };
  }
  return undefined;
}

export class AppIcons {
  private dir: string;
  private files = new Map<string, { file: string; version: string }>();
  private asked = new Map<string, number>();

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir)) {
      const m = /^([\w-]+)\.(\w+)$/.exec(name);
      if (m && TYPES.includes(m[2])) this.note(m[1], name);
    }
  }

  private note(app: string, name: string) {
    const file = join(this.dir, name), at = Math.round(statSync(file).mtimeMs), had = this.files.get(app);
    if (!had || Number(had.version) <= at) this.files.set(app, { file, version: String(at) });
  }

  file(app: string): string | undefined { return this.files.get(app)?.file; }
  /** changes with the picture, so that a browser may keep it */
  version(app: string): string | null { return this.files.get(app)?.version ?? null; }

  /** The app runs: ask it for its symbol, at most once a day. true: there is a new one. */
  async look(app: string, url: string): Promise<boolean> {
    const key = `${app} ${url}`, now = Date.now();
    if (now - (this.asked.get(key) ?? 0) < DAY_MS) return false;
    this.asked.set(key, now);
    const icon = await fetchIcon(url).catch(() => undefined);
    if (!icon) return false;
    this.keep(app, icon);
    return true;
  }

  keep(app: string, icon: { type: string; body: Buffer }) {
    const name = `${app}.${icon.type}`, tmp = join(this.dir, `${name}.tmp`);
    writeFileSync(tmp, icon.body);
    renameSync(tmp, join(this.dir, name));
    this.note(app, name);
  }
}
