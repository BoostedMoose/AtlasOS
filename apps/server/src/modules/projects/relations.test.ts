import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { category, extractIdentity, extractRefs, normalizeRemote } from './refs.ts';
import type { Ref } from './refs.ts';
import { appConfigRelations, cloneRelations, ownerOf, resolveRefs } from './relations.ts';
import type { KnownApp, KnownProject } from './relations.ts';
import { languages } from './walk.ts';
import { findProject, matchProject } from './match.ts';
import type { Candidate } from './match.ts';

const PLACE = resolve('/atlas-test/dev');
const at = (name: string) => join(PLACE, name);
const project = (name: string, extra: Partial<KnownProject> = {}): KnownProject => ({
  id: `project:${name}`, path: at(name), aliases: [], machine: 'ws', remotes: [], identity: { npm: [], python: [], cargo: [] }, ...extra,
});

const ARM = project('vinet-arm', { remotes: ['github.com/exampleowner/vinet-arm'] });
const HUB = project('vinet-hub', { remotes: ['github.com/exampleowner/vi-net-hub'] });
const BOX = project('box', { remotes: ['github.com/exampleowner/box-firmware-collection'], identity: { npm: [], python: ['box-tools'], cargo: [] } });
const WEB = project('web', { identity: { npm: ['@me/ui-kit'], python: [], cargo: [] } });
const CORE = project('core', { identity: { npm: [], python: [], cargo: ['core-lib'] } });
const ALL = [ARM, HUB, BOX, WEB, CORE];

const refs = (p: KnownProject, rel: string, text: string) => extractRefs(rel, p.path, text);
const rel = (p: KnownProject, files: Record<string, string>, apps: KnownApp[] = []) =>
  resolveRefs(p, Object.entries(files).flatMap(([f, t]) => refs(p, f, t)), ALL, apps, 'ws');

test('normalizeRemote handles ssh, https, shorthand and bare hosts', () => {
  assert.equal(normalizeRemote('git@github.com:ExampleOwner/kt-billing.git'), 'github.com/exampleowner/kt-billing');
  assert.equal(normalizeRemote('https://github.com/ExampleOwner/vi-net-hub'), 'github.com/exampleowner/vi-net-hub');
  assert.equal(normalizeRemote('https://user@gitlab.com/a/b.git/'), 'gitlab.com/a/b');
  assert.equal(normalizeRemote('ssh://git@host.example:2222/team/repo.git'), 'host.example/team/repo');
  assert.equal(normalizeRemote('github:me/thing'), 'github.com/me/thing');
  assert.equal(normalizeRemote('github.com/ExampleOwner/box-firmware-collection'), 'github.com/exampleowner/box-firmware-collection');
  assert.equal(normalizeRemote('../local-folder'), null);
});

test('category weighs build files over configs, code and docs; lock files are not read', () => {
  assert.equal(category('package.json'), 'build');
  assert.equal(category('kicad/fp-lib-table'), 'build');
  assert.equal(category('hw/board.kicad_sch'), 'build');
  assert.equal(category('requirements-dev.txt'), 'build');
  assert.equal(category('.vscode/settings.json'), 'config');
  assert.equal(category('src/main.c'), 'code');
  assert.equal(category('docs/notes.md'), 'doc');
  assert.equal(category('package-lock.json'), null);
  assert.equal(category('image.png'), null);
  assert.equal(category('src/relations.test.ts'), null, 'tests carry example paths');
  assert.equal(category('apps/web/src/shell/fixture.ts'), null);
  assert.equal(category('tests/fixtures/config.json'), null);
  assert.equal(category('tests/test_parser.py'), null);
  assert.equal(category('tests/helpers.py'), 'code');
  assert.equal(category('data/latest.json'), 'config');
});

test('a relative path in a document becomes a reference to the sibling project', () => {
  const r = rel(ARM, { 'CLAUDE.md': '| HUB | `../vinet-hub`, github.com/x | predecessor |\n| BOX | `../box` |' });
  assert.deepEqual(r.map((x) => [x.to, x.kind]), [['project:box', 'references'], ['project:vinet-hub', 'references']]);
  assert.match(r[1].evidence, /`\.\.\/vinet-hub` in CLAUDE\.md:1/);
});

test('paths inside the own project are not relations', () => {
  assert.deepEqual(rel(ARM, { 'docs/a.md': 'see [outline](../mmm/README.md) and ../docs/b.md' }), []);
});

