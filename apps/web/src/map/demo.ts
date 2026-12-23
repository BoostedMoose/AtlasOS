// A living estate without a server, for the test page (dev.html) and the app's ?fixture mode: the mock's estate
// (atlas/fixture.ts) plus what the server publishes for this map: every drive, pins, Atlas itself, subagents, and
// agents that say what they do with which file. `demoLife` lets the agents work; `demoList` answers for any folder.
import type { AtlasEvent, Json, Relation, Thing, Verb, Voice } from '@atlas/protocol';
import { fixture } from '../atlas/fixture.ts';
import { hashStr } from '../atlas/util.ts';

export interface DemoEntry { name: string; path: string; dir: boolean; size: number; modified: number }

const NOW = Date.now();
const DEV = 'C:\\Users\\Owner\\Development';
const NAS = '/mnt/nas/projects';

const thing = (id: string, kind: string, name: string, parent: string | undefined, attrs: Record<string, Json>, extra: Partial<Thing> = {}): Thing =>
  ({ id, kind, name, parent, attrs, source: 'fixture', updatedAt: NOW, ...extra });

const pathOf = new Map(fixture.things.map((t) => [t.id, String(t.attrs.path ?? '')]));
const join = (dir: string, name: string) => dir.replace(/[\\/]+$/, '') + (dir.includes('\\') || /^[a-z]:/i.test(dir) ? '\\' : '/') + name;

/** files the agents of the demo work on, below their project */
const WORK: Record<string, [dir: string, files: string[]][]> = {
  'arm-motion': [['setup', ['arm.yaml', 'arm.cmake']], ['src\\bus', ['motion.c', 'motion_cfg.h']]],
  'lock-tests': [['tests', ['test_lock.c', 'test_session.c']], ['src\\lock', ['lock_codes.c', 'lock.c']], ['src\\bus', ['motion.c']]],
  'atlas-ui': [['web\\atlas', ['index.ts', 'plots.ts', 'camera.ts', 'labels.ts']], ['web\\core', ['panel.tsx']]],
  'bus-perf': [['server\\bus', ['queue.ts', 'bus.ts', 'bus.test.ts']], ['web\\core', ['panel.tsx']]],
  'unit-convert': [['import', ['cups.py', 'spoons.py']], ['pages', ['bread.md']]],
  'loan-reminders': [['loans', ['export.ts', 'late.ts', 'loan.test.ts']], ['db', ['schema.sql']]],
  'level-diff': [['levels', ['LevelDiff.ts', 'layout.ts']], ['server', ['queue.py']]],
  'sensor-setup': [['driver', ['mcp251xfd.c']]],
};
const TOOLS: [tool: string, verb: Verb][] = [['Read', 'read'], ['Read', 'read'], ['Edit', 'edit'], ['Grep', 'search'], ['Edit', 'edit'], ['Bash', 'run'], ['Edit', 'edit'], ['WebSearch', 'web']];

function estate(): { things: Thing[]; relations: Relation[] } {
  const things = fixture.things.map((t): Thing => {
    if (t.kind !== 'agent') return t;
    const project = pathOf.get(t.parent ?? '') ?? '', work = WORK[t.name]?.[0];
    return { ...t, attrs: { ...t.attrs, cwd: project, startedBy: t.name === 'lock-tests' || t.name === 'loan-reminders' ? 'core' : 'owner', edits: hashStr(t.id) % 7, ...(work ? { file: join(join(project, project.includes('\\') ? work[0] : work[0].replace(/\\/g, '/')), work[1][0]) } : {}) } };
  });
  things.push(
    thing('drive:workstation-s', 'drive', 'Archive', 'machine:workstation', { mount: 'S:', label: 'Archive', fsType: 'NTFS', network: true, remote: '\\\\nas\\archive', usedGb: 5200, totalGb: 8000 }, { state: 'ok' }),
    thing('pin:development', 'pin', 'Development', 'drive:workstation-c', { path: DEV, target: 'place:development', order: 0 }),
    thing('pin:nas-projects', 'pin', 'projects', 'drive:homeserver-nas', { path: NAS, target: 'place:nas-projects', order: 1 }),
    thing('core:atlas', 'core', 'Atlas', 'machine:workstation', { provider: 'local', model: 'Demo 7B' }, { state: 'idle' }),
    thing('subagent:atlas-ui/1', 'subagent', 'Check label overlap', 'agent:atlas-ui', { session: 's-atlas-ui', cwd: `${DEV}\\atlasos` }, { state: 'running', summary: 'Grep labels' }),
    thing('subagent:atlas-ui/2', 'subagent', 'Measure frame times', 'agent:atlas-ui', { session: 's-atlas-ui', cwd: `${DEV}\\atlasos` }, { state: 'running', summary: 'Bash bench' }),
    thing('subagent:lock-tests/sub-1', 'subagent', 'Find every use of the counter', 'agent:lock-tests', { session: 's-lock-tests', cwd: `${DEV}\\robot-arm` }, { state: 'running', summary: 'Grep lock_attempts' }),
    thing('agent:temp-1', 'agent', 'Describe photo.png', undefined, { session: 's-temp-1', provider: 'claude', controllable: false, state: 'idle', startedAt: NOW - 700e3, cwd: 'D:\\Media\\Photos', startedBy: 'owner', edits: 0 }, { state: 'idle', summary: 'idle' }),
  );
  const rel = (from: string, to: string, kind: string, label: string): Relation => ({ id: `${kind}:${from}>${to}`, from, to, kind, origin: 'observed', status: 'active', attrs: { label }, source: 'fixture' });
  const relations = [
    ...fixture.relations,
    rel('core:atlas', 'agent:lock-tests', 'dispatched', 'sent by Atlas'), rel('core:atlas', 'agent:loan-reminders', 'dispatched', 'sent by Atlas'),
    rel('agent:atlas-ui', 'agent:bus-perf', 'continues', 'goes on from'),
  ];
  return { things, relations };
}
export const demoEstate = estate();

