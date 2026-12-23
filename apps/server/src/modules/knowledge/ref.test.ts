import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentPath, makeRef, parseRef, refFromLink } from './ref.ts';

const ROOT = '/api/knowledge/kiwix';

test('a ref is book and path, split at the first slash', () => {
  assert.equal(makeRef('wikipedia_en_all_nopic_2026-06', 'UNI/O'), 'wikipedia_en_all_nopic_2026-06/UNI/O');
  assert.deepEqual(parseRef('wikipedia_en_all_nopic_2026-06/UNI/O'), { book: 'wikipedia_en_all_nopic_2026-06', path: 'UNI/O' });
  assert.deepEqual(parseRef('  /book/Some Title '), { book: 'book', path: 'Some Title' });
});

test('things that are not refs are refused', () => {
  assert.equal(parseRef('CAN bus'), null);
  assert.equal(parseRef('book/'), null);
  assert.equal(parseRef('/x'), null);
  assert.equal(parseRef(''), null);
});

test('content links round-trip through the ref, including slashes and special characters', () => {
  for (const path of ['CAN_bus', 'UNI/O', 'C++', 'Kotlin_(programming_language)', 'What?_(film)', '100%', 'Zürich', 'A#B', '日本語']) {
    const url = contentPath(ROOT, 'wikipedia_en_all_nopic_2026-06', path);
    assert.ok(url.startsWith(`${ROOT}/content/wikipedia_en_all_nopic_2026-06/`));
    assert.doesNotMatch(url.slice(ROOT.length), /[?#% ](?![0-9A-F]{2})/);
    assert.equal(refFromLink(url, ROOT), makeRef('wikipedia_en_all_nopic_2026-06', path), path);
  }
});

test('a link as kiwix-serve prints it becomes a ref', () => {
  assert.equal(refFromLink(`${ROOT}/content/wikipedia_en_all_nopic_2026-06/Raspberry_Pi_4`, ROOT), 'wikipedia_en_all_nopic_2026-06/Raspberry_Pi_4');
  assert.equal(refFromLink(`${ROOT}/content/b/Caf%C3%A9?x=1#top`, ROOT), 'b/Café');
  assert.equal(refFromLink('/other/content/b/x', ROOT), null);
  assert.equal(refFromLink(`${ROOT}/content/b`, ROOT), null);
  assert.equal(refFromLink(`${ROOT}/content/b/%E0%A4%A`, ROOT), null);
});
