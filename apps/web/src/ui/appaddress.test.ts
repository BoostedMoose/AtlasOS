import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appAddress } from './appaddress.ts';

const page = (href: string) => { const u = new URL(href); return { hostname: u.hostname, protocol: u.protocol, href }; };
const through = { path: '/__atlas/open/demo', port: 4780, httpsPort: 4781 };

test('an app is opened directly on its own machine and through AtlasOS from others', () => {
  assert.equal(appAddress('http://127.0.0.1:8188', page('http://localhost:4780/'), through), 'http://127.0.0.1:8188/');
  assert.equal(appAddress('http://127.0.0.1:8188', page('http://192.168.1.20:4780/'), through), 'http://192.168.1.20:4781/__atlas/open/demo');
  assert.equal(appAddress('http://127.0.0.1:8188', page('https://192.168.1.20:4781/'), through), 'https://192.168.1.20:4780/__atlas/open/demo');
  assert.equal(appAddress('http://127.0.0.1:8188', page('http://192.168.1.20:4780/'), { ...through, httpsPort: null }), 'https://192.168.1.20:4780/__atlas/open/demo');
  assert.equal(appAddress('http://192.168.1.30/', page('http://192.168.1.20:4780/'), through), 'http://192.168.1.30/', 'another machine');
  assert.equal(appAddress('http://127.0.0.1:8188', page('http://192.168.1.20:4780/')), 'http://192.168.1.20:8188/', 'a server without the pass-through');
});
