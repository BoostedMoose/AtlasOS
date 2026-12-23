// Canned data for the development page: sheets as agents write them (raw, some with the small
// deviations models make, one broken), a briefing, and the things the refs resolve against.
import type { AtlasEvent, Json, Sheet, Thing } from '@atlas/protocol';
import type { Briefing, SheetSource } from './source.ts';

const NOW = Date.now();
const min = (m: number) => NOW - m * 60_000;
const P = 'project:robot-arm';
const ROOT = 'C:/Users/Owner/Development';

const thing = (id: string, kind: string, name: string, parent: string | undefined, attrs: Record<string, Json> = {}): Thing => ({ id, kind, name, parent, attrs, source: 'dev', updatedAt: NOW });

export const devThings: Thing[] = [
  thing('machine:workstation', 'machine', 'workstation', undefined, { local: true }),
  thing('place:development', 'place', 'Development', 'machine:workstation', { path: ROOT }),
  thing(P, 'project', 'robot-arm', 'place:development', { path: `${ROOT}/robot-arm`, slug: 'robot-arm' }),
  thing('project:sensor-board', 'project', 'sensor-board', 'place:development', { path: `${ROOT}/sensor-board`, slug: 'sensor-board' }),
  thing('project:atlasos', 'project', 'SpatialOS', 'place:development', { path: `${ROOT}/SpatialOS`, slug: 'atlasos' }),
  thing('project:city-library', 'project', 'city-library', 'place:development', { path: `${ROOT}/city-library`, slug: 'city-library' }),
  ...['src/bus', 'src/lock', 'src/store', 'drivers', 'setup', 'tests'].map((a) => thing(`area:robot-arm/${a.replace('/', '-')}`, 'area', a, P, { path: `${ROOT}/robot-arm/${a}` })),
  thing('agent:arm-motion', 'agent', 'arm-motion', P, { provider: 'claude' }),
  thing('agent:lock-tests', 'agent', 'lock-tests', P, { provider: 'codex' }),
];

type Raw = { id: string; template: string; title: string; thing: string; author: string; updatedAt: number; content: unknown; decision?: Sheet['decision'] };

