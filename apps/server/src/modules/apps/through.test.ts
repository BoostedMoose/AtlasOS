import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { createServer as createSecureServer, request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { after, before, test } from 'node:test';
import { generate } from 'selfsigned';
import { WebSocket, WebSocketServer } from 'ws';
import type { Access } from '../../kernel/services.ts';
import { split } from '../../kernel/bothways.ts';
import { Through, headersOut } from './through.ts';
import type { GuestApp } from './through.ts';

const port = (s: Server) => (s.address() as AddressInfo).port;
const listen = (s: Server) => new Promise<void>((ok) => { s.listen(0, '127.0.0.1', () => ok()); });

let app: Server, atlas: Server, guests: Server, ws: WebSocketServer;
let apps: GuestApp[] = [];
let through: Through;
const sockets = new Set<Socket>();
/** streams the app saw end */
let ended = 0;
/** what the app saw last */
let seen: { url?: string; headers: IncomingMessage['headers']; body: string };
const SIGNED = 'atlas_session=good; atlas_app_https=demo; theme=dark';

before(async () => {
  app = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => {
      seen = { url: req.url, headers: req.headers, body };
      if (req.url === '/stream') {
        const tick = setInterval(() => res.write('tick'), 10);
        res.on('close', () => { clearInterval(tick); ended++; });
        return res.writeHead(200, { 'content-type': 'text/event-stream' }).write('tick');
      }
      if (req.url === '/moved') return res.writeHead(302, { location: `http://127.0.0.1:${port(app)}/there?x=1` }).end();
      if (req.headers['if-none-match'] === '"v1"') return res.writeHead(304).end();
      res.writeHead(200, {
        etag: '"v1"', 'last-modified': 'Mon, 01 Jan 2024 00:00:00 GMT', 'cache-control': 'max-age=999', 'strict-transport-security': 'max-age=999', 'clear-site-data': '"cookies"',
        'set-cookie': ['a=1; Domain=localhost; Path=/', 'atlas_session=stolen; Path=/'],
      }).end('app says hello');
    });
  });
  ws = new WebSocketServer({ server: app });
  ws.on('connection', (s) => s.on('message', (m) => s.send(`echo ${m}`)));
  await listen(app);
  apps = [{ id: 'demo', name: 'Demo <b>', url: `http://127.0.0.1:${port(app)}/ui?x`, running: true }, { id: 'off', name: 'Off', url: 'http://127.0.0.1:1', running: false }];
  const access = { visitor: (req: IncomingMessage) => {
    const session = /atlas_session=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
    if (session === 'good') return { device: 'dev1' };
    return session === 'second' ? { device: 'dev2' } : { status: 401, message: 'no' };
  } } as unknown as Access;
  through = new Through({ access: () => access, apps: () => apps, ports: () => ({ port: port(atlas), httpsPort: null }) });
  const pems = await generate([{ name: 'commonName', value: 'test' }], { keySize: 2048 } as never);
  atlas = createServer((req, res) => { let n = 0; req.on('data', (d) => { n += d.length; }).on('end', () => res.end(`atlas ${n}`)); });
  guests = createSecureServer({ key: pems.private, cert: pems.cert }, (req, res) => through.request(req, res)) as unknown as Server;
  guests.on('upgrade', (req, s, head) => through.upgrade(req, s, head));
  await listen(atlas);
  split(atlas, 'http', guests, sockets);
});
after(() => { for (const s of sockets) s.destroy(); ws.close(); app.close(); app.closeAllConnections(); atlas.close(); atlas.closeAllConnections(); });

function ask(path: string, headers: Record<string, string> = {}, body?: string) {
  return new Promise<{ status: number; headers: IncomingMessage['headers']; text: string }>((ok, fail) => {
    const req = httpsRequest({ host: '127.0.0.1', port: port(atlas), path, method: body === undefined ? 'GET' : 'POST', headers, rejectUnauthorized: false, agent: false }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; }).on('end', () => ok({ status: res.statusCode!, headers: res.headers, text }));
    });
    req.on('error', fail);
    req.end(body);
  });
}

test('one port answers AtlasOS over http and the apps over https', async () => {
  const url = `http://127.0.0.1:${port(atlas)}/`;
  assert.equal(await (await fetch(url)).text(), 'atlas 0');
  assert.equal(await (await fetch(url, { method: 'POST', body: 'x'.repeat(3_000_000) })).text(), 'atlas 3000000');
  assert.equal((await ask('/', { cookie: SIGNED })).text, 'app says hello');
});

test('without a sign-in nothing reaches the app', async () => {
  seen = { headers: {}, body: '' };
  for (const path of ['/', '/__atlas/open/demo', '/__atlas/', '/secret']) {
    const r = await ask(path, { cookie: 'atlas_app=demo' });
    assert.equal(r.status, 401);
    assert.doesNotMatch(r.text, /Demo|hello/);
  }
  assert.equal(seen.url, undefined);
});

