// Test page for the renderer: /src/atlas/dev.html. Mounts the map with the fixture (or a large synthetic
// estate) and empty panels where the shell's panels would float, so screenshots compare with the mock.
//   ?focus=<thing id>   start focused (instant)       ?layers=agents,links   isolate layers
//   ?replay             replay the fixture's events   ?scale                 40 projects, 300 areas, 30 agents
//   ?bare               no panels, no insets          ?stats                 frame times in the corner
//   ?frame=390x844      draw into a box of that size (headless browsers keep a minimum window width)
//   ?calm               no agents: an idle estate, which should stop drawing
//   ?bench              time the renderer's frames on this estate at each level, results in the info line
//   ?real               the owner's real estate (fixture-real.ts)   ?real=unscanned  with a project not yet scanned
//   ?probe              the renderer is window.R (camera and level for input tests)
//   ?hl=<thing id>      highlight a thing as a hovered sheet element would
//   ?deep               folders below areas and folder places are "listed" when opened (synthetic, as the shell
//                       does with file.list), opened files get first lines; the trail goes to the info line
//   ?deep&walk=N        … and go down N folder levels from the focus on its own, then open a file (&img: a picture)
//   ?probe&settle       step frames by hand (headless screenshots); &zoom: then zoom in on the opened page
import type { AtlasEvent, Relation, Thing } from '@atlas/protocol';
import type { Layer } from './api.ts';
import { fixture } from './fixture.ts';
import { realFixture } from './fixture-real.ts';
import { createAtlas } from './index.ts';
import { Overlay, type Entry } from './overlay.ts';
import { AtlasRenderer } from './render.ts';
import { hashStr } from './util.ts';

const q = new URLSearchParams(location.search);
const bare = q.has('bare');
if (bare) document.body.classList.add('bare');
const frame = /^(\d+)x(\d+)$/.exec(q.get('frame') ?? '');
if (frame) {
  document.getElementById('map')!.style.cssText = `right:auto;bottom:auto;width:${frame[1]}px;height:${frame[2]}px;overflow:hidden`;
  document.body.classList.add('framed');
}
const canvas = document.getElementById('scene') as HTMLCanvasElement;
const labels = document.getElementById('labels') as HTMLElement;
const info = document.getElementById('info')!;
addEventListener('error', (e) => { info.style.color = '#ec6a5e'; info.textContent = 'error: ' + e.message + ' ' + (e.error?.stack ?? '').split('\n').slice(0, 3).join(' | '); });
// ?probe: the renderer itself is reachable as window.R, so that input tests can read the camera and the level
let probe: AtlasRenderer | null = null;
const atlas = q.has('probe')
  ? (() => {
      const fns: Record<string, ((...a: never[]) => void)[]> = { select: [], zoom: [], need: [], trail: [], more: [] };
      const emit = (ev: string) => (...a: unknown[]) => fns[ev].forEach((f) => (f as (...b: unknown[]) => void)(...a));
      const r = (probe = new AtlasRenderer(canvas, labels, { select: emit('select'), zoom: emit('zoom'), need: emit('need'), trail: emit('trail'), more: emit('more') }));
      return {
        setData: (t: Thing[], rl: Relation[]) => r.setData(t, rl), pulse: (e: AtlasEvent) => r.pulse(e), focus: (id: string | null) => r.focus(id),
        highlight: (id: string | null) => r.highlight(id), setLayers: (l: Partial<Record<Layer, boolean>>) => r.setLayers(l),
        on: ((ev: string, fn: never) => { fns[ev]?.push(fn); if (ev === 'need') r.ask(); }) as ReturnType<typeof createAtlas>['on'],
        setInsets: (i: { top: number; right: number; bottom: number; left: number }) => r.setInsets(i), destroy: () => r.destroy(),
      };
    })()
  : createAtlas(canvas, labels, { remember: false });
