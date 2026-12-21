// The approved mock's estate as protocol data, so the shell can run without a server and the
// renderer can be tested: two machines, their drives and places, nine projects with their areas, agents,
// hosted apps, a local model, a knowledge source, memory, relations of every origin, and events to replay.
import type { AtlasEvent, Json, Relation, Thing } from '@atlas/protocol';

const NOW = Date.now();
const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
const SRC = 'fixture';

const things: Thing[] = [];
const add = (id: string, kind: string, name: string, parent: string | undefined, attrs: Record<string, Json>, extra: Partial<Thing> = {}) => {
  things.push({ id, kind, name, parent, attrs, source: SRC, updatedAt: NOW - 5 * MIN, ...extra });
};
/** recency 0..1 back to a time: the renderer reads recency with a 36 h time constant */
const ago = (act: number) => Math.round(NOW + Math.log(act) * 36 * HOUR);

// ── machines and drives ──
add('machine:workstation', 'machine', 'Workstation', undefined, { host: 'workstation', local: true, os: 'win32' }, { state: 'ok', summary: '16 cores · 96 GB' });
add('machine:homeserver', 'machine', 'Home server', undefined, { host: 'homeserver', local: false, os: 'linux' }, { state: 'ok', summary: 'up 30 d · 8 GB' });

add('drive:workstation-c', 'drive', 'System', 'machine:workstation', { mount: 'C:', label: 'System', fsType: 'NTFS', type: 'NVMe', usedGb: 1310, totalGb: 2000 });
add('drive:workstation-d', 'drive', 'Media', 'machine:workstation', { mount: 'D:', label: 'Media', fsType: 'NTFS', type: 'HDD', usedGb: 2710, totalGb: 4000 });
add('drive:workstation-e', 'drive', 'USB stick', 'machine:workstation', { mount: 'E:', label: 'USB stick', fsType: 'exFAT', type: 'removable', usedGb: 12, totalGb: 64 });
add('drive:homeserver-nas', 'drive', 'NAS share', 'machine:homeserver', { mount: '/mnt/nas', label: 'NAS share', fsType: 'cifs', type: 'network', usedGb: 3100, totalGb: 8000 });
add('drive:homeserver-root', 'drive', 'System', 'machine:homeserver', { mount: '/', label: 'System', fsType: 'ext4', type: 'eMMC', usedGb: 21, totalGb: 64 });

// ── places ──
add('place:development', 'place', 'Development', 'drive:workstation-c', { path: 'C:\\Users\\Owner\\Development', kind: 'projects', zone: 'work', sizeGb: 2.1, files: 4120 });
add('place:documents', 'place', 'Documents', 'drive:workstation-c', { path: 'C:\\Users\\Owner\\Documents', kind: 'files', zone: 'on request', sizeGb: 5.4, files: 3558 });
add('place:media', 'place', 'Media', 'drive:workstation-d', { path: 'D:\\Media', kind: 'files', zone: 'read only', sizeGb: 1716, files: 34166 });
add('place:nas-projects', 'place', 'projects', 'drive:homeserver-nas', { path: '/mnt/nas/projects', kind: 'projects', zone: 'work', sizeGb: 0.62, files: 1095 });

const folder = (place: string, root: string, name: string, sizeGb: number, files: number, last: number) =>
  add(`folder:${place}/${name}`, 'folder', name, `place:${place}`, { path: `${root}\\${name}`, sizeGb, files, lastActivity: NOW - last });
folder('documents', 'C:\\Users\\Owner\\Documents', 'Manuals', 3.1, 1212, 4 * DAY);
folder('documents', 'C:\\Users\\Owner\\Documents', 'Letters', 1.2, 1840, DAY);
folder('documents', 'C:\\Users\\Owner\\Documents', 'Courses', 0.88, 410, 21 * DAY);
folder('documents', 'C:\\Users\\Owner\\Documents', 'Maps', 0.24, 96, 60 * DAY);
folder('media', 'D:\\Media', 'Photos', 412, 21804, 2 * DAY);
folder('media', 'D:\\Media', 'Videos', 1180, 640, 21 * DAY);
folder('media', 'D:\\Media', 'Music', 86, 9412, 150 * DAY);
folder('media', 'D:\\Media', 'Renders', 38, 2310, 12 * MIN);

