// Apps of this machine, reached from other devices through AtlasOS: behind its sign-in and on its own ports, so an app
// needs neither a password nor an open port of its own. They are served as the "other" kind of connection on AtlasOS's
// ports (kernel/bothways.ts), which is another origin than AtlasOS: a page of an app cannot act as the owner here.
// All apps share that origin and expect to live at "/", so a cookie says which one is open: one at a time per browser.
import { request as httpRequest } from 'node:http';
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Duplex } from 'node:stream';
import type { Access, Guests } from '../../kernel/services.ts';

export interface GuestApp { id: string; name: string; url: string; running: boolean }

export interface ThroughOptions {
  access: () => Access | undefined;
  /** the apps that may be opened */
  apps: () => GuestApp[];
  ports: () => { port: number; httpsPort: number | null };
}

export const OPEN = '/__atlas/open/';
const APPS = '/__atlas/';

const HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
/** would act on every port of this host, AtlasOS included */
const HOSTWIDE = ['strict-transport-security', 'clear-site-data', 'alt-svc'];

const isSecure = (req: IncomingMessage) => 'encrypted' in req.socket;
const appCookie = (secure: boolean) => (secure ? 'atlas_app_https' : 'atlas_app');
const originOf = (req: IncomingMessage) => `${isSecure(req) ? 'https' : 'http'}://${req.headers.host}`;
const cookies = (req: IncomingMessage) => (req.headers.cookie ?? '').split(/;\s*/).filter(Boolean);
const ours = (cookie: string) => /^\s*atlas_/i.test(cookie);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** An entity tag that names its app: apps share an origin, so the browser keeps their files in one cache. */
const tagOut = (app: string, tag: string) => tag.replace(/"(.*)"/, (_, t) => `"${app}~${t}"`);
function tagsIn(app: string, tags: string): string | undefined {
  const mine = [...tags.matchAll(/(W\/)?"([^"]*)"/g)].filter((m) => m[2].startsWith(`${app}~`)).map((m) => `${m[1] ?? ''}"${m[2].slice(app.length + 1)}"`);
  return mine.length ? mine.join(', ') : undefined;
}

/** What the app is sent: as if the browser had opened its own address, without AtlasOS's cookies. */
export function headersIn(req: IncomingMessage, app: GuestApp): OutgoingHttpHeaders {
  const own = new URL(app.url);
  const out: OutgoingHttpHeaders = {};
  const drop = new Set([...HOP, ...(one(req.headers.connection) ?? '').toLowerCase().split(/\s*,\s*/)]);
  for (const [k, v] of Object.entries(req.headers)) if (!drop.has(k) && !k.startsWith('x-forwarded-') && k !== 'forwarded') out[k] = v;
  out.host = own.host;
  if (req.headers.origin) out.origin = own.origin;
  const from = originOf(req);
  if (req.headers.referer) out.referer = req.headers.referer.startsWith(`${from}/`) ? own.origin + req.headers.referer.slice(from.length) : `${own.origin}/`;
  const jar = cookies(req).filter((c) => !ours(c));
  if (jar.length) out.cookie = jar.join('; '); else delete out.cookie;
  delete out['if-modified-since'];
  if (req.headers['if-none-match']) {
    const tags = tagsIn(app.id, req.headers['if-none-match']);
    if (tags) out['if-none-match'] = tags; else delete out['if-none-match'];
  }
  // half a file is only continued when it surely is the same file
  if (req.headers['if-range']) {
    const tag = tagsIn(app.id, one(req.headers['if-range'])!);
    if (tag) out['if-range'] = tag; else { delete out['if-range']; delete out.range; }
  }
  return out;
}

/** Who may show a page of an app in a frame: the app itself, and AtlasOS (shell/AppFrame.tsx). Nobody else. */
const framers = (atlas: string) => `frame-ancestors 'self' ${atlas}`;

/** What the browser gets: the app's answer without anything that reaches beyond the app. `atlas` is AtlasOS's own origin. */
export function headersOut(h: IncomingHttpHeaders, app: GuestApp, origin: string, atlas: string): OutgoingHttpHeaders {
  const own = new URL(app.url).origin;
  const out: OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(h)) if (!HOP.includes(k) && !HOSTWIDE.includes(k)) out[k] = v;
  if (h.location) {
    try {
      const to = new URL(h.location, own);
      if (to.origin === own) out.location = origin + to.pathname + to.search + to.hash;
    } catch { /* passed on as it is */ }
  }
  if (h['set-cookie']) {
    const jar = h['set-cookie'].filter((c) => !ours(c)).map((c) => c.replace(/;\s*domain=[^;]*/gi, ''));
    if (jar.length) out['set-cookie'] = jar; else delete out['set-cookie'];
  }
  // what the app says about frames is meant for its own address; its other rules stay
  delete out['x-frame-options'];
  const rules = one(h['content-security-policy'])?.replace(/(^|[;,])\s*frame-ancestors[^;,]*/gi, '$1');
  out['content-security-policy'] = [...(rules?.replace(/[;,\s]/g, '') ? [rules] : []), framers(atlas)].join(', ');
  delete out['last-modified'];
  if (typeof out.etag === 'string') out.etag = tagOut(app.id, out.etag);
  if (!/no-store/i.test(h['cache-control'] ?? '')) out['cache-control'] = 'private, no-cache';
  return out;
}

