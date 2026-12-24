import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { split } from './bothways.ts';

test('a connection closed without a word does not hold up the stop, and a request is still answered', async () => {
  const server = createServer((_q, r) => r.setHeader('connection', 'close').end('hello'));
  split(server, 'http', createServer(), new Set());
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((r) => { const s = connect(port, '127.0.0.1', () => { s.end(); r(); }); });
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'hello');
  const from = Date.now();
  await new Promise((r) => { server.close(r); });
  assert.ok(Date.now() - from < 5000);
});