(window as unknown as { atlas: typeof atlas; R: AtlasRenderer | null }).atlas = atlas;
(window as unknown as { R: AtlasRenderer | null }).R = probe;

let things: Thing[] = fixture.things.slice();
let relations: Relation[] = fixture.relations.slice();
if (q.has('scale')) ({ things, relations } = synthetic());
if (q.has('real')) ({ things, relations } = real(q.get('real') === 'unscanned'));
if (q.has('calm')) things = things.filter((t) => t.kind !== 'agent');
/** ?deep: what the shell would list with file.list, made up from the folder's id */
const deep = new Overlay();

function insets() {
  const w = frame ? +frame[1] : innerWidth, phone = w < 760;
  const left = document.getElementById('left')!, right = document.getElementById('right')!;
  if (bare) return atlas.setInsets({ top: 0, right: 0, bottom: 0, left: 0 });
  if (phone) {
    left.style.cssText = `left:0;width:${w}px;bottom:${frame ? innerHeight - +frame[2] : 0}px;height:150px;top:auto;border-radius:16px 16px 0 0`;
    right.style.display = 'none';
    atlas.setInsets({ top: 144, right: 0, bottom: 206, left: 0 });
  } else {
    left.style.cssText = 'left:16px;top:62px;bottom:16px;width:300px';
    right.style.cssText = 'right:16px;top:62px;bottom:16px;width:360px;display:block';
    atlas.setInsets({ top: 100, right: 388, bottom: 96, left: 328 });
  }
}
insets();
addEventListener('resize', insets);

atlas.setData(deep.merge(things), relations);
// ?probe: a data update as the app sends one every few seconds (every thing touched)
if (probe) (window as unknown as { touch: () => void }).touch = () => {
  things = things.map((t) => ({ ...t, updatedAt: t.updatedAt + 1 }));
  atlas.setData(deep.merge(things), relations);
};
const focus = q.get('focus');
if (focus) atlas.focus(focus);
const hl = q.get('hl');
if (hl) atlas.highlight(hl);
const layers = q.get('layers');
if (layers) setLayers(layers.split(',') as Layer[]);

atlas.on('select', (id) => {
  info.textContent = 'select ' + (id ?? 'null');
  atlas.focus(id);
});
atlas.on('zoom', (level, id) => { info.textContent = level + ' · ' + (id ?? 'estate'); });
if (q.has('deep')) {
  const WORDS = ['src', 'lib', 'docs', 'test', 'assets', 'core', 'util', 'api', 'ui', 'old', 'build', 'tools'];
  const EXT = ['.ts', '.md', '.json', '.c', '.h', '.png', '.txt'];
  let walk = Number(q.get('walk') ?? 0) || 0;
  atlas.on('need', (id, path, what) => {
    const h = hashStr(id), sep = path.includes('\\') ? '\\' : '/';
    if (what !== 'folder' && /\.png$/.test(path)) deep.patch(id, { image: '/icon-512.png' });
    else if (what !== 'folder') {
      const lines = Array.from({ length: 60 }, (_, i) => (i ? `  line ${i + 1} of ${path.split(sep).pop()} ` + '·'.repeat((hashStr(id + i) % 40) + 4) : `// ${path}`));
      deep.patch(id, { head: lines.join('\n') });
    } else {
      // a few folders and files; one folder in seven is large, so that the "+N" cell shows
      const n = h % 7 === 0 ? 90 : 3 + (h % 9), dirs = Math.min(n, 1 + (h % 4));
      const entries: Entry[] = Array.from({ length: n }, (_, i) => {
        const dir = i < dirs, name = dir ? WORDS[(h + i) % WORDS.length] + (i >= WORDS.length ? i : '') : `file${i}${EXT[(h + i) % EXT.length]}`;
        return { name, path: path + sep + name, dir, size: dir ? 0 : 200 + (hashStr(name + id) % 40000), modified: Date.now() - (hashStr(name) % 30) * 86400e3 };
      });
      deep.put(id, entries, Date.now(), { dirsOnly: things.find((t) => t.id === id)?.kind === 'place' });
    }
    // as late as an answer from the server
    setTimeout(() => atlas.setData(deep.merge(things), relations), 120);
    // ?walk=N: go down N levels on one's own, folder by folder, then into a file (for screenshots)
    if (walk > 0 && what === 'folder') {
      walk--;
      const kids = deep.all().filter((t) => t.parent === id);
      const want = q.has('img') ? /\.png$/ : /\.(ts|md|c)$/;
      const next = (walk > 0 ? kids.find((t) => t.kind === 'folder') : undefined) ?? kids.find((t) => t.kind === 'file' && want.test(t.name)) ?? kids[0];
      if (next) setTimeout(() => atlas.focus(next.id), 900);
    }
  });
  atlas.on('trail', (c) => { info.textContent = c.map((x) => x.name).join(' › '); });
  atlas.on('more', (id, path) => { info.textContent = `list ${id} from ${path ?? '?'}`; });
  // ?probe&settle: headless browsers draw few frames; step the renderer by hand so that a screenshot shows the
  // level the walk ended at (and ?zoom: zoomed in on the opened page)
  if (probe && q.has('settle')) {
    let zoomed = 0;
    setInterval(() => {
      for (let i = 0; i < 20; i++) probe!.frame(0.05);
      const st = probe!.state;
      if (q.has('zoom') && st.mode === 'file' && !st.flight && zoomed < 3) { zoomed++; probe!.zoomBy(st.phone ? 195 : 620, 300, 0.6); }
    }, 500);
  }
}