test('opening an app chooses it and leads to its own path', async () => {
  const r = await ask('/__atlas/open/demo', { cookie: 'atlas_session=good' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, '/ui?x');
  assert.match(r.headers['set-cookie']![0], /^atlas_app_https=demo; .*HttpOnly.*Secure/);
  const list = await ask('/', { cookie: 'atlas_session=good' });
  assert.match(list.text, /Demo &#60;b&#62;/);
  assert.equal((await ask('/__atlas/open/nothere', { cookie: 'atlas_session=good' })).status, 200);
});

const jar = 'atlas_session=good; atlas_session_https=x; atlas_app_https=demo; theme=dark';

test('the app sees its own address and none of the cookies of AtlasOS', async () => {
  const host = `127.0.0.1:${port(atlas)}`, own = `127.0.0.1:${port(app)}`;
  await ask('/save?a=b', { cookie: jar, origin: `https://${host}`, referer: `https://${host}/ui`, 'x-forwarded-for': '1.2.3.4' }, 'data');
  assert.equal(seen.url, '/save?a=b');
  assert.equal(seen.body, 'data');
  assert.equal(seen.headers.host, own);
  assert.equal(seen.headers.origin, `http://${own}`);
  assert.equal(seen.headers.referer, `http://${own}/ui`);
  assert.equal(seen.headers.cookie, 'theme=dark');
  assert.equal(seen.headers['x-forwarded-for'], undefined);
});

test('the answer carries nothing that reaches beyond the app', async () => {
  const r = await ask('/', { cookie: jar });
  assert.deepEqual(r.headers['set-cookie'], ['a=1; Path=/']);
  for (const h of ['strict-transport-security', 'clear-site-data', 'last-modified']) assert.equal(r.headers[h], undefined, h);
  assert.equal((await ask('/moved', { cookie: jar })).headers.location, `https://127.0.0.1:${port(atlas)}/there?x=1`);
  assert.equal((await ask('/sw.js', { cookie: jar, 'service-worker': 'script' })).status, 403);
});

test('an app may be framed by AtlasOS and by itself only, whatever it says about frames; its other rules stay', async () => {
  const frames = `frame-ancestors 'self' http://127.0.0.1:${port(atlas)}`;
  assert.equal((await ask('/', { cookie: jar })).headers['content-security-policy'], frames);
  // the pages AtlasOS writes itself, too
  assert.ok((await ask('/', { cookie: 'atlas_session=good' })).headers['content-security-policy']!.includes(frames));
  const out = (csp: string) => headersOut({ 'x-frame-options': 'DENY', 'content-security-policy': csp }, apps[0], 'http://pc:4781', 'http://pc:4780');
  assert.equal(out('')['x-frame-options'], undefined);
  const mine = "frame-ancestors 'self' http://pc:4780";
  assert.equal(out("default-src 'self'; frame-ancestors 'none'; img-src *")['content-security-policy'], `default-src 'self';; img-src *, ${mine}`);
  assert.equal(out("frame-ancestors 'none'")['content-security-policy'], mine);
  assert.equal(out("frame-ancestors 'none', script-src 'self'")['content-security-policy'], `, script-src 'self', ${mine}`);
});

test('files in the browser cache belong to one app', async () => {
  const r = await ask('/', { cookie: jar });
  assert.equal(r.headers.etag, '"demo~v1"');
  assert.equal(r.headers['cache-control'], 'private, no-cache');
  assert.equal((await ask('/', { cookie: jar, 'if-none-match': '"demo~v1"' })).status, 304);
  assert.equal((await ask('/', { cookie: jar, 'if-none-match': '"other~v1"' })).status, 200);
});

test('an app that does not run says so', async () => {
  const r = await ask('/', { cookie: 'atlas_session=good; atlas_app_https=off' });
  assert.equal(r.status, 502);
  assert.match(r.text, /Off does not answer/);
});

test('WebSockets pass, need the sign-in and end with it', async () => {
  const open = (cookie: string) => new WebSocket(`wss://127.0.0.1:${port(atlas)}/ws`, { headers: { cookie }, rejectUnauthorized: false });
  const s = open(jar);
  await new Promise((ok, fail) => { s.on('open', ok); s.on('error', fail); });
  const answer = new Promise((ok) => { s.on('message', (m) => ok(String(m))); });
  s.send('hi');
  assert.equal(await answer, 'echo hi');
  const closed = new Promise((ok) => { s.on('close', ok); });
  through.disconnect('other');
  assert.equal(s.readyState, WebSocket.OPEN);
  through.disconnect('dev1');
  await closed;
  const refused = await new Promise<string>((ok) => { open('atlas_app_https=demo').on('error', (e) => ok(e.message)); });
  assert.match(refused, /401/);
});

test('signing out cuts off what is still streaming to that device', async () => {
  const open = (session: string) => new Promise<IncomingMessage>((ok, fail) => {
    httpsRequest({ host: '127.0.0.1', port: port(atlas), path: '/stream', headers: { cookie: `atlas_session=${session}; atlas_app_https=demo` }, rejectUnauthorized: false, agent: false }, ok)
      .on('error', fail).end();
  });
  const mine = await open('good'), other = await open('second');
  for (const s of [mine, other]) { s.on('error', () => {}); s.resume(); }
  const cut = new Promise((ok) => { mine.on('close', ok); });
  through.disconnect('dev1');
  await cut;
  assert.equal(mine.complete, false);
  while (ended < 1) await new Promise((ok) => setTimeout(ok, 5));
  await new Promise((ok) => { other.once('data', ok); });
  assert.equal(other.closed, false);
  assert.equal(ended, 1, 'the app is let go of that one stream only');
  other.destroy();
});

test('a broken handshake does no harm', async () => {
  await new Promise<void>((ok) => { const c = connect(port(atlas), '127.0.0.1', () => { c.write(Buffer.from([22, 3, 1, 9, 9])); setTimeout(() => { c.destroy(); ok(); }, 50); }); });
  assert.equal(await (await fetch(`http://127.0.0.1:${port(atlas)}/`)).text(), 'atlas 0');
});