const raw: Raw[] = [
  {
    id: 'motion-send-path', template: 'flowchart', title: 'Motion bus send path: where WAIT fits', thing: 'area:robot-arm/src-bus', author: 'arm-motion', updatedAt: min(21),
    content: {
      nodes: [
        { id: 'ready', label: 'Answer ready', kind: 'start', status: 'done', ref: 'src/lock' },
        { id: 'fits', label: 'Fits one frame?', kind: 'decision', status: 'done' },
        { id: 'sf', label: 'Send single frame', status: 'done', ref: 'src/bus/motion.c' },
        { id: 'ff', label: 'Send first frame, start T_ACK', status: 'done', ref: 'src/bus/motion.c' },
        { id: 'fc', label: 'Flow control?', kind: 'decision', status: 'done' },
        { id: 'cts', label: 'CTS: send a block of CFs', status: 'done', ref: 'src/bus/motion.c' },
        { id: 'wait', label: 'WAIT: restart T_ACK, count misses', status: 'now', note: 'arm-motion · now', ref: 'src/bus/motion.c' },
        { id: 'ovf', label: 'FULL: abort, tell lock', status: 'done', ref: 'src/lock' },
        { id: 'max', label: 'misses > max or T_ACK expired?', kind: 'decision', status: 'now' },
        { id: 'abort', label: 'Abort · ERR_misses_OVRN', kind: 'end', status: 'next' },
        { id: 'done', label: 'Transfer complete', kind: 'end', status: 'done' },
      ],
      edges: [
        { from: 'ready', to: 'fits' }, { from: 'fits', to: 'sf', label: 'yes' }, { from: 'fits', to: 'ff', label: 'no' }, { from: 'ff', to: 'fc' },
        { from: 'fc', to: 'cts', label: 'CTS' }, { from: 'fc', to: 'wait', label: 'WAIT' }, { from: 'fc', to: 'ovf', label: 'FULL' },
        { from: 'wait', to: 'max' }, { from: 'max', to: 'abort', label: 'yes' }, { from: 'max', to: 'fc', label: 'no' },
        { from: 'cts', to: 'done', label: 'last CF' }, { from: 'sf', to: 'done' },
      ],
    },
  },
  {
    id: 'nbs-timeout', template: 'decision', title: 'Where should the acknowledge timeout be configured?', thing: 'area:robot-arm/src-bus', author: 'arm-motion', updatedAt: min(7),
    content: {
      question: 'Where should the acknowledge timeout be configured?',
      context: 'R1 asks for a configurable T_ACK (today a fixed 1000 ms). The WAIT handling in motion.c is done either way; this only decides where the value lives. Run R-0412 is waiting on the bench flash, so there is time to choose.',
      options: [
        { id: 'A', title: 'build option', pros: ['No runtime cost, value fixed per build', 'Done in this run: one options.cmake symbol and a default'], cons: ['Changing it needs a rebuild and upload'], effort: 'S · ~20 min', refs: ['setup', 'src/bus/motion_cfg.h'] },
        { id: 'B', title: 'store parameter via a command', pros: ['Tunable on the bench without upload'], cons: ['Needs a new command and an store layout bump', 'Touches src/lock and src/store, more tests'], effort: 'M · ~2 h', refs: ['src/lock', 'src/store'] },
        { id: 'C', title: 'options.cmake default, store override', pros: ['Best of both for field and bench'], cons: ['Two sources of truth to test', 'Largest change; spills into the next run'], effort: 'M+ · ~3 h', refs: ['src/store', 'tests'] },
      ],
      recommend: 'A',
      why: 'Finish R-0412 with A now; I will add B as a todo once the bench run is green. Nothing in A blocks B later.',
    },
  },
  {
    id: 'components', template: 'block', title: 'robot-arm: components and connections', thing: P, author: 'lock-tests', updatedAt: min(64),
    content: {
      groups: [{ id: 'bench', label: 'Bench' }, { id: 'fw', label: 'Arm program · small kernel' }],
      blocks: [
        { id: 'sensors', label: 'sensor-board', detail: 'board · fast bus', group: 'bench', external: true, ref: 'project:sensor-board' },
        { id: 'tester', label: 'Bench tester', detail: 'python-can', group: 'bench', external: true },
        { id: 'drv', label: 'bus driver', detail: 'mcp2518fd.c', group: 'fw', ref: 'drivers' },
        { id: 'bus', label: 'can_bus', detail: 'filters · RX queue', group: 'fw', ref: 'src/bus' },
        { id: 'board', label: 'Board · setup', detail: 'arm.yaml', group: 'fw', ref: 'setup' },
        { id: 'motion', label: 'Motion bus', detail: 'motion.c', group: 'fw', now: true, ref: 'src/bus/motion.c' },
        { id: 'lock', label: 'Lock', detail: 'open close reset', group: 'fw', ref: 'src/lock' },
        { id: 'tests', label: 'Tests', detail: 'test · 47', group: 'fw', ref: 'tests' },
        { id: 'store', label: 'store', detail: 'position ring', group: 'fw', ref: 'src/store' },
      ],
      links: [
        { from: 'tester', to: 'sensors', label: 'cable' }, { from: 'sensors', to: 'drv', label: 'fast bus' }, { from: 'board', to: 'drv', label: 'pins' },
        { from: 'drv', to: 'bus', label: 'frames' }, { from: 'bus', to: 'motion', label: 'messages' }, { from: 'motion', to: 'lock', label: 'payload' },
        { from: 'lock', to: 'store', label: 'positions' }, { from: 'tests', to: 'motion', label: 'test_ack.c' },
      ],
    },
  },
  {
    id: 'organised', template: 'structure', title: 'How robot-arm is organised', thing: P, author: 'atlas', updatedAt: min(4),
    content: {
      root: 'robot-arm',
      items: [
        { path: 'src/bus/', note: 'bus access and the Motion bus transport', size: 1840 },
        { path: 'src/bus/motion.c', note: 'segmentation, flow control, T_ACK / T_NEXT timers', size: 1120 },
        { path: 'src/bus/bus.c', note: 'filters and the RX queue', size: 420 },
        { path: 'src/bus/motion_cfg.h', note: 'timeouts and block sizes', size: 96 },
        { path: 'src/lock/', note: 'diagnostic services open close reset', size: 1310 },
        { path: 'src/store/', note: 'position ring buffer in flash', size: 610 },
        { path: 'drivers/mcp2518fd/', note: 'MCP2518FD SPI driver', size: 980 },
        { path: 'boards/robot_arm/', note: 'board definition and device tree', size: 240 },
        { path: 'tests/', note: 'test suites: motion, lock, store', size: 2210 },
        { path: 'tests/motion/test_ack.c', note: 'flow-control timeout cases (+88)', size: 530 },
        { path: 'package.yml', note: 'package manifest' },
        { path: 'CMakeLists.txt', note: 'build entry' },
      ],
    },
  },
  {
    id: 'last-14-days', template: 'chart', title: 'Last 14 days: tests, flash and coverage', thing: P, author: 'atlas digest', updatedAt: min(15),
    content: {
      charts: [
        { type: 'line', title: 'Tests passing', x: ['8 Dec', '9 Dec', '10 Dec', '11 Dec', '12 Dec', '13 Dec', '14 Dec', '15 Dec', '16 Dec', '17 Dec', '18 Dec', '19 Dec', '20 Dec', '21 Dec'], series: [{ name: 'tests', values: [38, 38, 40, 41, 41, 41, 43, 43, 44, 44, 45, 46, 47, 47] }] },
        { type: 'line', title: 'Flash used and coverage', unit: '%', x: ['8 Dec', '9 Dec', '10 Dec', '11 Dec', '12 Dec', '13 Dec', '14 Dec', '15 Dec', '16 Dec', '17 Dec', '18 Dec', '19 Dec', '20 Dec', '21 Dec'], series: [{ name: 'flash', values: ['34', '34', '35', '35', '36', '36', '37', '37', '38', '38', '39', '39', '40', '40'] }, { name: 'coverage', values: [64, 64, 65, 66, 66, 67, 67, 68, 69, 69, 70, 70, 71, 71] }] },
      ],
    },
  },
  {
    id: 'agent-turns', template: 'chart', title: 'Agent turns per day by provider', thing: P, author: 'atlas digest', updatedAt: min(30),
    content: { type: 'stacked', x: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], series: [{ name: 'claude', values: [42, 61, 38, 75, 52, 12, 30] }, { name: 'codex', values: [18, 22, 30, 26, 41, 6, 14] }, { name: 'local', values: [9, 12, 15, 11, 20, 24, 18] }] },
  },
  {
    id: 'bench-notes', template: 'notes', title: 'Bench notes · ARM #2', thing: 'area:robot-arm/boards', author: 'sensor-setup', updatedAt: min(126),
    content: '## Setup\n\nArm #2 sits on the bench bus with the [sensor board](ref:project:sensor-board) as the tester. Termination is on the board side only.\n\n- [x] Flash ARM #2 with `make upload`\n- [x] can0 up at 500k / 2M on the Pi\n- [ ] Run the WAIT soak (`tests/motion/test_ack.c`)\n- [ ] Record T_ACK timing on the scope\n\n> [!WARNING]\n> Power the board from the bench supply, not USB: the transceiver browns out during long CF bursts.\n\n## Open questions\n\nDo we see misses counts above 3 on the real bus? If yes, `N_missesmax = 8` may be too tight. See `boards/robot_arm/arm.yaml` for the bit timing.',
  },
  {
    id: 'road-to-04', template: 'timeline', title: 'Road to v0.4', thing: P, author: 'arm-motion', updatedAt: min(180),
    content: {
      milestones: [
        { title: 'Motion bus single frames', when: 'Nov', status: 'done', ref: 'src/bus' },
        { title: 'lock open / close', when: 'early Dec', status: 'done', ref: 'src/lock' },
        { title: 'Flow control + T_ACK', when: 'this week', status: 'in progress', ref: 'src/bus/motion.c' },
        { title: '0x27 AES-CMAC', when: 'Jan', status: 'planned', ref: 'src/lock' },
        { title: 'position wear levelling', when: 'Jan', ref: 'src/store' },
        { title: '48 h bench soak', when: 'Feb', ref: 'tests' },
      ],
    },
  },
  {
    id: 'requirements', template: 'table', title: 'Requirements and how they are verified', thing: P, author: 'lock-tests', updatedAt: min(120),
    content: {
      columns: ['ID', 'Requirement', 'Area', 'Status', 'Verified by'],
      ref: 'Area',
      rows: [
        ['R1', 'ISO 15765-2 transport, payloads up to 4095 B', 'src/bus', 'partial', 'tests/motion/test_ack.c'],
        ['R2', 'Security access with lockout after 3 failures', 'src/lock', 'open', 'tests/lock/test_lock_27.c'],
        ['R3', 'positions survive power loss', 'src/store', 'met', 'tests/store'],
        ['R4', 'fast bus on the bench board', 'drivers', 'met', 'bench run 12 Dec'],
        ['R5', 'No heap use in the transport', 'src/bus', 'met', 'static analysis'],
        ['R6', 'Cold boot to first lock answer under 150 ms', 'setup', 'failed', 'bench run 19 Dec (212 ms)'],
      ],
    },
  },
  {
    id: 'follow-links', template: 'decision', title: 'Should the scanner follow links across drives?', thing: 'project:atlasos', author: 'mf-watch', updatedAt: min(2 * 1440),
    decision: { option: 'B', at: min(1.9 * 1440), by: 'owner', note: 'B, and show the link target on hover.' },
    content: {
      question: 'Should the scanner follow symlinks and junctions that point to another drive?',
      context: 'Development contains a junction into D:\\Archiv. Following it doubles the indexed size and mixes drives inside one place.',
      options: [
        { title: 'Never follow', pros: ['Places stay on one drive'], cons: ['Linked folders look empty'], effort: 'S' },
        { title: 'Show as a link, do not index', pros: ['Visible, no double counting'], cons: ['One more tile style'], effort: 'S' },
        { title: 'Follow and index', pros: ['Complete search'], cons: ['Sizes and drives get muddled'], effort: 'M' },
      ],
      recommend: 'B', why: 'B keeps the drive hierarchy honest and still shows that the link exists.',
    },
  },
  {
    id: 'invoice-flow', template: 'gantt', title: 'city-library: invoice export', thing: 'project:city-library', author: 'local · qwen', updatedAt: min(45),
    content: { steps: 'Load entries, round to quarter hours, render PDF', arrows: 42 },
  },
];

