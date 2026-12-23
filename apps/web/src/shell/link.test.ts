import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLink, withoutLink } from './link.ts';

test('the addresses in notifications are understood', () => {
  assert.deepEqual(parseLink('/?attention=att-1'), { to: 'attention', id: 'att-1' });
  assert.deepEqual(parseLink('/?attention=decision%3Acity-library%2Fstorage'), { to: 'attention', id: 'decision:city-library/storage' });
  assert.deepEqual(parseLink('/?attention=all'), { to: 'attention', id: null });
  assert.deepEqual(parseLink('/?run=s1'), { to: 'run', id: 's1' });
  assert.deepEqual(parseLink('/?focus=project%3Aatlas'), { to: 'thing', id: 'project:atlas' });
  assert.equal(parseLink('/'), null);
  assert.equal(parseLink('/?fixture'), null);
});

test('a followed link leaves the address, other parameters stay', () => {
  assert.equal(withoutLink('https://atlas.local/?fixture=1&attention=att-1#x'), '/?fixture=1#x');
  assert.equal(withoutLink('/?run=s1'), '/');
});