function page(res: ServerResponse, status: number, title: string, html: string, frames: string) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; " + frames,
  });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>`
    + '<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 20px}a{color:inherit}li{margin:8px 0}</style>'
    + `<h1 style="font-size:22px">${esc(title)}</h1>${html}</html>`);
}

export class Through implements Guests {
  private o: ThroughOptions;
  /** what is open right now (WebSockets, and answers still on their way) by signed-in device */
  private live = new Map<Duplex | ServerResponse, string>();
  constructor(o: ThroughOptions) { this.o = o; }

  /** AtlasOS's own address (an origin), seen from the browser that asks */
  private atlas(req: IncomingMessage): string {
    const { port, httpsPort } = this.o.ports();
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    // the other kind on the same port; without https there is only the http port
    return isSecure(req) ? (httpsPort ? `https://${host}:${httpsPort}` : `http://${host}:${port}`) : `http://${host}:${port}`;
  }

  /** The way back to AtlasOS on a page of our own */
  private back(req: IncomingMessage, text: string): string {
    return `<a href="${esc(this.atlas(req))}/">${esc(text)}</a>`;
  }

  private page(req: IncomingMessage, res: ServerResponse, status: number, title: string, html: string) {
    page(res, status, title, html, framers(this.atlas(req)));
  }

  private chosen(req: IncomingMessage): GuestApp | undefined {
    const name = `${appCookie(isSecure(req))}=`;
    const id = cookies(req).find((c) => c.startsWith(name))?.slice(name.length);
    return id ? this.o.apps().find((a) => a.id === id) : undefined;
  }

  request(req: IncomingMessage, res: ServerResponse) {
    const access = this.o.access();
    const who = access?.visitor?.(req) ?? { status: 503, message: 'Access control did not start, so AtlasOS answers nothing.' };
    if (!('device' in who)) {
      req.resume();
      return this.page(req, res, who.status, who.status === 401 ? 'Sign in to Atlas first' : 'Not available',
        who.status === 401 ? `<p>Apps open only for signed-in devices. ${this.back(req, 'Go to Atlas')}, sign in, and open the app from there.</p>` : `<p>${esc(who.message)}</p>`);
    }
    const path = (req.url ?? '/').split('?')[0];
    if (path.startsWith(OPEN)) {
      const app = this.o.apps().find((a) => a.id === path.slice(OPEN.length));
      if (app) {
        const secure = isSecure(req);
        const at = new URL(app.url);
        res.writeHead(302, {
          location: at.pathname + at.search, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
          'set-cookie': `${appCookie(secure)}=${app.id}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`,
        });
        return void res.end();
      }
    }
    const app = path.startsWith(APPS) ? undefined : this.chosen(req);
    if (!app) {
      req.resume();
      const list = this.o.apps().map((a) => `<li><a href="${OPEN}${esc(a.id)}">${esc(a.name)}</a>${a.running ? '' : ' (not running)'}</li>`).join('');
      return this.page(req, res, path === '/' || path.startsWith(APPS) ? 200 : 404, 'Apps', `${list ? `<ul>${list}</ul>` : '<p>No app with an address on this machine is set up. Add one in Atlas under Settings, Apps.</p>'}<p>${this.back(req, 'Back to Atlas')}</p>`);
    }
    // a service worker would stay and answer for every app opened here later
    if (req.headers['service-worker']) { req.resume(); res.writeHead(403); return void res.end(); }

    const up = this.ask(req, app, headersIn(req, app));
    up.on('response', (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.statusMessage, headersOut(answer.headers, app, originOf(req), this.atlas(req)));
      answer.pipe(res);
      answer.on('error', () => res.destroy());
    });
    up.on('error', () => {
      if (res.headersSent) return void res.destroy();
      this.page(req, res, 502, `${app.name} does not answer`, `<p>It is probably not running. Start it in ${this.back(req, 'Atlas')}, then load this page again.</p>`);
    });
    this.live.set(res, who.device);
    res.on('close', () => { this.live.delete(res); up.destroy(); });
    req.pipe(up);
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on('error', () => socket.destroy());
    const refuse = (status: string) => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    const who = this.o.access()?.visitor?.(req);
    if (!who || !('device' in who)) return refuse(who?.status === 401 ? '401 Unauthorized' : '403 Forbidden');
    const app = this.chosen(req);
    if (!app) return refuse('404 Not Found');
    const up = this.ask(req, app, { ...headersIn(req, app), connection: 'Upgrade', upgrade: req.headers.upgrade });
    socket.on('close', () => up.destroy());
    up.on('error', () => refuse('502 Bad Gateway'));
    up.on('response', (answer) => { answer.resume(); refuse(`${answer.statusCode ?? 502} ${answer.statusMessage ?? ''}`); });
    up.on('upgrade', (answer, far, first) => {
      const lines = Object.entries({ ...headersOut(answer.headers, app, originOf(req), this.atlas(req)), connection: 'Upgrade', upgrade: answer.headers.upgrade })
        .flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).filter((x) => x !== undefined).map((x) => `${k}: ${x}`));
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (first.length) socket.write(first);
      if (head.length) far.write(head);
      this.live.set(socket, who.device);
      const end = () => { this.live.delete(socket); socket.destroy(); far.destroy(); };
      for (const s of [socket, far]) { s.on('close', end); s.on('error', end); }
      far.pipe(socket);
      socket.pipe(far);
    });
    up.end();
  }

  disconnect(device: string) {
    for (const [open, d] of this.live) if (d === device) open.destroy();
  }

  private ask(req: IncomingMessage, app: GuestApp, headers: OutgoingHttpHeaders): ClientRequest {
    const to = new URL(app.url);
    // host and port come from the settings, only the path from the browser
    const path = req.url?.startsWith('/') ? req.url : '/';
    const opts = { host: to.hostname.replace(/^\[|\]$/g, ''), port: to.port || undefined, method: req.method, path, headers, agent: false as const };
    return to.protocol === 'https:' ? httpsRequest({ ...opts, rejectUnauthorized: false }) : httpRequest(opts);
  }
}
