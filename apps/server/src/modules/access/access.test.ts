import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { hashPassword, passwordProblem, verifyPassword } from './password.ts';
import { FAILS_PER_LOCK, LOCK_BASE_MS, LOCK_MAX_MS, Lockout, QUEUE_MAX, lockoutKey } from './lockout.ts';
import { HostList, guestOrigin, guestProblem, originProblem, parseHost, sameOrigin, securityHeaders } from './guard.ts';
import { AccessStore, SESSION_MS, deviceLabel } from './sessions.ts';
import { cookieValue, guestTokens, sessionTokens } from './cookie.ts';
import { tempDir } from '../../testing/temp.ts';

// ── password ──

test('password: hash verifies, wrong password does not, salt differs', async () => {
  const a = await hashPassword('correct horse');
  const b = await hashPassword('correct horse');
  assert.equal(a.algo, 'scrypt');
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
  assert.equal(await verifyPassword('correct horse', a), true);
  assert.equal(await verifyPassword('correct hors', a), false);
  assert.equal(await verifyPassword('', a), false);
  assert.equal(await verifyPassword(undefined, a), false);
  assert.equal(await verifyPassword('correct horse', null), false);
  assert.equal(await verifyPassword('correct horse', { ...a, hash: 'zz' }), false);
});

test('password: too short or not a string is refused', () => {
  assert.ok(passwordProblem('short'));
  assert.ok(passwordProblem(12345678));
  assert.equal(passwordProblem('long enough'), null);
});

// ── lockout ──

test('lockout: locks after the limit, doubles, caps, clears', () => {
  let now = 1_000_000;
  const l = new Lockout(() => now);
  for (let i = 1; i < FAILS_PER_LOCK; i++) assert.equal(l.fail('a'), 0);
  assert.equal(l.lockedFor('a'), 0);
  assert.equal(l.fail('a'), LOCK_BASE_MS);
  assert.equal(l.lockedFor('a'), LOCK_BASE_MS);
  assert.equal(l.lockedFor('b'), 0, 'other addresses are not affected');
  now += LOCK_BASE_MS;
  assert.equal(l.lockedFor('a'), 0);
  for (let i = 1; i < FAILS_PER_LOCK; i++) l.fail('a');
  assert.equal(l.fail('a'), 2 * LOCK_BASE_MS, 'second lock is twice as long');
  for (let n = 0; n < 20; n++) {
    now += LOCK_MAX_MS;
    for (let i = 1; i < FAILS_PER_LOCK; i++) l.fail('a');
    assert.ok(l.fail('a') <= LOCK_MAX_MS);
  }
  assert.equal(l.lockedFor('a'), LOCK_MAX_MS);
  l.clear('a');
  assert.equal(l.lockedFor('a'), 0);
});

test('lockout: many failures over many addresses count as an attack', () => {
  const now = 5_000_000;
  const l = new Lockout(() => now);
  for (let i = 0; i < 29; i++) l.fail(`10.0.0.${i}`);
  assert.equal(l.underAttack(), false);
  l.fail('10.0.1.1');
  assert.equal(l.underAttack(), true);
});

// ── hosts ──

const list = () => {
  const h = new HostList({ scan: () => ['192.168.1.20', '10.8.0.2', 'fe80::1', '127.0.0.1', '::1'] });
  h.configure(['atlas.home.arpa', 'http://box.example.org:4780/', '*.tail1234.ts.net', '203.0.113.7', 'not valid!'], ['Workstation']);
  return h;
};
const ok = (h: HostList, header: string) => h.allows(parseHost(header));

test('hosts: loopback, localhost, interfaces and machine name are allowed', () => {
  const h = list();
  for (const v of ['localhost', 'localhost:4780', 'app.localhost', '127.0.0.1:4780', '127.1.2.3', '[::1]:4780',
    '[0:0:0:0:0:0:0:1]', '192.168.1.20:4780', '10.8.0.2', '[fe80::1]:4780', 'workstation', 'WORKSTATION:4780',
    'workstation.local', 'workstation.']) {
    assert.ok(ok(h, v), v);
  }
});

test('hosts: configured names, URLs, wildcards and addresses are allowed', () => {
  const h = list();
  for (const v of ['atlas.home.arpa', 'box.example.org:4780', 'pc.tail1234.ts.net', '203.0.113.7:4780']) assert.ok(ok(h, v), v);
});

