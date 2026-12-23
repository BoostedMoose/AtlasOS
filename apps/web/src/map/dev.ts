// Test page of the map alone: /src/map/dev.html. Fed by the demo estate; the map is window.map.
//   ?still            the agents do not work: a picture that comes to rest
//   ?real             the owner's real estate (atlas/fixture-real.ts)
//   ?stress           60 agents and 3000 boxes, frame times in the title and the console
//   ?frame=390x844    draw into a box of that size
//   ?focus=<id>       start at a thing          ?insets=60,0,120,0   room for panels: top, right, bottom, left
//   ?layers=agents,links   only these layers    ?info                what the map reports, at the bottom
//   ?remember         keep the places of the boxes in this browser, as the app does
//   ?deaf             folders are never listed   ?unread         no folder can be read
import type { AtlasEvent, Json, Relation, Thing } from '@atlas/protocol';
import { realFixture } from '../atlas/fixture-real.ts';
import type { Layer, MapView } from './api.ts';
import { demoEstate, demoLife, demoList } from './demo.ts';
import type { Engine } from './engine.ts';
import { createMap } from './index.ts';
import { hashStr } from './theme.ts';

const q = new URLSearchParams(location.search);
const info = document.getElementById('info')!;
const frame = /^(\d+)x(\d+)$/.exec(q.get('frame') ?? '');
if (frame) document.getElementById('ground')!.style.cssText = `right:auto;bottom:auto;width:${frame[1]}px;height:${frame[2]}px`;

const map: MapView = createMap(document.getElementById('scene') as HTMLCanvasElement, { remember: q.has('remember') });
/** what the map reported, for scripts */
const log: [string, ...unknown[]][] = [];
Object.assign(window, { map, log });

const start = q.has('stress') ? stress() : q.has('real') ? real() : demoEstate;
const things = new Map(start.things.map((t) => [t.id, t]));
let relations: Relation[] = start.relations;
let due = 0;
const push = () => { if (!due) due = requestAnimationFrame(() => { due = 0; map.setData([...things.values()], relations); }); };
Object.assign(window, { things, push });

const say = (name: string, ...what: unknown[]) => { log.push([name, ...what]); if (q.has('info')) info.textContent = `${name} ${JSON.stringify(what)}`; };
map.on('select', (id) => say('select', id));
map.on('enter', (id) => say('enter', id));
map.on('trail', (c) => say('trail', c.map((x) => x.name).join(' / ')));
map.on('more', (id, path) => say('more', id, path));
map.on('open', (id) => say('open', id));
map.on('menu', (id, at) => say('menu', id, at));
map.on('follow', (id) => say('follow', id));
map.on('card', (open) => say('card', open));
map.on('need', (id, path, what) => {
  say('need', id, path, what);
  // as late as an answer from the server
  setTimeout(() => {
    if (what === 'folder') {
      const own = things.get(id);
      if (q.has('deaf')) return;
      if (q.has('unread')) { if (own) things.set(id, { ...own, attrs: { ...own.attrs, unread: 'access denied' } }); push(); return; }
      if (own) things.set(id, { ...own, attrs: { ...own.attrs, listed: true } });
      for (const e of demoList(path)) {
        const kid = `${e.dir ? 'folder' : 'file'}:${id}/${e.name}`;
        const attrs: Record<string, Json> = { path: e.path, modified: e.modified, ...(e.dir ? {} : { size: e.size }) };
        if (!things.has(kid)) things.set(kid, { id: kid, kind: e.dir ? 'folder' : 'file', name: e.name, parent: id, attrs, source: 'overlay', updatedAt: e.modified });
      }
    } else {
      const t = things.get(id);
      if (!t) return;
      const lines = Array.from({ length: 70 }, (_, i) => {
        const h = hashStr(id + i), w = ['ctx', 'timer', 'frame', 'return', 'const', 'buffer', 'state', 'if (ready)', 'length', 'next', '=>', '=='];
        return i === 0 ? `// ${t.name}` : h % 6 === 0 ? '' : '  '.repeat(h % 4) + Array.from({ length: 2 + (h % 6) }, (_, j) => w[(h + j * 7) % w.length]).join(' ') + ';';
      });
      things.set(id, { ...t, attrs: { ...t.attrs, ...(/\.(png|jpe?g|svg)$/i.test(path) ? { image: '/icon-512.png' } : { head: lines.join('\n') }) } });
    }
    push();
  }, 260);
});

const inset = (q.get('insets') ?? '').split(',').map(Number);
if (inset.length === 4 && inset.every(Number.isFinite)) map.setInsets({ top: inset[0], right: inset[1], bottom: inset[2], left: inset[3] });
const layers = q.get('layers')?.split(',');
if (layers) map.setLayers(Object.fromEntries((['projects', 'agents', 'apps', 'memory', 'links', 'files'] as Layer[]).map((l) => [l, layers.includes(l)])));
map.setData([...things.values()], relations);
const focus = q.get('focus');
if (focus) map.focus(focus);

if (!q.has('still')) {
  const sink = {
    event: (e: AtlasEvent) => map.pulse(e),
    voice: (v: Parameters<typeof map.say>[0]) => map.say(v),
    put: (t: Thing) => { things.set(t.id, t); push(); },
    remove: (id: string) => { things.delete(id); push(); },
    get: (id: string) => things.get(id),
  };
  if (q.has('stress')) busyAgents(sink.event); else if (!q.has('real')) demoLife(sink);
}
if (q.has('stress')) measure();

