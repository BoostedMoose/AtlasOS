import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanArticle, decodeEntities, fit, joinBlocks } from './clean.ts';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');
const text = (name: string) => joinBlocks(cleanArticle(fixture(name)).blocks);

test('title comes from the page, headings and paragraphs stay', () => {
  const c = cleanArticle(fixture('UNI_O.html'));
  assert.equal(c.title, 'UNI/O');
  const t = joinBlocks(c.blocks);
  assert.match(t, /^The UNI\/O bus (\/[^/]+\/ )?is an asynchronous serial bus created by Microchip Technology/);
  assert.match(t, /\n\n## Interface\n\n/);
  assert.match(t, /\n\n### Bit encoding\n\n/);
  assert.match(t, /\n\n#### Acknowledge sequence\n\n/);
});

test('references, external links, navboxes, scripts, styles and edit marks are gone', () => {
  for (const f of ['UNI_O.html', 'Kiwix.html', 'Bit_banging.html', 'Zim.html']) {
    const t = text(f);
    assert.doesNotMatch(t, /cite_note|\[\d+\]/, f);
    assert.doesNotMatch(t, /^#+ (References|External links|Notes)$/m, f);
    assert.doesNotMatch(t, /<[a-z]|mw-parser-output|@media|\{\s*margin|function\s*\(/i, f);
    assert.doesNotMatch(t, /This article is issued from/, f);
    assert.doesNotMatch(t, /\[edit\]/, f);
  }
  assert.doesNotMatch(text('UNI_O.html'), /Microchip Technology\s*\n.*Categories/);
});

test('navigation boxes at the end of an article are dropped', () => {
  const t = text('Kiwix.html');
  assert.doesNotMatch(t, /List of Wikipedia mobile apps|Wiki rabbit hole|Wikipedia in India/);
});

test('infobox becomes label: value lines', () => {
  const t = text('Kiwix.html');
  assert.match(t, /^Infobox:\nKiwix\n/m);
  assert.match(t, /^Written in: C\+\+ \(desktop\), Kotlin \(Android\)/m);
  assert.match(t, /^License: GPLv3$/m);
  assert.match(t, /^Developers: Emmanuel Engelhart Renaud Gaudin$/m);
});

test('data tables stay as rows with | between cells', () => {
  const t = text('UNI_O.html');
  assert.match(t, /^Family Code \| Description$/m);
  assert.match(t, /^′1010′ \| EEPROMs$/m);
});

test('lists keep one item per line', () => {
  const t = text('Zim.html');
  assert.match(t, /## Business\n\n- Air Zim, the national airline of Zimbabwe\n- Zim dollar, shortened form for the Zimbabwean dollar\n- ZIM \(shipping company\), Israel/);
  assert.doesNotMatch(t, /Look up zim or Zim in Wiktionary/);
});

test('preformatted code keeps its lines', () => {
  const t = text('Bit_banging.html');
  assert.match(t, /output_low\(SD_CLK\);\n\s+delay\(\);\n\s+output_high\(SD_CLK\);/);
});

test('empty headings are not left behind', () => {
  const blocks = cleanArticle('<title>T</title><h1>T</h1><p>a</p><h2>Empty</h2><h2>Full</h2><p>b</p><h2>References</h2><ol class="references"><li>x</li></ol><h2>Last</h2>').blocks;
  assert.deepEqual(blocks, ['a', '## Full', 'b']);
});

test('math keeps its alt text, scripts and styles vanish, entities are decoded', () => {
  const c = cleanArticle('<html><head><title>X &amp; Y</title><style>p{color:red}</style></head><body><script>var a="<p>no</p>";</script><p>Area is <math alttext="{\\displaystyle \\pi r^{2}}"><mrow>junk</mrow></math> &ndash; &#8212; &#x41;&nbsp;B</p></body></html>');
  assert.equal(c.title, 'X & Y');
  assert.deepEqual(c.blocks, ['Area is \\pi r^{2} – — A B']);
});

test('decodeEntities leaves unknown names alone', () => {
  assert.equal(decodeEntities('a&nbsp;b &foo; &#xZZ; &lt;'), 'a b &foo; &#xZZ; <');
});

test('fit cuts at a paragraph boundary and says how much there is', () => {
  const blocks = ['## A', 'one one one', 'two two two', '## B', 'three three three'];
  const all = fit(blocks, 1000);
  assert.equal(all.cut, false);
  assert.equal(all.text, joinBlocks(blocks));
  const cut = fit(blocks, 29);
  assert.equal(cut.cut, true);
  assert.equal(cut.text, '## A\n\none one one');
  assert.equal(cut.totalChars, joinBlocks(blocks).length);
  const noDangling = fit(['p1', '## Head', 'long long long long'], 12);
  assert.equal(noDangling.text, 'p1');
});

test('fit shortens one huge paragraph at a sentence', () => {
  const r = fit(['Alpha beta. Gamma delta epsilon zeta eta theta iota kappa.'], 40);
  assert.equal(r.cut, true);
  assert.ok(r.text.length <= 40);
  assert.ok(r.text.startsWith('Alpha beta.'));
});

test('real article, cut to 2000 characters', () => {
  const c = cleanArticle(fixture('UNI_O.html'));
  const r = fit(c.blocks, 2000);
  assert.ok(r.cut && r.text.length <= 2000 && r.text.length > 1000);
  assert.ok(!/\n\n#+ [^\n]*$/.test(r.text), 'does not end on a heading');
});