test('hosts: foreign names, other addresses and junk are refused', () => {
  const h = list();
  for (const v of ['evil.com', 'atlas.home.arpa.evil.com', 'tail1234.ts.net.evil.com', 'workstation.evil.com',
    '192.168.1.21', '0.0.0.0', '2130706433', '[::2]', 'a b', 'evil.com@localhost', '', 'localhost:abc', '[::1']) {
    assert.equal(ok(h, v), false, v);
  }
  assert.equal(h.allows(null), false);
});

test('hosts: a new interface address is picked up and settings apply on configure', () => {
  let addrs = ['192.168.1.20'];
  let now = 0;
  const h = new HostList({ scan: () => addrs, now: () => now });
  h.configure([], ['pc']);
  assert.equal(ok(h, '100.64.0.5'), false);
  addrs = ['192.168.1.20', '100.64.0.5'];
  now += 6000;
  assert.equal(ok(h, '100.64.0.5'), true, 'VPN that came up later');
  assert.equal(ok(h, 'atlas.lan'), false);
  h.configure(['atlas.lan'], ['pc']);
  assert.equal(ok(h, 'atlas.lan'), true);
  h.configure([], ['pc']);
  assert.equal(ok(h, 'atlas.lan'), false, 'removed names stop working');
});

// ── origin ──

test('origin: same host and port pass, with default ports', () => {
  assert.ok(sameOrigin('http://localhost:4780', 'localhost:4780'));
  assert.ok(sameOrigin('http://192.168.1.20:4780', '192.168.1.20:4780'));
  assert.ok(sameOrigin('https://atlas.lan', 'atlas.lan'));
  assert.ok(sameOrigin('https://atlas.lan:443', 'atlas.lan'));
  assert.ok(sameOrigin('http://[::1]:4780', '[::1]:4780'));
  assert.ok(sameOrigin('http://Atlas.LAN:4780', 'atlas.lan:4780'));
});

test('origin: other host, other port, null and junk are foreign', () => {
  assert.equal(sameOrigin('http://evil.com', 'localhost:4780'), false);
  assert.equal(sameOrigin('http://localhost:8188', 'localhost:4780'), false, 'another app on this machine');
  assert.equal(sameOrigin('http://localhost', 'localhost:4780'), false);
  assert.equal(sameOrigin('null', 'localhost:4780'), false);
  assert.equal(sameOrigin('file:///c:/x.html', 'localhost:4780'), false);
  assert.equal(sameOrigin('not a url', 'localhost:4780'), false);
  assert.equal(sameOrigin('http://localhost:4780', undefined), false);
});

test('origin: missing Origin is allowed only without browser signals', () => {
  const host = 'localhost:4780';
  assert.equal(originProblem({ host }), null, 'script or tool without browser headers');
  assert.equal(originProblem({ host, origin: 'http://localhost:4780' }), null);
  assert.ok(originProblem({ host, origin: 'http://evil.com' }));
  assert.ok(originProblem({ host, origin: 'null' }));
  assert.equal(originProblem({ host, referer: 'http://localhost:4780/settings' }), null);
  assert.ok(originProblem({ host, referer: 'http://evil.com/page' }));
  assert.ok(originProblem({ host, secFetchSite: 'cross-site' }));
  assert.ok(originProblem({ host, secFetchSite: 'same-site' }), 'another port on the same machine is same-site');
  assert.equal(originProblem({ host, secFetchSite: 'same-origin' }), null);
  assert.ok(originProblem({ host, origin: 'http://evil.com', secFetchSite: 'same-origin' }), 'Origin wins');
  // the buttons of a notification: the service worker sends what a page of AtlasOS would
  assert.equal(originProblem({ host, origin: 'http://localhost:4780', secFetchSite: 'same-origin' }), null);
});

test('headers: CSP allows self, inline styles, blob/data images and the own socket only', () => {
  const h = securityHeaders(parseHost('192.168.1.20:4780'));
  const csp = h['Content-Security-Policy'];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /style-src 'self' 'unsafe-inline'/);
  assert.match(csp, /img-src 'self' data: blob:/);
  assert.match(csp, /connect-src 'self' ws:\/\/192\.168\.1\.20:4780 wss:\/\/192\.168\.1\.20:4780/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(h['X-Content-Type-Options'], 'nosniff');
  assert.ok(h['Referrer-Policy']);
  assert.match(securityHeaders(parseHost('[::1]:4780'))['Content-Security-Policy'], /ws:\/\/\[::1\]:4780/);
  assert.match(securityHeaders(null)['Content-Security-Policy'], /connect-src 'self';/);
});