// layer buttons
const ALL: Layer[] = ['projects', 'agents', 'apps', 'memory', 'links', 'files'];
function setLayers(on: Layer[] | null) {
  atlas.setLayers(Object.fromEntries(ALL.map((l) => [l, !on || on.includes(l)])) as Record<Layer, boolean>);
  for (const b of document.querySelectorAll<HTMLButtonElement>('#tools button[data-l]')) b.classList.toggle('on', on ? on.join() === b.dataset.l : b.dataset.l === 'all');
}
const tools = document.getElementById('tools')!;
tools.innerHTML = ['all', ...ALL].map((l) => `<button data-l="${l}" class="${l === 'all' ? 'on' : ''}">${l[0].toUpperCase() + l.slice(1)}</button>`).join('') + '<button id="rp">Replay</button>';
tools.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  if (b.id === 'rp') return replay();
  setLayers(b.dataset.l === 'all' ? null : [b.dataset.l as Layer]);
});

// replay the fixture's events, applying the state changes they stand for
function replay() {
  const evs = fixture.events;
  const t0 = evs[0].ts;
  for (const e of evs) setTimeout(() => apply(e), e.ts - t0);
}
function apply(e: AtlasEvent) {
  const patch = (id: string, p: Partial<Thing>) => { things = things.map((t) => (t.id === id ? { ...t, ...p, updatedAt: Date.now() } : t)); };
  if (e.type === 'agent.started' && e.thing && !things.some((t) => t.id === e.thing)) {
    const t = fixture.later.find((x) => x.id === e.thing);
    if (t) things = [...things, { ...t, attrs: { ...t.attrs, startedAt: Date.now() } }];
  }
  if (e.type === 'app.started' && e.thing) patch(e.thing, { state: 'running' });
  if (e.type === 'app.stopped' && e.thing) patch(e.thing, { state: 'stopped' });
  if (e.type === 'agent.finished' && e.thing) things = things.filter((t) => t.id !== e.thing);
  atlas.setData(deep.merge(things), relations);
  atlas.pulse({ ...e, ts: Date.now() });
  info.textContent = e.type + ' · ' + (e.text ?? e.thing ?? '');
}
if (q.has('replay')) replay();

