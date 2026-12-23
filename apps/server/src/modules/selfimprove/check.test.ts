import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { areaOf, linkDeps, moduleDirs, outsideOwnFolders, testAreas, testCounts, tscErrors, unlinkInside } from './check.ts';
import { parseIdeas } from './prompts.ts';
import { tempDir } from '../../testing/temp.ts';

test('changed files map to the folders whose tests cover them', () => {
  assert.equal(areaOf('modules/hello/index.ts'), 'modules/hello');
  assert.equal(areaOf('apps/server/src/modules/todos/time.ts'), 'apps/server/src/modules/todos');
  assert.equal(areaOf('apps/web/src/panels/disks/index.tsx'), 'apps/web/src/panels/disks');
  assert.equal(areaOf('apps/server/src/kernel/store.ts'), 'all');
  assert.equal(areaOf('packages/protocol/src/index.ts'), 'all');
  assert.equal(areaOf('apps/web/src/ui/format.ts'), 'apps/web/src/ui');
  assert.equal(areaOf('docs/MODULES.md'), null);
  assert.deepEqual(testAreas(['modules/hello/index.ts', 'modules/hello/hello.test.ts', 'docs/x.md']), ['modules/hello']);
  assert.deepEqual(testAreas(['modules/hello/index.ts', 'packages/protocol/src/index.ts']), ['apps/server/src', 'apps/web/src', 'modules']);
  assert.deepEqual(moduleDirs(['modules/hello/index.ts', 'modules/hello/x.ts', 'apps/server/src/modules/todos/index.ts', 'apps/web/src/panels/a/index.tsx']), ['apps/server/src/modules/todos', 'modules/hello']);
  assert.deepEqual(outsideOwnFolders(['modules/hello/index.ts', 'apps/web/src/panels/hello/index.tsx', 'apps/server/src/kernel/store.ts', 'package.json']), ['apps/server/src/kernel/store.ts', 'package.json']);
});

test('tsc and node --test output are summarised', () => {
  const out = [
    'modules/hello/index.ts(4,7): error TS2322: Type \'string\' is not assignable to type \'number\'.',
    'modules/hello/index.ts(9,1): error TS2304: Cannot find name \'x\'.',
    'apps/server/src/kernel/store.ts(1,1): error TS1005: \';\' expected.',
    'error TS5083: Cannot read file \'tsconfig.json\'.',
  ].join('\n');
  assert.deepEqual(tscErrors(out), { count: 4, files: ['modules/hello/index.ts', 'apps/server/src/kernel/store.ts'] });
  assert.deepEqual(tscErrors(''), { count: 0, files: [] });
  assert.deepEqual(testCounts('ℹ tests 5\nℹ suites 0\nℹ pass 4\nℹ fail 1\n'), { tests: 5, pass: 4, fail: 1 });
  assert.deepEqual(testCounts('# tests 2\n# pass 2\n# fail 0\n'), { tests: 2, pass: 2, fail: 0 });
  assert.equal(testCounts('nothing'), null);
});

test('dependencies are linked next to the worktree and inside it only for the workspace packages; unlinking never touches targets', () => {
  const root = tempDir('atlas-links-');
  try {
    // a main checkout with installed dependencies and a workspace package linked by npm
    const main = join(root, 'main');
    mkdirSync(join(main, 'node_modules', 'typescript'), { recursive: true });
    writeFileSync(join(main, 'node_modules', 'typescript', 'package.json'), '{"name":"typescript"}');
    mkdirSync(join(main, 'packages', 'protocol'), { recursive: true });
    writeFileSync(join(main, 'packages', 'protocol', 'package.json'), '{"name":"@atlas/protocol","main":"main"}');
    mkdirSync(join(main, 'node_modules', '@atlas'), { recursive: true });
    linkDir(join(main, 'packages', 'protocol'), join(main, 'node_modules', '@atlas', 'protocol'));
    // a worktree somewhere else, with its own copy of the package
    const wt = join(root, 'data', 'worktrees', 'atlas-m-1');
    mkdirSync(join(wt, 'packages', 'protocol'), { recursive: true });
    writeFileSync(join(wt, 'packages', 'protocol', 'package.json'), '{"name":"@atlas/protocol","main":"worktree"}');

    const l = linkDeps(wt, join(main, 'node_modules'));
    assert.equal(l.parent, join(root, 'data', 'worktrees', 'node_modules'));
    assert.ok(lstatSync(l.parent!).isSymbolicLink());
    assert.ok(existsSync(join(l.parent!, 'typescript', 'package.json')));
    assert.ok(!existsSync(join(wt, 'node_modules', 'typescript')), 'nothing but @atlas inside the worktree');
    assert.match(readFileSync(join(wt, 'node_modules', '@atlas', 'protocol', 'package.json'), 'utf8'), /worktree/);

    // a second call changes nothing
    const again = linkDeps(wt, join(main, 'node_modules'));
    assert.equal(again.parent, l.parent);

    assert.ok(unlinkInside(wt));
    assert.ok(!existsSync(join(wt, 'node_modules')));
    assert.ok(existsSync(join(wt, 'packages', 'protocol', 'package.json')), 'the target inside the worktree is untouched');
    assert.ok(existsSync(join(main, 'node_modules', 'typescript', 'package.json')), 'the main dependencies are untouched');

    // when a parent folder already has the right node_modules, no link is made
    const inside = join(main, 'data', 'worktrees', 'atlas-m-2');
    mkdirSync(join(inside, 'packages', 'protocol'), { recursive: true });
    assert.equal(linkDeps(inside, join(main, 'node_modules')).parent, undefined);
    unlinkInside(inside);
  } finally {
    rmLinksThenTree(root);
  }
});

test('ideas from the model are filtered: small, concrete, new', () => {
  const raw = 'Sure! {"ideas":[' +
    '{"title":"Add a panel that lists failed agent runs","why":"Failures get lost.","change":"A dock panel apps/web/src/panels/failures that lists sessions in state failed with their last error.","kind":"panel","size":"small"},' +
    '{"title":"Rewrite everything","why":"","change":"Rewrite the whole server in Rust for speed and safety reasons.","kind":"improvement","size":"large"},' +
    '{"title":"Improve","change":"make it better"},' +
    '{"title":"Add a hello module","why":"","change":"A module modules/hello with one action hello.say that greets.","kind":"module"},' +
    '{"title":"Add a panel that lists failed agent runs!","change":"Same idea again, written slightly differently by the model.","kind":"panel","size":"small"}' +
    ']} Hope this helps.';
  const ideas = parseIdeas(raw, ['Add a `hello` module']);
  assert.deepEqual(ideas.map((i) => i.title), ['Add a panel that lists failed agent runs']);
  assert.equal(ideas[0].kind, 'panel');
  assert.deepEqual(parseIdeas('not json', []), []);
  assert.deepEqual(parseIdeas(null, []), []);
  assert.equal(parseIdeas('{"ideas":[' + Array.from({ length: 6 }, (_, i) => `{"title":"Add small helper number ${i}","change":"A module modules/h${i} with one action that does one thing."}`).join(',') + ']}', []).length, 3);
});

// helpers: links are removed before the tree, so a test can never delete through one
function linkDir(target: string, at: string) {
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
}
function rmLinksThenTree(dir: string) {
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isSymbolicLink() || lstatSync(p).isSymbolicLink()) unlinkSync(p);
      else if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  rmSync(dir, { recursive: true, force: true });
}