test('a path in a doc below the root falls back to the project root when the file-relative one leads nowhere', () => {
  const r = rel(ARM, { 'docs/brief.md': 'The capture lives in `../box/captures`.' });
  // ../box from docs/ is vinet-arm/box (inside the project) → the reference stays inside, no relation
  assert.deepEqual(r, []);
  const r2 = rel(ARM, { 'docs/brief.md': 'The capture lives in `../../box/captures`.' });
  assert.deepEqual(r2.map((x) => x.to), ['project:box']);
});

test('repository URLs of another project are references; in build files they are dependencies', () => {
  const r = rel(ARM, { 'README.md': 'It succeeds the [Vi-Net HUB](https://github.com/ExampleOwner/vi-net-hub).' });
  assert.deepEqual(r.map((x) => [x.to, x.kind]), [['project:vinet-hub', 'references']]);
  const own = rel(ARM, { 'README.md': 'Clone https://github.com/ExampleOwner/vinet-arm.git' });
  assert.deepEqual(own, []);
  const cmake = rel(ARM, { 'CMakeLists.txt': 'FetchContent_Declare(box GIT_REPOSITORY https://github.com/ExampleOwner/box-firmware-collection.git)' });
  assert.deepEqual(cmake.map((x) => [x.to, x.kind]), [['project:box', 'depends']]);
});

test('git submodules point at the project with that remote', () => {
  const r = rel(ARM, { '.gitmodules': '[submodule "hat"]\n\tpath = ext/hat\n\turl = git@github.com:ExampleOwner/vi-net-hub.git\n' });
  assert.deepEqual(r.map((x) => [x.to, x.kind]), [['project:vinet-hub', 'submodule']]);
});

test('package.json: local file deps, workspace paths and package names of other projects', () => {
  const pkg = JSON.stringify({
    name: 'arm-tools',
    dependencies: { '@me/ui-kit': '^1.0.0', 'left-pad': '1.0.0', hat: 'file:../vinet-hub' },
    devDependencies: { box: 'github:ExampleOwner/box-firmware-collection' },
  }, null, 2);
  const r = rel(ARM, { 'package.json': pkg });
  assert.deepEqual(r.map((x) => [x.to, x.kind]), [['project:box', 'depends'], ['project:vinet-hub', 'depends'], ['project:web', 'depends']]);
  assert.deepEqual(extractIdentity('package.json', pkg), { npm: ['arm-tools'] });
});

test('python: requirements, pyproject dependencies and path dependencies', () => {
  const req = rel(ARM, { 'requirements.txt': '# tools\nnumpy>=1.0\nBOX_Tools==2.1\n-e ../vinet-hub\n' });
  assert.deepEqual(req.map((x) => [x.to, x.kind]), [['project:box', 'depends'], ['project:vinet-hub', 'depends']]);
  const py = '[project]\nname = "arm"\ndependencies = [\n  "requests",\n  "box-tools>=0.3",\n]\n[tool.poetry.dependencies]\npython = "^3.11"\nhat = { path = "../vinet-hub", develop = true }\n';
  const r = rel(ARM, { 'pyproject.toml': py });
  assert.deepEqual(r.map((x) => [x.to, x.kind]), [['project:box', 'depends'], ['project:vinet-hub', 'depends']]);
  assert.deepEqual(extractIdentity('pyproject.toml', py), { python: ['arm'] });
});

test('Cargo, CMake, PlatformIO and KiCad references across project borders', () => {
  const cargo = rel(ARM, { 'fw/Cargo.toml': '[package]\nname = "fw"\n[dependencies]\ncore-lib = { version = "0.1" }\nhat = { path = "../../vinet-hub/sw" }\n' });
  assert.deepEqual(cargo.map((x) => [x.to, x.kind]), [['project:core', 'depends'], ['project:vinet-hub', 'depends']]);
  const cmake = rel(ARM, { 'CMakeLists.txt': 'add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../core/lib core)\ninclude_directories(../vinet-hub/include)' });
  assert.deepEqual(cmake.map((x) => [x.to, x.kind]), [['project:core', 'depends'], ['project:vinet-hub', 'depends']]);
  const pio = rel(ARM, { 'platformio.ini': '[env:esp32]\nlib_extra_dirs = ../core/libs\nlib_deps =\n  symlink://../vinet-hub/drivers\n' });
  assert.deepEqual(pio.map((x) => x.to), ['project:core', 'project:vinet-hub']);
  const kicad = rel(ARM, { 'kicad/fp-lib-table': '(fp_lib_table\n  (lib (name "hat")(type "KiCad")(uri "${KIPRJMOD}/../../vinet-hub/vinet-hub.pretty"))\n  (lib (name "own")(uri "${KIPRJMOD}/lib/own.pretty"))\n)' });
  assert.deepEqual(kicad.map((x) => [x.to, x.kind]), [['project:vinet-hub', 'depends']]);
});