// ── projects and their areas ──
type AreaDef = [path: string, act: number, declared?: boolean];
interface ProjectDef {
  slug: string; name: string; place: string; root: string; mission: string; languages: string[]; branch: string;
  last: number; dirty: number; state?: Thing['state']; sessions: number; areas: AreaDef[];
}
const DEV = 'C:\\Users\\Owner\\Development', NAS = '/mnt/nas/projects';
const projects: ProjectDef[] = [
  { slug: 'weather-station', name: 'weather-station', place: 'development', root: DEV, branch: 'main', last: 40 * MIN, dirty: 0, sessions: 12,
    mission: 'Charts and forecasts from open weather data.', languages: ['Python', 'R'],
    areas: [['charts', 0.15], ['models', 0.4], ['sources', 0.6]] },
  { slug: 'robot-arm', name: 'robot-arm', place: 'development', root: DEV, branch: 'feat/motion-fc', last: MIN, dirty: 4, sessions: 41,
    mission: 'Control program of a small robot arm: motion bus, access lock, stored positions.', languages: ['C', 'CMake'],
    areas: [['src/bus', 0.95, true], ['src/lock', 0.7, true], ['src/store', 0.35, true], ['drivers', 0.4], ['setup', 0.55], ['tests', 0.8]] },
  { slug: 'sensor-board', name: 'sensor-board', place: 'development', root: DEV, branch: 'rev-c', last: 5 * MIN, dirty: 1, sessions: 19,
    mission: 'A board that reads the arm\'s sensors: layout, settings and driver.', languages: ['C', 'Markdown'],
    areas: [['layout', 0.35], ['settings', 0.8], ['driver', 0.5]] },
  { slug: 'recipe-book', name: 'recipe-book', place: 'development', root: DEV, branch: 'main', last: 15 * MIN, dirty: 2, sessions: 14,
    mission: 'Collects recipes, converts the units and makes printable pages.', languages: ['Python 3.12'],
    areas: [['import', 0.6], ['pages', 0.5], ['tests', 0.3]] },
  { slug: 'garden-planner', name: 'garden-planner', place: 'development', root: DEV, branch: 'main', last: 3 * DAY, dirty: 0, sessions: 4,
    mission: 'Plans beds and sowing times for a garden.', languages: ['TypeScript'],
    areas: [['beds', 0.3], ['seeds', 0.22], ['notes', 0.35]] },
  { slug: 'atlasos', name: 'AtlasOS', place: 'development', root: DEV, branch: 'main', last: 20e3, dirty: 9, sessions: 52, state: 'warn',
    mission: 'This control center: scans the places you register, detects projects, areas and relations, runs agents.', languages: ['TypeScript', 'Node'],
    areas: [['web/atlas', 0.95, true], ['web/core', 0.8, true], ['server/agents', 0.65, true], ['server/bus', 0.6, true], ['modules', 0.4], ['scanner', 0.5]] },
  { slug: 'city-library', name: 'city-library', place: 'development', root: DEV, branch: 'main', last: 2 * MIN, dirty: 3, sessions: 22, state: 'bad',
    mission: 'Loans, returns and reminders for a small library.', languages: ['TypeScript', 'SQLite'],
    areas: [['desk', 0.4], ['loans', 0.7], ['db', 0.45]] },
  { slug: 'puzzle-game', name: 'puzzle-game', place: 'nas-projects', root: NAS, branch: 'main', last: 200e3, dirty: 2, sessions: 27,
    mission: 'A puzzle game for the browser with a level editor.', languages: ['TypeScript', 'Python'],
    areas: [['game', 0.55], ['levels', 0.85], ['sounds', 0.3], ['server', 0.45], ['themes', 0.2]] },
  { slug: 'trip-planner', name: 'trip-planner', place: 'nas-projects', root: NAS, branch: 'main', last: 90 * MIN, dirty: 0, sessions: 11,
    mission: 'Plans trips: routes, places and maps.', languages: ['TypeScript'],
    areas: [['routes', 0.5], ['places', 0.35], ['maps', 0.25]] },
];
for (const p of projects) {
  const sep = p.root.includes('\\') ? '\\' : '/';
  const path = p.root + sep + p.slug;
  add(`project:${p.slug}`, 'project', p.name, `place:${p.place}`, {
    path, slug: p.slug, git: true, branch: p.branch, dirty: p.dirty, lastCommit: NOW - p.last - 10 * MIN, lastActivity: NOW - p.last,
    languages: p.languages, hasAtlas: p.areas.some((a) => a[2] === true), zone: 'work', sessions: p.sessions,
  }, { summary: p.mission, state: p.state ?? 'ok' });
  for (const [a, act, declared] of p.areas) {
    add(`area:${p.slug}/${a}`, 'area', a, `project:${p.slug}`, { path: path + sep + a.replace(/\//g, sep), files: Math.round(20 + act * 140), lastActivity: ago(act) }, { origin: declared ? 'declared' : 'found' });
  }
}

// the first lines of a file, as a file module may deliver them in attrs.head
const MOTION_HEAD = `/* Motion bus of robot-arm */
#include "motion.h"
#include "motion_cfg.h"
#include "bus.h"

/* the other side did not acknowledge in time */
static void ack_timeout(struct motion *m)
{
    if (++m->misses > MOTION_MAX_MISSES) {
        motion_stop(m, MOTION_ERR_NO_ACK);
        return;
    }
    timer_start(&m->ack, cfg_ack_ms());
}

int motion_on_reply(struct motion *m, const unsigned char *d)
{
    switch (d[0]) {
    case REPLY_GO:   return motion_send_next(m, d[1]);
    case REPLY_WAIT: timer_start(&m->ack, cfg_ack_ms());
                     return 0;
    default:         return motion_stop(m, MOTION_ERR_REPLY);
    }
}`;

// files in robot-arm/src/bus, so the area level has something to open
const CAN = DEV + '\\robot-arm\\src\\bus';
for (const [name, size, last] of [
  ['bus.c', 9.6e3, 10 * MIN], ['bus.h', 2.1e3, 9 * DAY], ['filter.c', 4.3e3, 12 * DAY], ['CMakeLists.txt', 310, 30 * DAY],
  ['motion_cfg.h', 1.4e3, 2 * HOUR], ['motion.c', 18e3, 2 * HOUR], ['motion.h', 3.1e3, 2 * HOUR],
] as [string, number, number][]) {
  add(`file:robot-arm/src/bus/${name}`, 'file', name, 'area:robot-arm/src/bus', { path: CAN + '\\' + name, size, modified: NOW - last, ...(name === 'motion.c' ? { lines: 542, head: MOTION_HEAD } : {}) });
}

// ── hosted apps, the local model, a knowledge source ──
add('app:atlasos', 'app', 'AtlasOS', 'project:atlasos', { url: 'http://workstation:4242', startable: false, gpu: false, health: 'up', startedAt: NOW - 6 * DAY }, { state: 'running', summary: 'this console · 11 modules' });
add('app:image-studio', 'app', 'Image Studio', 'machine:workstation', { url: 'http://workstation:9100', startable: true, gpu: true, health: 'unknown' }, { state: 'stopped', summary: 'GPU · Demo GPU' });
add('app:puzzle-game', 'app', 'Puzzle Game', 'project:puzzle-game', { url: 'http://homeserver:9200', startable: true, gpu: false, health: 'up', startedAt: NOW - 4 * DAY }, { state: 'running', summary: 'version 0.6 · 12 levels' });
add('app:trip-planner', 'app', 'Trip Planner', 'project:trip-planner', { url: 'http://homeserver:9300', startable: true, gpu: false, health: 'up', startedAt: NOW - 12 * DAY }, { state: 'running', summary: '34 places · 58 routes' });
add('model:demo-7b', 'model', 'Demo 7B', 'machine:workstation', { name: 'Demo 7B', loaded: true, vramGb: 5.4, contextTokens: 32768, tokensPerSec: 48, baseUrl: 'http://127.0.0.1:9931/v1' }, { state: 'running', summary: 'llama.cpp · Q4_K_M' });
add('knowledge:wikipedia-en', 'knowledge', 'Wikipedia', 'machine:workstation', { path: 'D:\\Library\\wikipedia_en_all_nopic.zim', sizeGb: 48, title: 'Wikipedia (English, no pictures)', articles: 6900000 }, { state: 'ok' });

// ── agents ──
const agent = (id: string, project: string, provider: string, state: Thing['state'], area: string, age: number, summary: string, model?: string) =>
  add(`agent:${id}`, 'agent', id, `project:${project}`, {
    session: 's-' + id, provider, controllable: true, state: state ?? 'running', model: model ?? (provider === 'claude' ? 'claude-opus-5-5' : provider === 'codex' ? 'gpt-5.3-codex' : 'Demo 7B'),
    startedAt: NOW - age, area: `area:${project}/${area}`,
  }, { state, summary });
agent('arm-motion', 'robot-arm', 'claude', 'waiting', 'setup', 812e3, 'wants: make upload');
agent('sensor-setup', 'sensor-board', 'claude', 'idle', 'driver', 1900e3, 'standing by · run R-0412');
agent('lock-tests', 'robot-arm', 'codex', 'running', 'src/lock', 1430e3, 'Unit tests for the access lock');
agent('atlas-ui', 'atlasos', 'claude', 'running', 'web/atlas', 2650e3, 'Atlas: places and file-level zoom');
agent('bus-perf', 'atlasos', 'codex', 'running', 'server/bus', 960e3, 'Event bus backpressure at 2k events/s');
agent('unit-convert', 'recipe-book', 'local', 'running', 'import', 1210e3, 'Convert cups and spoons to grams');
agent('loan-reminders', 'city-library', 'codex', 'running', 'loans', 380e3, 'Reminders for books that are late');
agent('level-diff', 'puzzle-game', 'claude', 'running', 'levels', 1780e3, 'Compare two versions of a level');

// ── memory: orientation entries, a few per project, two for the machine ──
const memo = (id: string, parent: string, text: string, status = 'active', layer = 'atlas') =>
  add(`memory:${id}`, 'memory', text.slice(0, 40), parent, { layer, text, status });
memo('owner-language', 'machine:workstation', 'The owner likes short answers.');
memo('owner-gpu', 'machine:workstation', 'The local model and Image Studio never run together.');
memo('robot-arm-hal', 'project:robot-arm', 'One loop per joint (ADR-004).');
memo('robot-arm-flash', 'project:robot-arm', 'No upload to the arm without the owner\'s approval.');
memo('robot-arm-dbc', 'project:robot-arm', 'Message names come from common/messages.csv, shared with sensor-board.');
memo('robot-arm-bench', 'project:robot-arm', 'Test arm #2 is on port arm2.', 'active', 'native');
memo('robot-arm-nvm', 'project:robot-arm', 'Positions are kept in a ring buffer (ADR-006).');
memo('sensor-board-chip', 'project:sensor-board', 'Two small chips instead of a large one.');
memo('sensor-board-int', 'project:sensor-board', 'The signal line is pin 4.', 'check');
memo('weather-crc', 'project:weather-station', 'Rain is given in mm per hour.');
memo('atlasos-canvas', 'project:atlasos', '2D canvas renderer, no WebGL dependency.');
memo('atlasos-detect', 'project:atlasos', 'Detect first; atlas.json only for pins and briefings.');
memo('atlasos-phone', 'project:atlasos', 'Must work on a phone.');
memo('recipe-grams', 'project:recipe-book', 'Cups are converted to grams.');
memo('library-rounding', 'project:city-library', 'Reminders go out on Mondays.', 'suggested');
memo('puzzle-game-upstream', 'project:puzzle-game', 'Levels are plain text files.');
memo('trip-planner-rules', 'project:trip-planner', 'Routes live in routes/*.ts, places in places.yaml.');
memo('garden-sleep', 'project:garden-planner', 'Beans go in after the last frost.', 'check');

// ── relations, every origin ──
const relations: Relation[] = [];
const rel = (id: string, from: string, to: string, kind: string, origin: Relation['origin'], label: string, evidence: string, status: Relation['status'] = 'active') =>
  relations.push({ id: `rel:${id}`, from, to, kind, origin, evidence, status, attrs: { label }, source: SRC });
rel('arm-sensor-handoff', 'project:sensor-board', 'project:robot-arm', 'handoff', 'observed', 'sensors ready · run R-0412', 'handoff in run R-0412 (sensor-setup → arm-motion)');
rel('setup-motion', 'agent:sensor-setup', 'agent:arm-motion', 'handoff', 'observed', 'sensor side is up', 'sensor-setup handed over: the sensors answer, the arm needs the acknowledge timeout');
rel('arm-sensor-names', 'project:robot-arm', 'project:sensor-board', 'memory', 'found', 'shared message names', 'both read common/messages.csv');
rel('board-pages', 'project:sensor-board', 'project:recipe-book', 'references', 'found', 'page layout', 'the notes use the page style of recipe-book');
rel('weather-arm', 'project:weather-station', 'project:robot-arm', 'memory', 'observed', 'time format', 'one session edited both · 3× this week');
rel('atlas-puzzle-game', 'project:atlasos', 'project:puzzle-game', 'references', 'declared', 'colours', 'pinned by the owner in atlas.json');
rel('housing-trip-planner', 'project:garden-planner', 'project:trip-planner', 'memory', 'suggested', 'calendar', 'local model: both define WEEK_START', 'pending');
rel('puzzle-game-trip-planner', 'project:puzzle-game', 'project:trip-planner', 'depends', 'found', 'shared maps', 'package.json depends on @demo/maps');
rel('puzzle-game-image-studio', 'project:puzzle-game', 'app:image-studio', 'uses', 'found', 'draws the tiles', 'server/queue.py posts to :9100');
rel('image-studio-renders', 'app:image-studio', 'folder:media/Renders', 'uses', 'found', 'writes output', 'output_directory = D:\\Media\\Renders');
rel('arm-tests-src', 'area:robot-arm/tests', 'area:robot-arm/src/bus', 'references', 'found', 'tests motion', 'tests/motion includes src/bus/motion.h');
for (const h of ['motion.h', 'motion_cfg.h', 'bus.h'])
  rel('motion-inc-' + h, 'file:robot-arm/src/bus/motion.c', 'file:robot-arm/src/bus/' + h, 'references', 'found', 'includes', '#include "' + h + '"');
rel('motion-files', 'file:robot-arm/src/bus/motion.c', 'file:robot-arm/src/bus/motion.h', 'cochange', 'observed', 'changes with', 'changed together in 9 of 11 commits');

// ── events to replay (ts spaced so a replay can use the differences) ──
let seq = 1;
const T0 = NOW + 2000;
const ev = (dt: number, type: string, thing: string, to?: string, text?: string, data?: Record<string, Json>): AtlasEvent =>
  ({ id: seq++, ts: T0 + dt, type, thing, to, text, data });
const events: AtlasEvent[] = [
  ev(0, 'agent.tool', 'agent:lock-tests', 'area:robot-arm/src/lock', 'edit lock_codes.c', { tool: 'edit', files: ['src/lock/lock_codes.c'], add: 31, del: 4 }),
  ev(1500, 'relation.found', 'project:robot-arm', 'project:sensor-board', 'shared message names'),
  ev(3000, 'agent.tool', 'agent:atlas-ui', 'area:atlasos/web/atlas', 'edit plots.ts', { tool: 'edit', files: ['web/atlas/plots.ts'], add: 120, del: 44 }),
  ev(4200, 'file.changed', 'file:robot-arm/src/bus/motion.c', undefined, 'motion.c changed', { path: CAN + '\\motion.c' }),
  ev(5500, 'agent.started', 'agent:short-route', 'project:trip-planner', 'short-route · trip-planner · Shortest route through five places'),
  ev(7000, 'core.action', 'project:atlasos', 'project:city-library', 'agent.dispatch codex → city-library'),
  ev(8500, 'agent.tool', 'agent:loan-reminders', 'area:city-library/loans', 'test loan.test.ts', { tool: 'test', files: ['loans/loan.test.ts'] }),
  ev(10000, 'memory.suggested', 'memory:library-rounding', 'project:city-library', 'Reminders go out on Mondays'),
  ev(11500, 'briefing.updated', 'project:robot-arm', undefined, 'todos updated by lock-tests'),
  ev(13000, 'app.started', 'app:image-studio', undefined, 'Image Studio running on workstation:9100'),
  ev(14500, 'agent.tool', 'agent:level-diff', 'area:puzzle-game/levels', 'edit LevelDiff.ts', { tool: 'edit', files: ['levels/LevelDiff.ts'], add: 44, del: 9 }),
  ev(16000, 'attention.added', 'agent:arm-motion', undefined, 'Approve make upload PORT=arm2'),
  ev(17500, 'sheet.published', 'project:puzzle-game', undefined, 'Level editor: block diagram'),
  ev(19000, 'agent.finished', 'agent:loan-reminders', undefined, 'loan-reminders finished · committed'),
];

/** the agent the replay starts (things the shell should add when that event arrives) */
const later: Thing[] = [{
  id: 'agent:short-route', kind: 'agent', name: 'short-route', parent: 'project:trip-planner', state: 'running', summary: 'Shortest route through five places',
  attrs: { session: 's-short-route', provider: 'claude', controllable: true, state: 'running', model: 'claude-opus-5-5', startedAt: T0 + 5500, area: 'area:trip-planner/routes' },
  source: SRC, updatedAt: T0 + 5500,
}];

export const fixture: { things: Thing[]; relations: Relation[]; events: AtlasEvent[]; later: Thing[] } = { things, relations, events, later };
