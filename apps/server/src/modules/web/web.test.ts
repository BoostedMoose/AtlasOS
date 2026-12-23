import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { checkUrl, getPage, isPublic } from './fetch.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import type { Web } from '../../kernel/services.ts';
import web, { readable } from './index.ts';
import { Known, sitesIn } from './known.ts';
import { parseDuck, searxng } from './search.ts';

test('only addresses of the public internet count as public', () => {
  for (const ip of ['1.1.1.1', '93.184.216.34', '2606:4700::1111']) assert.equal(isPublic(ip), true, ip);
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.100.181', '172.20.0.1', '100.100.1.1', '169.254.169.254', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fd00::1', '::ffff:192.168.1.1', '::ffff:7f00:1', '64:ff9b::c0a8:101', '2002:c0a8:101::1', 'nonsense']) assert.equal(isPublic(ip), false, ip);
});

test('addresses that lead home, to other ports or with a password are refused', () => {
  for (const u of ['http://localhost/', 'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://192.168.100.1', 'http://fritz.box/', 'http://nas.local/',
    'https://example.com:4780/', 'https://me:secret@example.com/', 'file:///c:/x', 'javascript:alert(1)', 'http://router/']) assert.throws(() => checkUrl(u), Error, u);
  assert.equal(checkUrl('example.com/a#b').href, 'https://example.com/a');
});

test('a public name that resolves to this computer is not fetched', async () => {
  let hit = false;
  const s = createServer((_q, r) => { hit = true; r.end('secret'); });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  // no network is needed: the lookup itself is refused or fails
  try { await assert.rejects(getPage('http://localtest.me/')); } finally { s.close(); }
  assert.equal(hit, false);
});

test('Atlas opens what a search found or what the owner named, nothing it made up', () => {
  const k = new Known();
  k.add('core', ['https://news.example/a?id=1', 'http://b.example/']);
  assert.equal(k.has('core', 'https://news.example/a?id=1'), true);
  assert.equal(k.has('core', 'https://b.example'), true);
  assert.equal(k.has('core', 'https://news.example/a?id=secret'), false);
  assert.equal(k.has('service:x', 'https://news.example/a?id=1'), false);
  assert.equal(k.has('core', 'https://www.heise.de/news/1', ['Was steht auf heise.de?']), true);
  assert.equal(k.has('core', 'https://heise.de.evil.example/', ['Was steht auf heise.de?']), false);
  assert.deepEqual(sitesIn('Schau auf https://www.Example.com/x, mail an a@b.de.'), ['example.com']);
});

test('the service for chats: every address is checked, apart for each chat, and off means off', async () => {
  const s = createServer((_q, r) => { r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify({ results: [{ title: 'A', url: 'https://nothing.invalid/a', content: '' }] })); });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const settings = { enabled: true, engine: 'searxng', searxngUrl: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
  let service!: Web;
  await web.setup({
    id: 'web', config: { value: { web: settings, core: { language: 'de' } }, onChange() {} }, actions: { has: () => false, unregister() {} }, action() {},
    provide: (_n: string, impl: Web) => { service = impl; },
  } as unknown as ModuleContext);
  try {
    assert.deepEqual(service.tools().map((t) => t.function.name), ['web_search', 'web_read']);
    assert.ok(!/web\.(search|read)/.test(JSON.stringify(service.tools())), 'the model hears the names it can call');
    const refused = /neither from a search nor from the owner/;
    await assert.rejects(service.read({ url: 'https://nothing.invalid/a' }, 'chat:1', []), refused);
    assert.deepEqual((await service.search({ query: 'x', when: 'nonsense', limit: 'many' }, 'chat:1')).hits, [{ title: 'A', url: 'https://nothing.invalid/a' }]);
    // open for the chat that searched: only the site itself is missing
    await assert.rejects(service.read({ url: 'https://nothing.invalid/a' }, 'chat:1', []), (e: Error) => !refused.test(e.message));
    await assert.rejects(service.read({ url: 'https://nothing.invalid/a' }, 'chat:2', []), refused);
    await assert.rejects(service.read({ url: 'http://192.168.100.1/' }, 'chat:1', ['look at 192.168.100.1']), /private network/);
    service.forget('chat:1');
    await assert.rejects(service.read({ url: 'https://nothing.invalid/a' }, 'chat:1', []), refused);
    await assert.rejects(service.search({}, 'chat:1'), /no words/);
    settings.enabled = false;
    await assert.rejects(service.search({ query: 'x' }, 'chat:1'), /switched off/);
  } finally { s.close(); }
});

test('the hits of DuckDuckGo: real addresses, no advertisements', () => {
  const html = `<div class="result"><h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnodejs.org%2Fen%2Fa%3Fb%3D1&amp;rut=x">Node &amp; <b>more</b></a></h2>
<a class="result__snippet" href="//x">The <b>first</b> hit.</a></div>
<div class="result result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=shop.example">Buy</a><a class="result__snippet" href="//x">Ad</a></div>
<div class="result"><a class="result__a" href="https://direct.example/">Direct</a></div>`;
  assert.deepEqual(parseDuck(html), [
    { title: 'Node & more', url: 'https://nodejs.org/en/a?b=1', snippet: 'The first hit.' },
    { title: 'Direct', url: 'https://direct.example/', snippet: '' },
  ]);
});

test('a page as text: the main part, without scripts and menus, also inside a form', () => {
  const long = 'Der Zug fährt um acht. '.repeat(30);
  const r = readable(`<html><head><title>Fahrplan</title><script>x()</script></head><body><form action="/"><nav>Menu</nav><div>Cookie banner</div><main><h1>Plan</h1><p>${long}</p></main></form></body></html>`);
  assert.equal(r.title, 'Fahrplan');
  assert.match(r.text, /Der Zug fährt um acht/);
  assert.doesNotMatch(r.text, /Menu|Cookie|x\(\)/);
});

test('SearXNG of the owner may lie in the home network', async () => {
  let asked = '';
  const s = createServer((q, r) => { asked = q.url!; r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify({ results: [{ title: 'A', url: 'https://a.example/', content: 'x <b>y</b>' }, { title: 'bad', url: 'javascript:1' }] })); });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  try {
    assert.deepEqual(await searxng(`http://127.0.0.1:${(s.address() as AddressInfo).port}/`, 'wetter köln', 'de', 'day'), [{ title: 'A', url: 'https://a.example/', snippet: 'x y' }]);
    assert.match(asked, /^\/search\?q=wetter\+k%C3%B6ln&format=json&language=de&time_range=day$/);
  } finally { s.close(); }
});
