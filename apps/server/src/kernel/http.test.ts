import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { Http, loginNeeded } from './http.ts';
import type { Access } from './services.ts';
import type { ConfigStore } from './config.ts';
import type { Store } from './store.ts';
import type { Actions } from './actions.ts';

test('the sign-in is asked for by the route, not by the text of the address', () => {
  assert.equal(loginNeeded('/api/state', {}), true);
  assert.equal(loginNeeded('/api/actions/:name', {}), true);
  assert.equal(loginNeeded('/ws', {}), true);
  assert.equal(loginNeeded('/api/access/login', { public: true }), false);
  assert.equal(loginNeeded('/api/claude/hook', { localOnly: true }), false);
  assert.equal(loginNeeded('/*', {}), false, 'the files of the web app, which shows the sign-in');
  assert.equal(loginNeeded(undefined, {}), false, 'no route: the web app or a 404');
});

/** The real server with a stand-in for the access module: signed in means the cookie "in". */
async function server() {
  const called: string[] = [];
  const store = { setBroadcast() {}, snapshot: () => ({ t: 'state', secret: 'everything' }), recentEvents: () => [], items: () => [], watched() {} } as unknown as Store;
  const actions = { call: async (name: string) => { called.push(name); return 'done'; }, list: () => [] } as unknown as Actions;
  const http = new Http({ value: { server: { port: 0 } } } as unknown as ConfigStore, store, actions);
  const access: Access = { check: (req, opts) => (opts.needsLogin && !/\bin=1/.test(req.headers.cookie ?? '') ? { status: 401, message: 'Please sign in.' } : null) };
  http.access = () => access;
  http.route('GET', '/api/demo/thing', async () => 'thing');
  http.route('POST', '/api/demo/open', async () => 'open', { public: true });
  const app = await (http as unknown as { build(): Promise<FastifyInstance> }).build();
  return { app, called };
}

test('an address written another way does not get past the sign-in', async () => {
  const { app, called } = await server();
  try {
    for (const url of ['/api/state', '/%61pi/state', '/%61%70%69/state', '/api/%73tate', '/api/events', '/%61pi/events', '/api/demo/thing', '/%61pi/demo/thing', '/api/sessions/x/items', '/%61pi/sessions/x/items', '/api/actions', '/%61pi/actions']) {
      const r = await app.inject({ method: 'GET', url });
      assert.ok(r.statusCode === 401 || r.statusCode === 404, `${url} → ${r.statusCode}`);
      assert.doesNotMatch(r.body, /everything|thing"/, url);
    }
    for (const url of ['/api/actions/config.set', '/%61pi/actions/config.set', '/api/%61ctions/config.set']) {
      const r = await app.inject({ method: 'POST', url, payload: {} });
      assert.ok(r.statusCode === 401 || r.statusCode === 404, `${url} → ${r.statusCode}`);
    }
    for (const url of ['/ws', '/%77s', '/w%73']) {
      const r = await app.inject({ method: 'GET', url, headers: { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-version': '13' } });
      assert.notEqual(r.statusCode, 101, url);
      assert.doesNotMatch(r.body, /everything/, url);
    }
    assert.deepEqual(called, [], 'no action ran');
    // signed in, and the public route without it
    assert.equal((await app.inject({ method: 'GET', url: '/api/state', headers: { cookie: 'in=1' } })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: '/%61pi/state', headers: { cookie: 'in=1' } })).statusCode, 200);
    assert.equal((await app.inject({ method: 'POST', url: '/api/demo/open' })).statusCode, 200);
  } finally {
    await app.close();
  }
});

test('a route outside /api has to say that it is open', () => {
  const http = new Http({ value: {} } as unknown as ConfigStore, { setBroadcast() {} } as unknown as Store, {} as Actions);
  assert.throws(() => http.route('GET', '/files/:name', async () => ''), /outside \/api/);
  http.route('GET', '/v1/models', async () => '', { public: true });
  http.route('GET', '/api/x', async () => '');
});
