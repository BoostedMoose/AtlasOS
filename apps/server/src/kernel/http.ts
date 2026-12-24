// HTTP and WebSocket. Modules add routes with http.route(); every route under /api needs a signed-in owner
// unless it is marked public (login) or localOnly (hook endpoints that only this machine may call).
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import type { Server, Socket } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { WebSocket } from 'ws';
import type { ClientMessage, Json, ServerMessage } from '@atlas/protocol';
import { DATA_DIR, ROOT } from './config.ts';
import type { ConfigStore } from './config.ts';
import type { Store } from './store.ts';
import { ActionError } from './actions.ts';
import type { Actions } from './actions.ts';
import type { Access, Guests } from './services.ts';
import { split } from './bothways.ts';

export interface RouteOptions {
  /** reachable without login (login and setup routes) */
  public?: boolean;
  /** only from this machine (loopback), no login: for hooks of local tools */
  localOnly?: boolean;
  /** the body is handed over as a stream, whatever its type; the handler limits its size */
  raw?: boolean;
}

type RouteHandler = (req: FastifyRequest, reply: FastifyReply) => unknown;
interface Route { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; handler: RouteHandler; opts: RouteOptions }

const decodeLoose = (url: string) => { try { return decodeURIComponent(url.split('?')[0]); } catch { return url; } };

/**
 * Does a request need a signed-in owner? Decided by the route the router found, never by the address as it was sent:
 * the router decodes an address (/%61pi/state is /api/state), so a look at the raw text can be led past the sign-in.
 * Without a route (the web app's own paths, a 404) nothing of AtlasOS is answered but the page that asks for the sign-in.
 */
export function loginNeeded(route: string | undefined, cfg: RouteOptions): boolean {
  if (cfg.public || cfg.localOnly) return false;
  return route !== undefined && (route === '/ws' || route.startsWith('/api/'));
}

const isLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export class Http {
  private routes: Route[] = [];
  private sockets = new Map<WebSocket, { watch: string | null; device?: string }>();
  private apps: FastifyInstance[] = [];
  private guestSockets = new Set<Socket>();
  private secureUp = false;
  /** set by the apps module during setup; without it connections of the other kind are not answered */
  guests: Guests | undefined;
  private config: ConfigStore;
  private store: Store;
  private actions: Actions;
  /** set by the access module; until then only loopback is answered */
  access: () => Access | undefined = () => undefined;
  version = '0.1.0';

  constructor(config: ConfigStore, store: Store, actions: Actions) {
    this.config = config;
    this.store = store;
    this.actions = actions;
    store.setBroadcast((msg) => this.broadcast(msg));
  }

  /** Add a route. Paths should start with /api/<module>/. Must be called during module setup. */
  route(method: Route['method'], path: string, handler: RouteHandler, opts: RouteOptions = {}) {
    // a route outside /api would be answered without a sign-in: that has to be said, not happen by a slip
    if (!path.startsWith('/api/') && !opts.public && !opts.localOnly) throw new Error(`The route ${path} lies outside /api and is not marked public: it would be open to everyone.`);
    this.routes.push({ method, path, handler, opts });
  }

  broadcast(msg: ServerMessage) {
    let text: string | undefined;
    for (const [socket, state] of this.sockets) {
      if (msg.t === 'item' && state.watch !== msg.item.session) continue;
      if (socket.readyState !== 1) continue;
      socket.send((text ??= JSON.stringify(msg)));
    }
  }

  private async build(https?: { key: string; cert: string }): Promise<FastifyInstance> {
    const app = Fastify({ ...(https ? { https } : {}), bodyLimit: 8 * 1024 * 1024, trustProxy: false }) as unknown as FastifyInstance;
    await app.register(cookie);
    await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

    app.addHook('onRequest', async (req, reply) => {
      const cfg = (req.routeOptions.config ?? {}) as RouteOptions;
      const needsLogin = loginNeeded(req.routeOptions.url, cfg);
      if (cfg.localOnly && !isLoopback(req.ip)) return reply.code(403).send({ error: 'Only reachable from this machine.' });
      const access = this.access();
      // without the access module nothing checks sign-in, host or origin: answer nobody, not even this machine
      // (a web page open on this machine could otherwise reach the server through a rebound host name)
      if (!access) return reply.code(503).send({ error: 'Access control did not start, so AtlasOS answers nothing. Look at the server console for the reason.' });
      const headers = access.headers?.(req);
      if (headers) reply.headers(headers);
      const refusal = access.check(req, { needsLogin, localOnly: !!cfg.localOnly });
      if (refusal) return reply.code(refusal.status).send({ error: refusal.message });
    });

    app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
      if (err instanceof ActionError) return reply.code(400).send({ ok: false, error: err.message });
      const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
      if (status >= 500) console.error('[http]', err);
      reply.code(status).send({ ok: false, error: err.message });
    });

    for (const r of this.routes) if (!r.opts.raw) app.route({ method: r.method, url: r.path, handler: r.handler, config: r.opts });
    await app.register(async (scope) => {
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser('*', (_req, payload, done) => done(null, payload));
      for (const r of this.routes) if (r.opts.raw) scope.route({ method: r.method, url: r.path, handler: r.handler, config: r.opts });
    });

    app.post('/api/actions/:name', async (req) => {
      const { name } = req.params as { name: string };
      const result = await this.actions.call(name, (req.body ?? {}) as Record<string, Json>, { kind: 'owner', device: this.access()?.device?.(req) });
      return { ok: true, result };
    });
    app.get('/api/actions', async () => this.actions.list());
    app.get('/api/state', async () => this.store.snapshot());
    app.get('/api/events', async (req) => {
      const q = req.query as { thing?: string; limit?: string; all?: string };
      return this.store.recentEvents(Math.min(Number(q.limit) || 200, 1000), q.thing, q.all !== '1');
    });
    // ?type=user: only what the agent was told, without the steps, which can be megabytes
    app.get('/api/sessions/:id/items', async (req) => {
      const items = this.store.items((req.params as { id: string }).id), { type } = req.query as { type?: string };
      return type ? items.filter((i) => i.type === type) : items;
    });

    app.get('/ws', { websocket: true }, (socket: WebSocket, req: FastifyRequest) => {
      const device = this.access()?.device?.(req);
      this.sockets.set(socket, { watch: null, device });
      const send = (msg: ServerMessage) => socket.readyState === 1 && socket.send(JSON.stringify(msg));
      send({ t: 'hello', version: this.version, started: Math.round(performance.timeOrigin), actions: this.actions.list(), user: { signedIn: true } });
      send(this.store.snapshot());
      socket.on('message', async (raw) => {
        let msg: ClientMessage;
        try { msg = JSON.parse(String(raw)); } catch { return; }
        if (msg.t === 'watch') {
          this.sockets.get(socket)!.watch = msg.session;
          if (msg.session) this.store.watched(msg.session);
        } else if (msg.t === 'action') {
          try {
            const result = await this.actions.call(msg.name, msg.params ?? {}, { kind: 'owner', device });
            send({ t: 'result', id: msg.id, ok: true, result });
          } catch (e) {
            if (!(e instanceof ActionError)) console.error(`[action ${msg.name}]`, e);
            send({ t: 'result', id: msg.id, ok: false, error: (e as Error).message });
          }
        }
      });
      socket.on('close', () => this.sockets.delete(socket));
      socket.on('error', () => this.sockets.delete(socket));
    });

    const dist = join(ROOT, 'apps', 'web', 'dist');
    if (existsSync(dist)) {
      // files are looked up per request, so a rebuilt web app is served without a server restart
      await app.register(fastifyStatic, { root: dist });
      app.setNotFoundHandler((req, reply) => {
        if (req.method === 'GET' && !/^\/api\//i.test(decodeLoose(req.url))) return reply.sendFile('index.html');
        reply.code(404).send({ error: 'Not found' });
      });
    } else {
      app.get('/', async () => 'AtlasOS server is running. The web app has not been built yet: run "npm run build".');
    }
    return app;
  }

  private async certificate(): Promise<{ key: string; cert: string }> {
    const dir = join(DATA_DIR, 'cert');
    const keyFile = join(dir, 'key.pem');
    const certFile = join(dir, 'cert.pem');
    if (!existsSync(keyFile) || !existsSync(certFile)) {
      mkdirSync(dir, { recursive: true });
      const selfsigned = await import('selfsigned');
      const names = ['localhost', this.config.value.machine.name, ...this.config.value.server.allowedHosts];
      const pems = await selfsigned.generate([{ name: 'commonName', value: 'AtlasOS' }], {
        keySize: 2048, algorithm: 'sha256',
        extensions: [{ name: 'subjectAltName', altNames: [...names.map((value) => ({ type: 2 as const, value })), { type: 7 as const, ip: '127.0.0.1' }] }],
      } as never);
      writeFileSync(keyFile, pems.private, { mode: 0o600 });
      writeFileSync(certFile, pems.cert);
    }
    return { key: readFileSync(keyFile, 'utf8'), cert: readFileSync(certFile, 'utf8') };
  }

  /** The ports AtlasOS answers on. */
  ports(): { port: number; httpsPort: number | null } {
    const { port, httpsPort } = this.config.value.server;
    return { port, httpsPort: this.secureUp ? httpsPort : null };
  }

  private guestServer(tls?: { key: string; cert: string }): Server {
    const answer = (req: IncomingMessage, res: ServerResponse) => this.guests!.request(req, res);
    const server = tls ? createSecureServer(tls, answer) : createServer(answer);
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => this.guests!.upgrade(req, socket, head));
    server.on('tlsClientError', (_e: Error, socket: Socket) => socket.destroy());
    return server;
  }

  async listen() {
    const { port, host, https, httpsPort } = this.config.value.server;
    const plain = await this.build();
    await plain.listen({ port, host });
    this.apps.push(plain);
    console.log(`[http] AtlasOS on http://localhost:${port}`);
    if (this.guests) {
      try {
        split(plain.server, 'http', this.guestServer(await this.certificate()), this.guestSockets);
      } catch (e) {
        console.error('[http] apps cannot be reached over https:', e);
      }
    }
    if (https) {
      try {
        const secure = await this.build(await this.certificate());
        await secure.listen({ port: httpsPort, host });
        this.apps.push(secure);
        this.secureUp = true;
        if (this.guests) split(secure.server, 'https', this.guestServer(), this.guestSockets);
        this.store.clear('https');
        console.log(`[http] and on https://localhost:${httpsPort}`);
      } catch (e) {
        console.error('[http] HTTPS could not start:', e);
        this.store.notice('HTTPS could not start', (e as Error).message, undefined, { level: 2, key: 'https' });
      }
    }
  }

  /** Close the live connections of a device that was signed out or revoked. */
  disconnect(device: string) {
    for (const [s, state] of this.sockets) if (state.device === device) s.close(4401, 'Signed out');
    this.guests?.disconnect(device);
  }

  async close() {
    for (const s of this.sockets.keys()) s.close();
    for (const s of this.guestSockets) s.destroy();
    await Promise.all(this.apps.map((a) => a.close()));
  }
}