/** the real estate, its times moved so that the snapshot is now */
function real(): { things: Thing[]; relations: Relation[] } {
  const shift = Date.now() - realFixture.at;
  return {
    things: realFixture.things.map((t) => {
      const attrs = { ...t.attrs };
      for (const k of ['lastActivity', 'lastCommit', 'startedAt', 'modified']) if (typeof attrs[k] === 'number') attrs[k] = (attrs[k] as number) + shift;
      return { ...t, attrs, updatedAt: t.updatedAt + shift };
    }),
    relations: realFixture.relations,
  };
}

/** three machines, 60 projects, about 3000 boxes, 60 agents, 200 relations */
function stress(): { things: Thing[]; relations: Relation[] } {
  const out: Thing[] = [], rels: Relation[] = [], now = Date.now(), projects: string[] = [];
  const put = (id: string, kind: string, name: string, parent: string | undefined, attrs: Record<string, Json>, extra: Partial<Thing> = {}) => out.push({ id, kind, name, parent, attrs, source: 'stress', updatedAt: now, ...extra });
  ['workstation', 'homeserver', 'buildbox'].forEach((m, i) => {
    put(`machine:${m}`, 'machine', m, undefined, { host: m, local: i === 0 }, { state: 'ok' });
    for (const d of ['c', 'd']) put(`drive:${m}-${d}`, 'drive', d === 'c' ? 'System' : 'Data', `machine:${m}`, { mount: `/${m}/${d}`, usedGb: 700, totalGb: 2000 });
    const dev = `/${m}/c/dev`;
    put(`place:${m}`, 'place', 'dev', `drive:${m}-c`, { path: dev, kind: 'projects' });
    put(`pin:${m}`, 'pin', 'dev', `drive:${m}-c`, { path: dev, target: `place:${m}`, order: i });
    for (let p = 0; p < 20; p++) {
      const id = `project:${m}-${p}`, path = `${dev}/project-${p}`;
      projects.push(id);
      put(id, 'project', `project-${p}`, `place:${m}`, { path, git: true, lastActivity: now - (hashStr(id) % 200) * 3600e3 });
      for (let a = 0; a < 6; a++) {
        const area = `area:${m}-${p}/${a}`, at = `${path}/part-${a}`;
        put(area, 'area', `part-${a}`, id, { path: at, files: 8, lastActivity: now - (hashStr(area) % 200) * 3600e3 });
        for (let f = 0; f < 7; f++) put(`file:${area}/${f}`, 'file', `file-${f}.${['ts', 'c', 'md', 'json', 'png'][(a + f) % 5]}`, area, { path: `${at}/file-${f}`, size: 900 * (f + 1), modified: now - (hashStr(area + f) % 300) * 3600e3 });
      }
    }
  });
  for (let k = 0; k < 60; k++) {
    const p = projects[(k * 7) % projects.length], [, m, n] = /^project:(\w+)-(\d+)$/.exec(p)!;
    put(`agent:${k}`, 'agent', `agent-${k}`, p, { session: `s${k}`, provider: 'claude', startedAt: now - k * 9e4, cwd: `/${m}/c/dev/project-${n}`, file: `/${m}/c/dev/project-${n}/part-${k % 6}/file-${k % 7}`, edits: k % 9 }, { state: k % 11 === 0 ? 'waiting' : 'running', summary: 'Edit file' });
  }
  for (let k = 0; k < 200; k++) {
    const a = projects[hashStr('a' + k) % projects.length], b = projects[hashStr('b' + k) % projects.length];
    if (a !== b) rels.push({ id: `rel:${k}`, from: a, to: b, kind: ['references', 'depends', 'cochange'][k % 3], origin: 'found', status: 'active', source: 'stress' });
  }
  return { things: out, relations: rels };
}

function busyAgents(event: (e: AtlasEvent) => void) {
  let n = 0;
  setInterval(() => {
    const a = things.get(`agent:${n++ % 60}`)!, cwd = String(a.attrs.cwd), file = `${cwd}/part-${n % 6}/file-${n % 7}`, verb = (['read', 'edit', 'run'] as const)[n % 3];
    event({ id: n, ts: Date.now(), type: 'agent.tool', thing: a.id, to: a.parent, text: verb, data: { session: String(a.attrs.session), tool: verb, verb, files: [file] } });
  }, 60);
}

/** goes in and out all the time and says once a second what a frame costs */
function measure() {
  const e = map as Engine, stops = [null, 'project:workstation-3', 'machine:homeserver', 'area:homeserver-4/2', 'pin:workstation', 'project:buildbox-9'];
  let i = 0, frames = 0, at = performance.now();
  const fly = () => map.focus(stops[i++ % stops.length]);
  if (!q.has('still')) setInterval(fly, 1700);
  const tick = (now: number) => {
    frames++;
    if (now - at > 1000) {
      const ms = [...e.cost].sort((x, y) => x - y);
      const text = `${Math.round((frames * 1000) / (now - at))} fps · frame ${ms[ms.length >> 1]?.toFixed(1)} ms, p95 ${ms[Math.floor(ms.length * 0.95)]?.toFixed(1)} ms · ${things.size} things`;
      document.title = info.textContent = text;
      console.info(text);
      say('fps', text);
      frames = 0; at = now;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