// frame timing, for the performance check
if (q.has('stats')) {
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;right:8px;bottom:8px;font:11px ui-monospace,monospace;color:#61d1c2;z-index:9';
  document.body.appendChild(el);
  let n = 0, t = performance.now(), worst = 0, last = t;
  const tick = (now: number) => {
    worst = Math.max(worst, now - last);
    last = now;
    n++;
    if (now - t > 1000) { el.textContent = `${n} fps · worst ${worst.toFixed(1)} ms · ${things.length} things · ${relations.length} relations`; n = 0; t = now; worst = 0; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/**
 * the owner's real estate, its times moved so that the snapshot is now. unscanned: as before the network share
 * was scanned, its busiest project unknown, so that agents point at a project the map does not know yet
 */
function real(unscanned: boolean): { things: Thing[]; relations: Relation[] } {
  const shift = Date.now() - realFixture.at;
  const TIMES = ['lastActivity', 'lastCommit', 'startedAt', 'modified'];
  let out = realFixture.things.map((t) => {
    const attrs = { ...t.attrs };
    for (const k of TIMES) if (typeof attrs[k] === 'number') attrs[k] = (attrs[k] as number) + shift;
    return { ...t, attrs, updatedAt: t.updatedAt + shift };
  });
  const gone = 'project:homeserver.puzzle-game';
  if (unscanned) out = out.filter((t) => t.kind === 'agent' || (t.id !== gone && t.parent !== gone));
  return { things: out, relations: realFixture.relations.slice() };
}

/** a large estate: 3 machines, 40 projects, 300 areas, 30 agents, ~300 relations */
function synthetic(): { things: Thing[]; relations: Relation[] } {
  const out: Thing[] = [];
  const rels: Relation[] = [];
  const now = Date.now();
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const T = (id: string, kind: string, name: string, parent: string | undefined, attrs: Thing['attrs'], extra: Partial<Thing> = {}) =>
    out.push({ id, kind, name, parent, attrs, source: 'synthetic', updatedAt: now, ...extra });
  const machines = ['workstation', 'homeserver', 'buildbox'];
  machines.forEach((m, i) => {
    T('machine:' + m, 'machine', m[0].toUpperCase() + m.slice(1), undefined, { host: m, local: i === 0 }, { state: 'ok' });
    T(`drive:${m}-a`, 'drive', 'System', 'machine:' + m, { mount: i ? '/' : 'C:', label: 'System', usedGb: 400 + i * 100, totalGb: 2000 });
    T(`place:${m}-dev`, 'place', 'Development', `drive:${m}-a`, { kind: 'projects', path: '/dev', sizeGb: 3 });
    if (i === 0) {
      T(`place:${m}-docs`, 'place', 'Documents', `drive:${m}-a`, { kind: 'files', sizeGb: 30 });
      for (let k = 0; k < 6; k++) T(`folder:${m}-docs/${k}`, 'folder', 'Folder ' + k, `place:${m}-docs`, { sizeGb: 1 + rnd() * 9, files: 100 });
    }
  });
  const counts = [20, 12, 8];
  const projects: string[] = [];
  const areasOf = new Map<string, string[]>();
  machines.forEach((m, i) => {
    for (let k = 0; k < counts[i]; k++) {
      const id = `project:${m}-p${k}`;
      projects.push(id);
      T(id, 'project', `${m.slice(0, 4)}-project-${k}`, `place:${m}-dev`, { lastActivity: now - rnd() * 5 * 86400e3 }, { state: rnd() < 0.1 ? 'warn' : 'ok' });
      const n = 3 + Math.floor(rnd() * 10);
      const ids: string[] = [];
      for (let a = 0; a < n; a++) {
        const aid = `area:${m}-p${k}/a${a}`;
        ids.push(aid);
        T(aid, 'area', 'src/mod' + a, id, { lastActivity: now - rnd() * 6 * 86400e3, files: 40 }, { origin: rnd() < 0.2 ? 'declared' : 'found' });
      }
      areasOf.set(id, ids);
      for (let j = 0; j < 3; j++) T(`memory:${m}-p${k}-${j}`, 'memory', 'note', id, { layer: 'atlas', text: 'note', status: 'active' });
    }
    T(`app:${m}`, 'app', 'App ' + m, `project:${m}-p0`, { url: `http://${m}:80${i}0` }, { state: 'running' });
  });
  let areaCount = 0;
  for (const l of areasOf.values()) areaCount += l.length;
  // trim or pad to ~300 areas is not needed for the check; report the number instead
  console.info('synthetic estate:', projects.length, 'projects,', areaCount, 'areas');
  for (let k = 0; k < 30; k++) {
    const p = projects[Math.floor(rnd() * projects.length)];
    const ar = areasOf.get(p)!;
    T(`agent:s${k}`, 'agent', 'agent-' + k, p, { provider: ['claude', 'codex', 'local'][k % 3], startedAt: now - rnd() * 3600e3, area: ar[Math.floor(rnd() * ar.length)] }, { state: k % 9 === 0 ? 'waiting' : 'running', summary: 'working on something' });
  }
  const kinds = ['references', 'depends', 'memory', 'handoff', 'cochange'];
  const origins: Relation['origin'][] = ['found', 'observed', 'suggested', 'declared'];
  for (let k = 0; k < 300; k++) {
    const a = projects[Math.floor(rnd() * projects.length)], b = projects[Math.floor(rnd() * projects.length)];
    if (a === b) continue;
    const origin = origins[Math.floor(rnd() * 4)];
    rels.push({ id: 'rel:s' + k, from: a, to: b, kind: kinds[k % 5], origin, status: origin === 'suggested' ? 'pending' : 'active', attrs: { label: 'link ' + k }, source: 'synthetic' });
  }
  return { things: out, relations: rels };
}

/** frame cost on this estate: a second renderer on a hidden canvas of the same size, stepped by hand */
function bench() {
  const box = document.createElement('div');
  box.style.cssText = `position:fixed;left:0;top:0;width:${canvas.clientWidth}px;height:${canvas.clientHeight}px;visibility:hidden`;
  const cv = document.createElement('canvas');
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
  const lb = document.createElement('div');
  box.append(cv, lb);
  document.body.appendChild(box);
  const r = new AtlasRenderer(cv, lb, { select: () => {}, zoom: () => {} });
  const phone = canvas.clientWidth < 760;
  r.setInsets(phone ? { top: 144, right: 0, bottom: 206, left: 0 } : { top: 100, right: 388, bottom: 96, left: 328 });
  r.setData(things, relations);
  const agent = things.find((t) => t.kind === 'agent')?.id ?? null;
  const project = things.find((t) => t.kind === 'project')?.id ?? null;
  const area = things.find((t) => t.kind === 'area')?.id ?? null;
  const out: string[] = [];
  for (const [name, id] of [['estate', null], ['project', project], ['area', area], ['agent', agent]] as [string, string | null][]) {
    r.focus(id);
    for (let i = 0; i < 90; i++) r.frame(1 / 60);
    const ts: number[] = [];
    for (let i = 0; i < 120; i++) { const t0 = performance.now(); r.frame(1 / 60); ts.push(performance.now() - t0); }
    ts.sort((a, b) => a - b);
    out.push(`${name} median ${ts[60].toFixed(2)} ms · p95 ${ts[114].toFixed(2)} ms`);
  }
  const t0 = performance.now();
  r.setData(things.map((t, i) => (i % 7 ? t : { ...t, updatedAt: t.updatedAt + 1 })), relations);
  out.push(`rebuild ${(performance.now() - t0).toFixed(1)} ms`);
  r.destroy();
  box.remove();
  info.style.cssText += ';white-space:pre;color:#61d1c2;display:block';
  info.textContent = `${things.length} things · ${relations.length} relations · ${canvas.clientWidth}×${canvas.clientHeight}\n` + out.join('\n');
}
if (q.has('bench')) setTimeout(bench, 300);
