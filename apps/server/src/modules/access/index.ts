// Access: sign-in with one password, signed-in devices, and the checks that keep foreign pages out
// (host allow-list, same-origin check, security headers). Modelled on ComfyOS.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { hostname } from 'node:os';
import type { Json } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import type { Access } from '../../kernel/services.ts';
import { cookieValue, guestTokens, sessionTokens } from './cookie.ts';
import { HostList, guestOrigin, guestProblem, hostRefusal, originProblem, parseHost, securityHeaders } from './guard.ts';
import type { HostPart } from './guard.ts';
import { Lockout, lockoutKey, waitText } from './lockout.ts';
import { hashPassword, passwordProblem, verifyPassword } from './password.ts';
import { AccessStore } from './sessions.ts';

const WRITING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface Seen {
  host: HostPart | null;
  hostOk: boolean;
  token?: string;
  session: { hash: string; id: string } | null;
}

const header = (req: FastifyRequest, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/** "::ffff:192.168.1.5" → "192.168.1.5" */
const clientIp = (req: FastifyRequest) => (req.ip ?? '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');

const bodyOf = (req: FastifyRequest): Record<string, unknown> =>
  (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function create(ctx: ModuleContext) {
  const { log } = ctx;
  const store = new AccessStore(ctx.dataDir());
  const lockout = new Lockout();
  const hosts = new HostList();
  const seen = new WeakMap<FastifyRequest, Seen>();

  const configureHosts = () => {
    const c = ctx.config.value;
    hosts.configure(c.server.allowedHosts, [hostname(), c.machine.name]);
  };
  configureHosts();
  ctx.config.onChange((_c, changed) => {
    if (changed.includes('server') || changed.includes('machine')) configureHosts();
  });

  if (store.problem) {
    log.warn(store.problem);
    ctx.store.notice('Sign-in data was reset', store.problem, undefined, { level: 1, key: 'access:reset' });
  }

  /** what we know about a request, worked out once */
  function inspect(req: FastifyRequest): Seen {
    let s = seen.get(req);
    if (s) return s;
    const host = parseHost(header(req, 'host'));
    s = { host, hostOk: hosts.allows(host), session: null };
    for (const token of sessionTokens(req)) {
      const session = store.find(token);
      if (!session) continue;
      s.token = token;
      s.session = session;
      break;
    }
    seen.set(req, s);
    return s;
  }

  function signIn(req: FastifyRequest, reply: FastifyReply) {
    const { token, id } = store.createSession(header(req, 'user-agent') ?? '', clientIp(req));
    reply.header('Set-Cookie', cookieValue(token, req));
    return id;
  }

  /** Refuse while locked; otherwise count the attempt now (before the slow hash) so parallel guesses cannot slip past the limit. */
  function attempt(key: string): string | null {
    const wait = lockout.lockedFor(key);
    if (wait) return `Too many wrong attempts from this address. Try again in ${waitText(wait)}.`;
    lockout.fail(key);
    return null;
  }

  const BUSY = 'Too many sign-in attempts at once. Try again in a moment.';

  /** While under attack, attempts go through one at a time, each after a pause. Returns a release function (null when not under attack) or 'full'. */
  async function slowDown(): Promise<(() => void) | null | 'full'> {
    if (!lockout.underAttack()) return null;
    const release = await lockout.enter();
    if (!release) return 'full';
    await sleep(2000);
    return release;
  }

  function wrong(key: string, what: string): string {
    const wait = lockout.lockedFor(key);
    if (wait) {
      ctx.store.notice('Too many wrong sign-in attempts', `${key.startsWith('change:') ? 'Changing the password' : `The address ${key}`} is locked for ${waitText(wait)} (since ${new Date().toLocaleString('en-GB')}). If that was not you, someone is guessing the password; Settings → Access shows the signed-in devices.`, undefined, { level: 2, key: 'access:lockout' });
    }
    return wait ? `${what} Too many wrong attempts: this address is locked for ${waitText(wait)}.` : what;
  }

  /** Tell the other modules that devices are signed out (push notifications stop going to them, for one). */
  function ended(ids: string[], why: string) {
    for (const id of ids) ctx.store.emit('access.device.revoked', { text: why, data: { device: id } });
  }

  const access: Access = {
    check(req, opts) {
      const s = inspect(req);
      if (!s.hostOk) return { status: 403, message: hostRefusal(header(req, 'host')) };
      const upgrade = (header(req, 'upgrade') ?? '').toLowerCase() === 'websocket';
      const origin = header(req, 'origin');
      if (WRITING.has(req.method) || upgrade || origin !== undefined) {
        const problem = originProblem({
          origin,
          referer: header(req, 'referer'),
          secFetchSite: header(req, 'sec-fetch-site'),
          host: header(req, 'host'),
          secure: req.protocol === 'https',
          port: req.socket.localPort,
        });
        if (problem) return { status: 403, message: problem };
      }
      if (s.session) {
        store.touch(s.session.hash, clientIp(req));
        return null;
      }
      if (!opts.needsLogin) return null;
      return {
        status: 401,
        message: store.configured()
          ? 'Please sign in.'
          : 'AtlasOS is not set up yet. Open it in the browser and enter the setup code shown on the server console.',
      };
    },

    headers(req) {
      const s = inspect(req);
      const out = securityHeaders(s.hostOk ? s.host : null, s.hostOk ? guestOrigin(s.host, req.protocol === 'https', ctx.http.ports()) : undefined);
      const path = req.url.split('?')[0];
      if (path.startsWith('/api/')) out['Cache-Control'] = 'no-store';
      if (s.hostOk && s.session && s.token && !path.startsWith('/api/access/') && store.cookieDue(s.session.hash)) {
        out['Set-Cookie'] = cookieValue(s.token, req);
      }
      return out;
    },

    device(req) {
      return inspect(req).session?.id;
    },

    visitor(req) {
      const h = req.headers;
      if (!hosts.allows(parseHost(h.host))) return { status: 403, message: hostRefusal(h.host) };
      const problem = guestProblem({
        origin: h.origin, secFetchSite: h['sec-fetch-site'] as string | undefined, secFetchMode: h['sec-fetch-mode'] as string | undefined,
        host: h.host, secure: 'encrypted' in req.socket,
      });
      if (problem) return { status: 403, message: problem };
      for (const token of guestTokens(h.cookie)) {
        const session = store.find(token);
        if (!session) continue;
        store.touch(session.hash, (req.socket.remoteAddress ?? '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, ''));
        return { device: session.id };
      }
      return { status: 401, message: 'Please sign in.' };
    },
  };

  // ── routes (public: they are how one signs in) ──

  ctx.http.route('GET', '/api/access/status', async (req) => ({
    configured: store.configured(),
    signedIn: !!inspect(req).session,
  }), { public: true });

  ctx.http.route('POST', '/api/access/setup', async (req, reply) => {
    if (store.configured()) return reply.code(409).send({ error: 'AtlasOS is already set up. Sign in with the password.' });
    const ip = clientIp(req);
    const { code, password } = bodyOf(req);
    const key = lockoutKey(ip);
    const locked = attempt(key);
    if (locked) return reply.code(429).send({ error: locked });
    const turn = await slowDown();
    if (turn === 'full') return reply.code(429).send({ error: BUSY });
    try {
    if (!store.checkSetupCode(code)) {
      log.warn(`wrong setup code from ${ip}`);
      return reply.code(401).send({ error: wrong(key, 'The setup code is wrong. It is shown on the server console and stored in setup-code.txt in the data folder.') });
    }
    } finally { turn?.(); }
    lockout.clear(key);
    const problem = passwordProblem(password);
    if (problem) return reply.code(400).send({ error: problem });
    const hash = await hashPassword(password as string);
    if (store.configured()) return reply.code(409).send({ error: 'AtlasOS was set up in the meantime. Sign in with the password.' });
    store.setPassword(hash);
    const id = signIn(req, reply);
    log.info(`password set; device ${id} signed in from ${ip}`);
    return { ok: true };
  }, { public: true });

  ctx.http.route('POST', '/api/access/login', async (req, reply) => {
    if (!store.configured()) return reply.code(409).send({ error: 'No password is set yet. Enter the setup code from the server console first.' });
    const ip = clientIp(req);
    const key = lockoutKey(ip);
    const locked = attempt(key);
    if (locked) return reply.code(429).send({ error: locked });
    const turn = await slowDown();
    if (turn === 'full') return reply.code(429).send({ error: BUSY });
    let ok = false;
    try { ok = await verifyPassword(bodyOf(req).password, store.password()); } finally { turn?.(); }
    if (!ok) {
      log.warn(`wrong password from ${ip}`);
      return reply.code(401).send({ error: wrong(key, 'Wrong password.') });
    }
    lockout.clear(key);
    const id = signIn(req, reply);
    log.info(`device ${id} signed in from ${ip}`);
    return { ok: true };
  }, { public: true });

  ctx.http.route('POST', '/api/access/logout', async (req, reply) => {
    const s = inspect(req);
    if (s.session) {
      if (store.revoke(s.session.id)) ended([s.session.id], 'signed out');
      ctx.http.disconnect(s.session.id);
    }
    reply.header('Set-Cookie', cookieValue('', req, 0));
    return { ok: true };
  }, { public: true });

  // ── actions ──

  ctx.action({
    name: 'access.devices',
    description: 'List the signed-in devices (browser and system, address, last use); the device asking is marked current.',
    audience: 'owner',
    handler: (_p, caller) => store.devices(caller.device) as unknown as Json,
  });

  ctx.action({
    name: 'access.revoke',
    description: 'Sign out one device by its id from access.devices.',
    audience: 'owner',
    params: { type: 'object', properties: { id: { type: 'string', description: 'device id' } }, required: ['id'] },
    handler: ({ id }) => {
      const key = String(id);
      if (!store.revoke(key)) throw new ActionError('This device is not signed in (any more).');
      ctx.http.disconnect(key);
      ended([key], 'signed out by the owner');
      log.info(`device ${key} signed out by the owner`);
      return { ok: true };
    },
  });

  ctx.action({
    name: 'access.changePassword',
    description: 'Change the password. Every other device is signed out; this one stays signed in.',
    audience: 'owner',
    params: {
      type: 'object',
      properties: { old: { type: 'string', description: 'current password' }, new: { type: 'string', description: 'new password' } },
      required: ['old', 'new'],
    },
    handler: async (params, caller) => {
      const key = `change:${caller.device ?? caller.kind}`;
      const locked = attempt(key);
      if (locked) throw new ActionError(locked);
      if (!(await verifyPassword(params.old, store.password()))) throw new ActionError(wrong(key, 'The current password is wrong.'));
      lockout.clear(key);
      const problem = passwordProblem(params.new);
      if (problem) throw new ActionError(problem);
      store.setPassword(await hashPassword(params.new as string));
      const gone = store.revokeAllExcept(caller.device);
      for (const id of gone) ctx.http.disconnect(id);
      ended(gone, 'signed out by a password change');
      log.info(`password changed; ${gone.length} other device(s) signed out`);
      return { ok: true, signedOut: gone.length };
    },
  });

  return { access, store };
}

export default defineModule({
  id: 'access',
  name: 'Access',
  description: 'Sign-in with one password, signed-in devices, and protection against foreign pages and host names.',
  order: 10,
  setup(ctx) {
    const { access, store } = create(ctx);
    ctx.provide('access', access);
    ctx.onStop(() => store.flush());
    const code = store.setupCode();
    if (code) {
      ctx.log.info([
        '',
        '  ┌──────────────────────────────────────────────┐',
        `  │  AtlasOS setup code:  ${code}              │`,
        '  │  Open AtlasOS in the browser and enter it    │',
        '  │  together with the password you want.        │',
        '  └──────────────────────────────────────────────┘',
        `  (also stored in ${store.codeFile})`,
        '',
      ].join('\n'));
    } else {
      ctx.log.info(`sign-in required; forgotten password: stop AtlasOS and delete ${store.file}`);
    }
  },
});
