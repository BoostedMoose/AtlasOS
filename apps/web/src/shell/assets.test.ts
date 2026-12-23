import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetsOf } from './assets.ts';

const page = (js: string, css = 'index-b.css') => `<head><link rel="icon" href="/icon.svg?v=2"><script type="module" crossorigin src="/assets/${js}"></script><link rel="stylesheet" crossorigin href="/assets/${css}"></head>`;

test('another build is told by the names of its files, whatever their order', () => {
  assert.equal(assetsOf(page('index-a.js')), '/assets/index-a.js /assets/index-b.css');
  assert.equal(assetsOf('<link crossorigin="" href="/assets/index-b.css"><script crossorigin="" src="/assets/index-a.js">'), assetsOf(page('index-a.js')));
  assert.notEqual(assetsOf(page('index-c.js')), assetsOf(page('index-a.js')));
  assert.notEqual(assetsOf(page('index-a.js', 'index-d.css')), assetsOf(page('index-a.js')));
});

test('the page of the development server and an error have none', () => {
  assert.equal(assetsOf('<script type="module" src="/src/main.tsx"></script>'), '');
  assert.equal(assetsOf('{"error":"Not found"}'), '');
});