// ── sessions ──

test('sessions: only the hash is stored, sliding expiry, revoke, setup code', () => {
  const dir = tempDir('atlas-access-');
  try {
    let now = 1_000_000;
    const s = new AccessStore(dir, () => now);
    const code = s.setupCode();
    assert.match(code!, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal(new AccessStore(dir, () => now).setupCode(), code, 'kept across restarts');
    assert.ok(s.checkSetupCode(code!.toLowerCase().replace('-', ' ')));
    assert.equal(s.checkSetupCode('AAAA-AAAA'), false);
    const { token, id } = s.createSession('Mozilla/5.0 (iPhone) Safari/605', '192.168.1.5');
    const again = new AccessStore(dir, () => now);
    assert.equal(again.find(token)?.id, id, 'survives a restart');
    assert.ok(!JSON.stringify(again).includes(token));
    now += SESSION_MS - 1000;
    s.touch(s.find(token)!.hash, '10.8.0.3');
    now += SESSION_MS - 1000;
    assert.ok(s.find(token), 'use keeps it alive');
    const d = s.devices(id);
    assert.equal(d.length, 1);
    assert.equal(d[0].current, true);
    assert.equal(d[0].ip, '10.8.0.3');
    assert.equal(d[0].label, 'Safari · iPhone');
    now += SESSION_MS + 1;
    assert.equal(s.find(token), null, 'expires when unused');
    const b = s.createSession('', '1.2.3.4');
    assert.equal(s.revoke(b.id), true);
    assert.equal(s.find(b.token), null);
    assert.equal(s.revoke(b.id), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('device labels', () => {
  assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/131 Safari/537 Edg/131'), 'Edge · Windows');
  assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile Safari/537'), 'Chrome · Android');
  assert.equal(deviceLabel(''), 'Unknown device');
});

test('lockout key: IPv6 counts by /64, IPv4-mapped as IPv4', () => {
  assert.equal(lockoutKey('203.0.113.7'), '203.0.113.7');
  assert.equal(lockoutKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(lockoutKey('::ffff:cb00:7107'), '203.0.113.7');
  assert.equal(lockoutKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), lockoutKey('2001:DB8:1:2::1'));
  assert.equal(lockoutKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.notEqual(lockoutKey('2001:db8:1:2::1'), lockoutKey('2001:db8:1:3::1'));
  assert.equal(lockoutKey('fe80::1%eth0'), lockoutKey('fe80:0:0:0:5::9'));
  assert.equal(lockoutKey('::1'), '0:0:0:0::/64');
  assert.equal(lockoutKey('garbage:::x'), 'garbage:::x');
  // rotating inside one /64 hits the same lock
  const l = new Lockout(() => 0);
  for (let i = 0; i < FAILS_PER_LOCK; i++) l.fail(lockoutKey(`2001:db8:1:2::${i + 1}`));
  assert.ok(l.lockedFor(lockoutKey('2001:db8:1:2:ffff::9')) > 0);
});

test('lockout: under-attack attempts go through one at a time, in order', async () => {
  const l = new Lockout();
  const order: string[] = [];
  const job = async (name: string) => {
    const release = await l.enter();
    assert.ok(release);
    order.push(`start ${name}`);
    await new Promise((r) => setTimeout(r, 5));
    order.push(`end ${name}`);
    release();
  };
  await Promise.all([job('a'), job('b'), job('c')]);
  assert.deepEqual(order, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
});

test('lockout: the queue is capped and frees up on release', async () => {
  const l = new Lockout();
  const held = await Promise.all(Array.from({ length: 1 }, () => l.enter()));
  const waiting = Array.from({ length: QUEUE_MAX - 1 }, () => l.enter());
  assert.equal(await l.enter(), null);
  held[0]!();
  const first = await waiting[0];
  assert.ok(first);
  first();
});

test('cookie: HTTP and HTTPS keep their own, so neither sign-in spoils the other', () => {
  const http = { protocol: 'http' as const, headers: { cookie: 'x=1; atlas_session=plain; atlas_session_https=safe' } };
  const https = { ...http, protocol: 'https' as const };
  assert.deepEqual(sessionTokens(http), ['plain']);
  assert.deepEqual(sessionTokens(https), ['safe']);
  assert.deepEqual(sessionTokens({ ...https, headers: { cookie: 'atlas_session=plain' } }), [], 'one sent openly does not count over HTTPS');
  assert.match(cookieValue('t', http), /^atlas_session=t; .*SameSite=Lax$/);
  assert.match(cookieValue('t', https), /^atlas_session_https=t; .*; Secure$/);
});

test('cookie: one of the same name from another page does not hide the sign-in', () => {
  const dir = tempDir('atlas-access-');
  try {
    const s = new AccessStore(dir);
    const { token, id } = s.createSession('', '127.0.0.1');
    const found = (cookie: string) => sessionTokens({ protocol: 'http', headers: { cookie } }).map((t) => s.find(t)?.id).find(Boolean);
    assert.equal(found(`atlas_session=planted; atlas_session=${token}`), id);
    assert.equal(found(`atlas_session=%E0%A4%A; atlas_session=; atlas_session; =x; atlas_session=${token}`), id);
    assert.equal(found('atlas_session=%; atlas_session=planted'), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── apps behind AtlasOS (same ports, other scheme) ──

test('a page of an app cannot act on AtlasOS, although host and port are the same', () => {
  const plain = { host: '192.168.1.20:4780', secure: false, port: 4780 };
  assert.equal(originProblem({ ...plain, origin: 'http://192.168.1.20:4780' }), null);
  assert.ok(originProblem({ ...plain, origin: 'https://192.168.1.20:4780' }));
  assert.ok(originProblem({ ...plain, referer: 'https://192.168.1.20:4780/x' }));
  const tls = { host: '192.168.1.20:4781', secure: true, port: 4781 };
  assert.equal(originProblem({ ...tls, origin: 'https://192.168.1.20:4781' }), null);
  assert.ok(originProblem({ ...tls, origin: 'http://192.168.1.20:4781' }));
  assert.equal(originProblem({ host: 'atlas.example', secure: false, port: 4780, origin: 'https://atlas.example' }), null, 'a proxy in front that adds https');
});

test('a request to an app comes from the app itself or from a page the owner opened', () => {
  const g = { host: '192.168.1.20:4781', secure: false };
  assert.equal(guestProblem(g), null);
  assert.equal(guestProblem({ ...g, origin: 'http://192.168.1.20:4781' }), null);
  assert.ok(guestProblem({ ...g, origin: 'https://192.168.1.20:4781' }), 'AtlasOS itself has no business there either');
  assert.ok(guestProblem({ ...g, origin: 'null' }));
  assert.ok(guestProblem({ ...g, secFetchSite: 'cross-site', secFetchMode: 'no-cors' }));
  assert.equal(guestProblem({ ...g, secFetchSite: 'cross-site', secFetchMode: 'navigate' }), null);
});

test('AtlasOS may frame its apps by the scheme it was opened with, and nothing else', () => {
  const at = parseHost('192.168.1.20:4780'), ports = { port: 4780, httpsPort: 4781 };
  assert.equal(guestOrigin(at, false, ports), 'http://192.168.1.20:4781');
  assert.equal(guestOrigin(parseHost('192.168.1.20:4781'), true, ports), 'https://192.168.1.20:4780');
  assert.equal(guestOrigin(parseHost('[::1]:4780'), false, ports), 'http://[::1]:4781');
  assert.equal(guestOrigin(at, false, { port: 4780, httpsPort: null }), undefined, 'over http never https');
  assert.equal(guestOrigin(null, false, ports), undefined);
  assert.match(securityHeaders(at, 'http://192.168.1.20:4781')['Content-Security-Policy'], /frame-src 'self' http:\/\/192\.168\.1\.20:4781;/);
  assert.match(securityHeaders(at)['Content-Security-Policy'], /frame-src 'self';/);
});

test('the sessions a browser sends to an app', () => {
  assert.deepEqual(guestTokens('a=1; atlas_session=abc; atlas_session_https=d-_9; xatlas_session=no'), ['abc', 'd-_9']);
  assert.deepEqual(guestTokens(undefined), []);
});
