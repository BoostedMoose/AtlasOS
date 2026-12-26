import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { tempDir } from '../../testing/temp.ts';
import { AppIcons, fetchIcon, iconLinks, pictureType } from './icons.ts';

const PNG = Buffer.from('89504e470d0a1a0a0000000d', 'hex');

/** an app that answers with these files; what it was asked for */
async function serve(t: TestContext, files: Record<string, string | Buffer | { to: string }>) {
  const asked: string[] = [];
  const s = createServer((req, res) => {
    asked.push(req.url!);
    const f = files[req.url!];
    if (f === undefined) return void res.writeHead(404).end();
    if (typeof f === 'object' && 'to' in f) return void res.writeHead(302, { location: f.to }).end();
    res.end(f);
  });
  await new Promise<void>((ok) => { s.listen(0, '127.0.0.1', ok); });
  t.after(() => { s.close(); s.closeAllConnections(); });
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, asked };
}

test('the links of a page: the best for a tile first, only of the app itself, the usual place last', () => {
  const html = `<link rel="stylesheet" href="/a.css"><link rel="icon" sizes="32x32" href="/s.png"><LINK href='icons/t.png?a=1&amp;b=2' rel='apple-touch-icon'>
    <link rel=icon href=/v.svg><link rel="icon" href="https://elsewhere.example/x.png"><link rel="icon" sizes="192x192" href="/l.png">`;
  assert.deepEqual(iconLinks(html, 'http://127.0.0.1:81/ui/'), ['/ui/icons/t.png?a=1&b=2', '/v.svg', '/l.png', '/s.png', '/favicon.ico'].map((p) => `http://127.0.0.1:81${p}`));
});

test('a picture is known by its content', () => {
  assert.equal(pictureType(PNG), 'png');
  assert.equal(pictureType(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="x"></svg>')), 'svg');
  assert.equal(pictureType(Buffer.from('<!doctype html><svg></svg>')), undefined);
  assert.equal(pictureType(Buffer.from('no')), undefined);
});

test('what is no picture, too large or somewhere else is passed over', async (t) => {
  const other = await serve(t, { '/x.png': PNG });
  const app = await serve(t, {
    '/': '<link rel="apple-touch-icon" href="/page.png"><link rel="icon" sizes="99x99" href="/big.png"><link rel="icon" sizes="50x50" href="/away.png">',
    '/page.png': '<html>not a picture</html>', '/big.png': Buffer.concat([PNG, Buffer.alloc(600 * 1024)]), '/away.png': { to: `${other.url}/x.png` }, '/favicon.ico': PNG,
  });
  assert.deepEqual(await fetchIcon(app.url), { type: 'png', body: PNG });
  assert.deepEqual(app.asked, ['/', '/page.png', '/big.png', '/away.png', '/favicon.ico']);
  assert.deepEqual(other.asked, []);
  assert.equal(await fetchIcon((await serve(t, { '/': 'hello' })).url), undefined);
});

test('the symbol is asked for once a day and stays over a restart', async (t) => {
  const dir = join(tempDir('icons-'), 'icons'), app = await serve(t, { '/': 'x', '/favicon.ico': PNG });
  const icons = new AppIcons(dir);
  assert.equal(icons.version('demo'), null);
  assert.equal(await icons.look('demo', app.url), true);
  assert.equal(await icons.look('demo', app.url), false);
  assert.equal(app.asked.length, 2);
  const again = new AppIcons(dir);
  assert.ok(again.version('demo'));
  assert.deepEqual(readFileSync(again.file('demo')!), PNG);
  assert.equal(again.file('../demo'), undefined);
});