export const devSheets: Sheet[] = raw.map((r) => ({ ...r, template: r.template as Sheet['template'], content: r.content as Json }));

export const devBriefing: Record<string, Briefing> = {
  [P]: {
    state: { author: 'arm-motion', updatedAt: min(14), text: 'test arm #2 boots **0.9.3-rc2**. Motion bus segmented transfer passes up to **4095 B**. Flow-control WAIT handling is implemented and unit-tested but **not yet verified on hardware**: that flash is waiting on you.\n\nbuild **ok** · tests **47/47** · flash **40%** · coverage **71%**' },
    todos: { author: 'lock-tests', updatedAt: min(6), text: '- [ ] Make the acknowledge timeout configurable (default 1000 ms) · `src/bus` · arm-motion\n- [ ] 0x27 seed/key with AES-CMAC, lockout after 3 failures · `src/lock` · lock-tests\n- [ ] Wear levelling for the position ring buffer · `src/store`\n- [x] MCP2518FD errata: RX FIFO overflow workaround · `drivers`' },
    ideas: { author: 'self-improve', updatedAt: min(65), text: '- Replay bus traces recorded on [sensor-board](ref:project:sensor-board) in CI (shared DBC + bus-ID table) · `tests`\n- Generate the lock DID table from the shared DBC · `src/lock`' },
    requirements: { author: 'owner', updatedAt: min(6 * 1440), text: '1. ISO 15765-2 transport, payloads up to 4095 B · `src/bus`\n2. No flash or fuse writes without owner approval · `boards`' },
    decisions: { author: 'owner', updatedAt: min(6 * 1440), text: '- **package** instead of the vendor HAL (ADR-004) · `boards`\n- positions in an store ring buffer, no external EEPROM (ADR-006) · `src/store`' },
    changes: { author: 'atlas digest', updatedAt: min(2), text: '- `a41c9e2` motion: handle WAIT up to N_missesmax · 14 min ago\n- `7d02b18` tests: flow-control timeout cases (+88) · 22 min ago\n- `c3e9f51` lock: 0x2E write-by-id for VIN, odometer · 2 h ago' },
  },
  'project:city-library': {},
};