const WORDS = ['src', 'docs', 'assets', 'config', 'archive', 'exports', 'scripts', 'old', 'shared', 'media', 'notes', 'build'];
const FILES = ['README.md', 'index.ts', 'main.py', 'notes.txt', 'plan.pdf', 'photo.jpg', 'config.json', 'board.svg', 'style.css', 'data.csv', 'run.sh', 'driver.c', 'logo.svg', 'letter.docx'];
const ROOTS: Record<string, string[]> = {
  'c:': ['Program Files', 'Program Files (x86)', 'ProgramData', 'Users', 'Windows', 'Temp'],
  'c:/users': ['Owner', 'Public'],
  'c:/users/owner': ['Development', 'Documents', 'Downloads', 'Desktop', 'Pictures', '.ssh'],
  'd:': ['Media', 'Library', 'Models', 'Games', 'VMs'],
  'e:': ['photos', 'transfer'],
  's:': ['2024', '2025', '2026', 'images'],
  '/mnt/nas': ['projects', 'backup', 'media'],
  '': ['etc', 'home', 'mnt', 'opt', 'srv', 'usr', 'var'],
};
/** what lies in a folder: the known roots, the files the agents work on, and something made up but always the same */
export function demoList(path: string): DemoEntry[] {
  const key = path.replace(/\\/g, '/').replace(/\/+$/, ''), low = /^[a-z]:/i.test(key) ? key.toLowerCase() : key;
  const h = hashStr(low), out = new Map<string, boolean>();
  for (const n of ROOTS[low] ?? []) out.set(n, true);
  for (const t of fixture.things) {
    const p = String(t.attrs.path ?? '').replace(/\\/g, '/');
    if (p.toLowerCase().startsWith(key.toLowerCase() + '/')) { const rest = p.slice(key.length + 1).split('/'); out.set(rest[0], rest.length > 1 || t.kind !== 'file'); }
  }
  for (const [agent, dirs] of Object.entries(WORK)) {
    const root = (pathOf.get(fixture.things.find((t) => t.name === agent)?.parent ?? '') ?? '').replace(/\\/g, '/');
    for (const [dir, files] of dirs) {
      const full = root + '/' + dir.replace(/\\/g, '/');
      if (full.toLowerCase() === key.toLowerCase()) for (const f of files) out.set(f, false);
      else if (root && full.toLowerCase().startsWith(key.toLowerCase() + '/')) out.set(full.slice(key.length + 1).split('/')[0], true);
    }
  }
  if (!ROOTS[low]) {
    const n = h % 11 === 0 ? 70 : 2 + (h % 7);
    for (let i = 0; i < h % 4; i++) out.set(WORDS[(h + i * 5) % WORDS.length], true);
    for (let i = 0; i < n; i++) { const f = FILES[(h + i * 3) % FILES.length]; out.set(i < FILES.length ? f : f.replace('.', `-${i}.`), false); }
  }
  return [...out].map(([name, dir]) => ({ name, path: join(path, name), dir, size: dir ? 0 : 300 + (hashStr(low + name) % 90_000), modified: NOW - (hashStr(name + low) % 40) * 86400e3 }));
}

export interface DemoSink { event(e: AtlasEvent): void; put(t: Thing): void; remove(id: string): void; get(id: string): Thing | undefined; /** what an agent thinks or writes, as it comes */ voice?(v: Voice): void }

/** what the agents of the demo think and write between their tool calls */
const THOUGHTS = ['The counter is read in two places, but only one of them holds the lock. I should check who calls it first.', 'Before changing the layout I want to know how the labels are measured, otherwise the fix moves the problem.'];
const REPLIES = [
  'The queue drops a message when two writers arrive in the same tick. I am moving the check in front of the write and add a test that sends both at once.',
  'Found it: the conversion rounds twice. I keep the exact value until the page is drawn and round only there.\nNext I run the tests for the import.',
];