test('includes and imports that cross borders are dependencies; other paths in code are references', () => {
  const r = rel(ARM, {
    'src/can.c': '#include "../../core/include/can.h"\n',
    'src/app.ts': "import { Button } from '../../web/src/button';\n",
    'scripts/run.py': "DATA = '../../box/db/frames.json'\n",
  });
  assert.deepEqual(r.map((x) => [x.to, x.kind]), [['project:box', 'references'], ['project:core', 'depends'], ['project:web', 'depends']]);
});

test('absolute paths into another project count, also with escaped backslashes', () => {
  if (process.platform !== 'win32') return;
  const hat = HUB.path.replace(/\\/g, '\\\\');
  const r = rel(ARM, { '.vscode/settings.json': `{ "lib": "${hat}\\\\vinet-hub.pretty" }` });
  assert.deepEqual(r.map((x) => x.to), ['project:vinet-hub']);
});

test('one relation per pair: the strongest kind wins and the evidence counts the rest', () => {
  const r = rel(ARM, {
    'README.md': 'see ../vinet-hub and ../vinet-hub/README.md',
    'kicad/sym-lib-table': '(lib (uri "${KIPRJMOD}/../../vinet-hub/sym"))',
  });
  assert.equal(r.length, 1);
  assert.equal(r[0].kind, 'depends');
  assert.deepEqual(r[0].attrs.kinds, { references: 2, depends: 1 });
});

test('project ↔ app through ports and URLs in configs and code', () => {
  const apps: KnownApp[] = [
    { thing: 'app:comfyui', port: 8188, host: '127.0.0.1' },
    { thing: 'app:atlas', port: 4780, host: 'localhost' },
    { thing: 'app:remote', port: 9000, host: 'devserver', machine: 'devserver' },
  ];
  const r = rel(WEB, {
    '.env': 'COMFY_URL=http://127.0.0.1:8188/prompt\n',
    'server.ts': 'const PORT = Number(process.env.PORT || 4780);\n',
    'config.yaml': 'remote: http://devserver:9000/api\n',
    'README.md': 'open http://localhost:4780',
  }, apps);
  assert.deepEqual(r.map((x) => [x.to, x.kind]), [['app:atlas', 'serves'], ['app:comfyui', 'uses'], ['app:remote', 'uses']]);
  assert.equal(r.find((x) => x.to === 'app:atlas')!.attrs.hits, 1, 'ports in documents are not counted');
});

test('apps whose settings name a working folder or project belong to that project', () => {
  const r = appConfigRelations(ALL, [{ thing: 'app:hatctl', cwd: join(HUB.path, 'software') }, { thing: 'app:x', project: 'web' }, { thing: 'app:y' }],
    (ref) => ALL.find((p) => p.id === `project:${ref}`)?.id);
  assert.deepEqual(r.map((x) => [x.from, x.to, x.kind]), [['project:vinet-hub', 'app:hatctl', 'serves'], ['project:web', 'app:x', 'serves']]);
});

test('the same repository on two machines is a clone; references prefer the clone on the same machine', () => {
  const remoteBox = project('devserver.box', { path: resolve('/mnt/p/box'), machine: 'devserver', remotes: BOX.remotes });
  const all = [...ALL, remoteBox];
  assert.deepEqual(cloneRelations(all).map((x) => [x.from, x.to, x.kind]), [['project:box', 'project:devserver.box', 'clone']]);
  const refsFound: Ref[] = refs(ARM, 'README.md', 'https://github.com/ExampleOwner/box-firmware-collection');
  assert.deepEqual(resolveRefs(ARM, refsFound, all, [], 'ws').map((x) => x.to), ['project:box']);
});