/** In-memory source with the same behaviour as the server: decisions and edits are kept, events fire. */
export function cannedSource(opts: { missing?: boolean } = {}): SheetSource & { emit(e: Partial<AtlasEvent>): void; sheets: Sheet[] } {
  const listeners = new Set<(e: AtlasEvent) => void>();
  const sheets = devSheets.map((s) => ({ ...s }));
  const briefing = JSON.parse(JSON.stringify(devBriefing)) as Record<string, Briefing>;
  let n = 0;
  const emit = (e: Partial<AtlasEvent>) => { const ev = { id: ++n, ts: Date.now(), type: 'x', ...e } as AtlasEvent; for (const l of listeners) l(ev); };
  const wait = () => new Promise((r) => setTimeout(r, 120));
  const missing = () => { if (opts.missing) throw new Error('Unknown action "briefing.get".'); };
  const parentProject = (thingId: string) => (thingId.startsWith('area:') ? P : thingId);
  return {
    sheets,
    emit,
    async briefing(project) { await wait(); missing(); return briefing[project] ?? {}; },
    async setBriefing(project, section, text) {
      await wait();
      briefing[project] = { ...(briefing[project] ?? {}), [section]: { text, author: 'owner', updatedAt: Date.now() } };
      emit({ type: 'briefing.updated', thing: project, data: { section } });
    },
    async list(t) {
      await wait(); missing();
      return sheets.filter((s) => s.thing === t || parentProject(s.thing) === t);
    },
    async get(id) {
      await wait();
      const s = sheets.find((x) => x.id === id);
      if (!s) throw new Error(`No sheet "${id}".`);
      return s;
    },
    async decide(id, option, note) {
      await wait();
      const i = sheets.findIndex((x) => x.id === id);
      sheets[i] = { ...sheets[i], decision: { option, at: Date.now(), by: 'owner', ...(note ? { note } : {}) } };
      emit({ type: 'sheet.decided', thing: sheets[i].thing, data: { id, option, project: parentProject(sheets[i].thing) } });
    },
    async dispatch() { await wait(); },
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
}