/** Lets the agents work: a tool call every `every` ms, now and then one that starts, waits, is sent or ends. Returns stop. */
export function demoLife(sink: DemoSink, every = 900): () => void {
  let id = 5_000_000, n = 0;
  const emit = (type: string, of: string, to?: string, text?: string, data?: Record<string, Json>) => sink.event({ id: ++id, ts: Date.now(), type, thing: of, to, text, data });
  const names = Object.keys(WORK).filter((x) => x !== 'sensor-setup');
  const turn = new Map<string, number>();
  /** somebody thinks or writes for a while: the words come a few at a time, and its tools rest meanwhile */
  const speaking = new Map<string, ReturnType<typeof setInterval>>();
  const speak = (thing: string, phase: Voice['phase'], text: string) => {
    let at = 0;
    const timer = setInterval(() => {
      at = Math.min(text.length, at + 14 + (hashStr(thing + at) % 16));
      sink.voice?.({ thing, phase, text: text.slice(Math.max(0, at - 280), at), n: at, ts: Date.now() });
      if (at >= text.length) { clearInterval(timer); setTimeout(() => speaking.delete(thing), 900); }
    }, 300);
    speaking.set(thing, timer);
  };
  const step = () => {
    n++;
    const name = names[(n * 5 + (n >> 3)) % names.length], a = sink.get(`agent:${name}`);
    if (!a || (a.state !== 'running' && a.state !== 'starting') || speaking.has(a.id)) return;
    if (sink.voice && (n + hashStr(name)) % 5 === 0) { const think = (n >> 2) % 2 === 0, of = think ? THOUGHTS : REPLIES; speak(a.id, think ? 'think' : 'write', of[n % of.length]); return; }
    const k = (turn.get(name) ?? 0) + 1;
    turn.set(name, k);
    const [tool, verb] = TOOLS[(k + hashStr(name)) % TOOLS.length], dirs = WORK[name], [dir, files] = dirs[(k >> 2) % dirs.length];
    const project = String(a.attrs.cwd), file = join(join(project, project.includes('\\') ? dir : dir.replace(/\\/g, '/')), files[k % files.length]);
    const onFile = verb === 'read' || verb === 'edit';
    const text = onFile ? `${tool} ${files[k % files.length]}` : tool;
    const add = verb === 'edit' ? 1 + (hashStr(name + k) % 60) : 0, del = verb === 'edit' ? hashStr(k + name) % 20 : 0;
    sink.put({ ...a, summary: text, updatedAt: Date.now(), attrs: { ...a.attrs, ...(onFile ? { file } : {}), edits: Number(a.attrs.edits ?? 0) + (verb === 'edit' ? 1 : 0) } });
    emit('agent.tool', a.id, a.parent, text, { session: String(a.attrs.session), tool, verb, files: onFile ? [file] : [], ...(verb === 'edit' ? { add, del } : {}) });
    if (verb === 'edit') emit('file.changed', a.parent!, undefined, '1 file changed', { count: 1, paths: [file] });
    if (name === 'atlas-ui') emit('agent.tool', a.id, a.parent, 'Grep labels', { session: 's-atlas-ui', tool: 'Grep', verb: 'search', files: [`${project}\\web\\atlas\\labels.ts`], sub: 'subagent:atlas-ui/1' });
    if (n % 24 === 9) {
      const g = sink.get('subagent:unit-convert/1');
      if (g) sink.remove(g.id);
      else sink.put(thing('subagent:unit-convert/1', 'subagent', 'Compare datasheets', 'agent:unit-convert', { session: 's-unit-convert', cwd: `${DEV}\\recipe-book` }, { state: 'running', summary: 'Read' }));
    }
    if (n % 40 === 15) {
      const later = fixture.later[0], there = sink.get(later.id);
      if (there) { sink.put({ ...there, state: 'idle', summary: 'done' }); emit('agent.finished', there.id, there.parent, `${there.name}: finished`); setTimeout(() => sink.remove(there.id), 4000); }
      else { sink.put({ ...later, attrs: { ...later.attrs, cwd: `${NAS}/trip-planner`, startedBy: 'core', edits: 0, startedAt: Date.now() } }); emit('agent.started', later.id, later.parent, `Claude: ${later.name}`, { by: 'core' }); }
    }
    if (n % 30 === 22) {
      const w = sink.get('agent:bus-perf');
      if (w) { const waits = w.state === 'waiting'; sink.put({ ...w, state: waits ? 'running' : 'waiting', summary: waits ? 'Bash npm test' : 'wants: npm run bench' }); if (!waits) emit('attention.added', w.id, undefined, 'Approve npm run bench'); }
    }
  };
  const timer = setInterval(step, every);
  return () => { clearInterval(timer); for (const t of speaking.values()) clearInterval(t); };
}