test('ownerOf picks the innermost project and understands the remote machine\'s own paths', () => {
  const remote = project('devserver.vi-net', { path: 'P:\\home\\owner\\Development\\vi-net', aliases: ['/home/owner/Development/vi-net'], machine: 'devserver' });
  assert.equal(ownerOf(join(HUB.path, 'a', 'b.c'), ALL)?.id, 'project:vinet-hub');
  assert.equal(ownerOf(PLACE, ALL), undefined);
  assert.equal(ownerOf('/home/owner/Development/vi-net/src/x.py', [remote])?.id, 'project:devserver.vi-net');
  assert.equal(ownerOf('/home/owner/Development/vi-net2/x', [remote]), undefined);
});

test('languages: share of code files, documents only when there is no code', () => {
  const files = (names: string[]) => names.map((rel) => ({ rel }));
  assert.deepEqual(languages(files(['a.py', 'b.py', 'c.py', 'd.ts', 'README.md', 'x.json'])), ['Python', 'TypeScript']);
  assert.deepEqual(languages(files(['b.kicad_sch', 'b.kicad_pcb', 'b.kicad_pro'])), ['KiCad']);
  assert.deepEqual(languages(files(['notes.md'])), ['Markdown']);
  assert.deepEqual(languages(files(['case.blend', 'case.stl', 'b.stl', 'c.stl'])), ['CAD', 'Blender']);
});

test('projects are found by forgiving names; ambiguity gives nothing; local wins over a remote clone', () => {
  const list: Candidate[] = [
    { id: 'project:vinet-arm', names: ['vinet-arm', 'vinet-arm', 'vinet-arm'], remote: false },
    { id: 'project:vinet-hub', names: ['vinet-hub', 'vinet-hub', 'vinet-hub'], remote: false },
    { id: 'project:kt-billing', names: ['kt-billing', 'kt-billing', 'KT Tracker'], remote: false },
    { id: 'project:box-firmware-collection', names: ['box-firmware-collection', 'box-firmware-collection', 'box-firmware-collection'], remote: false },
    { id: 'project:devserver.box-firmware-collection', names: ['devserver.box-firmware-collection', 'box-firmware-collection', 'box-firmware-collection'], remote: true },
    { id: 'project:devserver.comfyos', names: ['devserver.comfyos', 'comfyos', 'comfyos'], remote: true },
    { id: 'project:devserver.comfyos-v0292', names: ['devserver.comfyos-v0292', 'comfyos-v0292', 'comfyos-v0292'], remote: true },
  ];
  assert.equal(matchProject('ViNet ARM', list), 'project:vinet-arm');
  assert.equal(matchProject('vient-hub', list), 'project:vinet-hub');
  assert.equal(matchProject('kt', list), 'project:kt-billing');
  assert.equal(matchProject('vinet', list), undefined, 'two projects start with vinet');
  assert.equal(matchProject('box', list), 'project:box-firmware-collection');
  assert.equal(matchProject('devserver box', list), 'project:devserver.box-firmware-collection');
  assert.equal(matchProject('comfy', list), 'project:devserver.comfyos');
  assert.equal(matchProject('nothing', list), undefined);
});

test('a match says its tier, so a part of a name or a typo can be refused; aliases are names', () => {
  const list: Candidate[] = [
    { id: 'project:spatialos', names: ['spatialos', 'spatialos', 'spatialos', 'AtlasOS'], remote: false },
    { id: 'project:devserver.comfyos', names: ['devserver.comfyos', 'comfyos', 'comfyos'], remote: true },
    { id: 'project:vinet-arm', names: ['vinet-arm', 'vinet-arm', 'vinet-arm'], remote: false },
    { id: 'project:vinet-hub', names: ['vinet-hub', 'vinet-hub', 'vinet-hub'], remote: false },
  ];
  assert.deepEqual(findProject('Atlas OS', list), { id: 'project:spatialos', tier: 'exact', candidates: ['project:spatialos'] });
  assert.equal(findProject('spatial', list).tier, 'prefix');
  assert.deepEqual(findProject('fyos', list), { id: 'project:devserver.comfyos', tier: 'part', candidates: ['project:devserver.comfyos'] });
  assert.deepEqual(findProject('comfyox', list), { id: 'project:devserver.comfyos', tier: 'typo', candidates: ['project:devserver.comfyos'] });
  assert.deepEqual(findProject('vinet', list), { candidates: ['project:vinet-arm', 'project:vinet-hub'] }, 'ambiguous: no pick, both named');
  assert.deepEqual(findProject('nothing', list), { candidates: [] });
});
