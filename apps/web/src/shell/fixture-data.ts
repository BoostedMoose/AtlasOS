// Data for running the web app without a server (?fixture), modelled on the approved mock: sessions, runs, attention,
// limits, stats, chats and Atlas. Things, relations and what the agents do come from the map's demo (map/demo.ts).
import type { AtlasEvent, AttentionItem, Chat, ChatEntry, CoreMessage, Item, Json, LimitGauge, MachineStats, ModelJob, Relation, Session, Thing, TokenUse } from '@atlas/protocol';

const NOW = Date.now();
const min = 60_000;
const h = 60 * min;

const DEV = 'C:\\Users\\Owner\\Development';

interface Agent { id: string; provider: string; project: string; title: string; step: string; state: Session['state']; ago: number; model?: string; controllable?: boolean; tokens: number; by?: Session['startedBy'] }
const agents: Agent[] = [
  { id: 'arm-motion', provider: 'claude', project: 'robot-arm', title: 'Acknowledge timeout, checked on test arm #2', step: 'make upload PORT=arm2', state: 'waiting', ago: 13.5 * min, tokens: 184_000, by: 'owner' },
  { id: 'sensor-setup', provider: 'claude', project: 'sensor-board', title: 'Sensor settings and wiring (run R-0412)', step: 'standing by', state: 'idle', ago: 31.7 * min, tokens: 96_000 },
  { id: 'lock-tests', provider: 'codex', project: 'robot-arm', title: 'Unit tests for the access lock', step: 'read lock.c', state: 'running', ago: 23.9 * min, tokens: 61_000, by: 'core' },
  { id: 'atlas-ui', provider: 'claude', project: 'atlasos', title: 'Atlas: places and file-level zoom', step: 'edit src/atlas/index.ts', state: 'running', ago: 44.2 * min, tokens: 240_000 },
  { id: 'bus-perf', provider: 'codex', project: 'atlasos', title: 'Event bus backpressure at 2k events/s', step: 'npm test', state: 'running', ago: 16 * min, tokens: 38_000 },
  { id: 'unit-convert', provider: 'local', project: 'recipe-book', title: 'Convert cups and spoons to grams', step: 'read cups.py', state: 'running', ago: 20.2 * min, tokens: 22_000, model: 'Demo 7B' },
  { id: 'loan-reminders', provider: 'codex', project: 'city-library', title: 'Reminders for books that are late', step: 'edit export.ts', state: 'running', ago: 6.4 * min, tokens: 14_000 },
  { id: 'level-diff', provider: 'claude', project: 'puzzle-game', title: 'Compare two versions of a level', step: 'edit LevelDiff.ts', state: 'running', ago: 29.7 * min, tokens: 77_000, controllable: false },
  { id: 'short-route', provider: 'claude', project: 'trip-planner', title: 'Shortest route through five places', step: 'starting', state: 'starting', ago: 0.1 * min, tokens: 0 },
  { id: 'lint-old', provider: 'claude', project: 'city-library', title: 'Fix lint warnings', step: 'done', state: 'finished', ago: 3 * h, tokens: 31_000 },
];

export const fixtureSessions: Session[] = agents.map((a) => ({
  id: a.id, provider: a.provider, project: `project:${a.project}`, cwd: `${DEV}\\${a.project}`, title: a.title, state: a.state,
  controllable: a.controllable ?? true, startedBy: a.by, model: a.model ?? (a.provider === 'claude' ? 'claude-opus-5-5' : a.provider === 'codex' ? 'gpt-5.5-codex' : undefined),
  startedAt: NOW - a.ago, updatedAt: NOW - Math.min(a.ago, 30_000), usage: { inputTokens: a.tokens, outputTokens: Math.round(a.tokens / 8), turns: 4 }, step: a.step,
}));

const opt = (id: string, label: string, style?: 'primary' | 'danger' | 'plain') => ({ id, label, style });

export const fixtureAttention: AttentionItem[] = [
  { id: 'at-1', kind: 'permission', title: 'Run `make upload PORT=arm2`', detail: 'test arm #2 · writes 412 KB', thing: 'agent:arm-motion', session: 'arm-motion', options: [opt('allow', 'Approve', 'primary'), opt('deny', 'Deny')], state: 'open', createdAt: NOW - 134_000, data: { command: 'make upload PORT=arm2', cwd: `${DEV}\\robot-arm` } },
  { id: 'at-2', kind: 'decision', title: 'Where should the acknowledge timeout be configured?', detail: '3 options · recommends A: build option', thing: 'project:robot-arm', session: 'arm-motion', options: [opt('a', 'Take A', 'primary'), opt('b', 'Take B'), opt('c', 'Take C')], state: 'open', createdAt: NOW - 424_000 },
  { id: 'at-3', kind: 'proposal', title: 'Module limits-forecaster: predicts the Claude 5-hour cap and defers low-priority runs.', thing: 'project:atlasos', options: [opt('accept', 'Accept & build', 'primary'), opt('dismiss', 'Dismiss')], state: 'open', createdAt: NOW - 1_820_000 },
  { id: 'at-4', kind: 'notice', title: 'Claude 5-hour window at 82%', detail: 'At this burn it caps in ~52 min; resets in 1h 12m.', options: [opt('ok', 'OK')], state: 'open', createdAt: NOW - 600_000 },
  { id: 'at-5', kind: 'suggestion', title: 'Claude worked in `C:\\Users\\Owner\\Tools` 3 times this month. Add this folder?', options: [opt('add', 'Add folder', 'primary'), opt('dismiss', 'Dismiss')], state: 'open', createdAt: NOW - 5_400_000 },
];

export const fixtureLimits: LimitGauge[] = [
  { provider: 'claude', window: '5h', usedPct: 82, resetsAt: NOW + 72 * min, seenAt: NOW - 3 * min },
  { provider: 'claude', window: 'week', usedPct: 47, resetsAt: NOW + 3 * 24 * h, seenAt: NOW - 3 * min },
  { provider: 'codex', window: '5h', usedPct: 31, resetsAt: NOW + 228 * min, seenAt: NOW - 40_000 },
];

const ago = (days: number) => new Date(NOW - days * 24 * h).toLocaleDateString('sv');
const use = (day: string, provider: string, model: string, purpose: TokenUse['purpose'], read: number, cached: number, written: number): TokenUse => ({ day, provider, model, purpose, read, cached, written });
export const fixtureTokens: TokenUse[] = [
  ...[5, 4, 3, 2, 1].map((d, i) => use(ago(d), 'claude', 'claude-opus-5-6', 'agent', 2_400_000 + i * 300_000, 2_100_000 + i * 270_000, 64_000)),
  use(ago(0), 'claude', 'claude-opus-5-6', 'agent', 3_900_000, 3_420_000, 88_000), use(ago(0), 'claude', 'claude-sonnet-5-6', 'chat', 41_000, 12_000, 9_000),
  use(ago(0), 'codex', 'gpt-5.5-codex', 'agent', 820_000, 640_000, 31_000),
  use(ago(0), 'local', 'demo-7b', 'atlas', 310_000, 262_000, 7_400), use(ago(0), 'local', 'demo-7b', 'background', 38_000, 0, 5_100),
];

export const fixtureStats: MachineStats[] = [
  { machine: 'machine:workstation', cpuPct: 34, ramUsedGb: 31.4, ramTotalGb: 96, gpu: { name: 'Demo GPU', utilPct: 15, vramUsedGb: 6.5, vramTotalGb: 24, holder: 'model:demo-7b', tokensPerSec: 48 }, ts: NOW },
  { machine: 'machine:homeserver', cpuPct: 26, ramUsedGb: 2.9, ramTotalGb: 8, ts: NOW },
];

let itemNo = 0;
const it = (session: string, turn: number, ago: number, type: Item['type'], text?: string, tool?: Item['tool']): Item => ({ id: `i${++itemNo}`, session, turn, ts: NOW - ago, type, text, tool });
const S = 'arm-motion';
export const fixtureItems: Item[] = [
  it(S, 1, 13 * min, 'user', 'Connect the sensor board with test arm #2 and check the new acknowledge timeout on it.\n\nThe sensor side is up (sensor-setup). Make the timeout a setting and upload to test arm #2.'),
  it(S, 1, 12.8 * min, 'thinking', 'The waiting is handled in motion.c. The timeout is fixed at 1000 ms. A build option keeps it build-time and matches how the other timeouts are set.'),
  it(S, 1, 12.6 * min, 'tool', undefined, { name: 'Read', input: { file_path: 'src/bus/motion.c' }, output: '542 lines', status: 'ok', files: ['src/bus/motion.c'] }),
  it(S, 1, 12.4 * min, 'tool', undefined, { name: 'Grep', input: { pattern: 'ACK|REPLY_WAIT', path: 'src' }, output: 'src/bus/motion.c:14: timer_start(&m->ack, 1000);\nsrc/bus/motion.h:22: #define REPLY_WAIT 1', status: 'ok' }),
  it(S, 1, 11 * min, 'assistant', 'Plan: add `MOTION_ACK_MS` (default 1000), use it in `ack_timeout`, and add a unit test for the case of too many misses.'),
  it(S, 1, 10.5 * min, 'tool', undefined, { name: 'Edit', input: { file_path: 'src/bus/motion.c', old_string: '1000', new_string: 'cfg_ack_ms()' }, output: 'edited motion.c +42 −7', status: 'ok', files: ['src/bus/motion.c'] }),
  it(S, 1, 9.8 * min, 'tool', undefined, { name: 'Edit', input: { file_path: 'src/bus/options.cmake' }, output: 'edited options.cmake +6', status: 'ok' }),
  it(S, 1, 8 * min, 'tool', undefined, { name: 'Bash', input: { command: 'make test' }, output: '14 of 14 tests passed', status: 'ok' }),
  it(S, 1, 6 * min, 'tool', undefined, { name: 'Bash', input: { command: 'make' }, output: '[48/48] Linking arm.elf · 412 KB', status: 'ok' }),
  it(S, 1, 5.5 * min, 'error', 'Port arm2 busy (another session holds it); retrying in 30 s'),
  it(S, 1, 2.3 * min, 'tool', undefined, { name: 'Bash', input: { command: 'make upload PORT=arm2' }, status: 'running' }),
  it(S, 1, 2.2 * min, 'permission', 'Run `make upload PORT=arm2` — writes 412 KB to test arm #2'),
];

const U = 'lock-tests';
fixtureItems.push(
  { ...it(U, 1, 23.9 * min, 'user', 'Write unit tests for the access lock, including the lockout after three wrong keys.'), from: 'core', prompt: '# Charter\nWork only inside the project. Ask before you upload to the arm.\n\n# Memory\nPrefers small commits.\n\n# Briefing\nstate: the lock handles open, close and reset.\n\n# Task\nWrite unit tests for the access lock, including the lockout after three wrong keys.' },
  it(U, 1, 23 * min, 'thinking', '**Finding the state machine**\n\nThe lockout counter sits in `lock.c`. I should let a subagent map every place that touches it, then write the tests against the public API only.'),
  { ...it(U, 1, 22 * min, 'tool', undefined, { name: 'Task', input: { description: 'Find every use of the lockout counter', subagent_type: 'Explore', prompt: 'Find every place in this project that reads or writes the lockout counter.\n\nName file and line, and say which of them reset it. Change nothing.' }, output: 'Three places: lock.c:88, :131, lock_store.c:40', status: 'ok' }), id: 'sub-1' },
  { ...it(U, 1, 21.8 * min, 'thinking', 'Grep first, then read around each hit.'), parentItem: 'sub-1' },
  { ...it(U, 1, 21.6 * min, 'tool', undefined, { name: 'Grep', input: { pattern: 'lock_attempts' }, output: 'src/lock/lock.c:88\nsrc/lock/lock.c:131\nsrc/store/lock_store.c:40', status: 'ok' }), parentItem: 'sub-1' },
  { ...it(U, 1, 21.2 * min, 'assistant', 'Three places touch the counter; only one of them resets it.'), parentItem: 'sub-1' },
  { ...it(U, 1, 18 * min, 'tool', undefined, { name: 'Task', input: { description: 'Check the delay timer on the simulator', subagent_type: 'general-purpose', prompt: 'Run the simulator and measure how long the lock stays shut after three wrong keys.' }, output: 'The simulator is not installed.', status: 'error' }), id: 'sub-2' },
  { ...it(U, 1, 17.6 * min, 'tool', undefined, { name: 'Bash', input: { command: 'make sim' }, output: 'make: *** No rule to make target sim', status: 'error' }), parentItem: 'sub-2' },
  { ...it(U, 1, 12 * min, 'user', 'Also cover the delay timer after a reset.'), from: 'owner' },
  it(U, 1, 11 * min, 'assistant', 'Understood. I add a case for the delay timer:\n\n```c\nassert(lock_state() == LOCK_DELAY);\n```'),
  { ...it(U, 1, 3 * min, 'tool', undefined, { name: 'Task', input: { description: 'Review the new tests', subagent_type: 'general-purpose', prompt: 'Read the new tests for the access lock and name what they miss.' }, output: 'Async agent launched successfully.', status: 'ok' }), id: 'sub-3', subagent: { state: 'running' } },
  { ...it(U, 1, 2.8 * min, 'assistant', 'I read the tests first and let a second agent look at the timer code.'), parentItem: 'sub-3' },
  { ...it(U, 1, 2.5 * min, 'tool', undefined, { name: 'Task', input: { description: 'Read the timer code', subagent_type: 'Explore', prompt: 'How does the delay timer start and stop?' }, output: 'It starts in lock_fail() and stops in lock_tick().', status: 'ok' }), id: 'sub-4', parentItem: 'sub-3', subagent: { state: 'done', endedAt: NOW - 2 * min } },
  { ...it(U, 1, 2.4 * min, 'tool', undefined, { name: 'Read', input: { file_path: 'src/lock/timer.c' }, output: '96 lines', status: 'ok' }), parentItem: 'sub-4' },
  it(U, 1, 1 * min, 'tool', undefined, { name: 'Read', input: { file_path: 'src/lock/lock.c' }, status: 'running', files: ['src/lock/lock.c'] }),
);

const DAY = 24 * h;
const chat = (id: string, provider: Chat['provider'], model: string, title: string, ago: number, extra: Partial<Chat> = {}): Chat => ({ id, provider, model, title, startedBy: 'owner', think: false, state: 'idle', createdAt: NOW - ago - 5 * min, updatedAt: NOW - ago, ...extra });
export const fixtureChats: Chat[] = [
  chat('ch-1', 'claude', 'claude-opus-5-5', 'Which timeouts does a message bus need?', 35 * min, { pinned: true, leaf: 'e4', think: true }),
  chat('ch-2', 'local', 'demo-7b', 'Second opinion on the lockout delay', 22 * min, { startedBy: 'core', leaf: 'k2' }),
  chat('ch-3', 'codex', 'gpt-5.5-codex', 'Naming the reminder export', DAY + 2 * h),
  chat('ch-4', 'claude', 'claude-sonnet-5-5', 'Holiday plan for the summer', 12 * DAY, { leaf: 'w2' }),
];
const en = (id: string, chatId: string, parent: string | null, role: ChatEntry['role'], ago: number, text: string, extra: Partial<ChatEntry> = {}): ChatEntry => ({ id, chat: chatId, parent, role, text, ts: NOW - ago, done: true, ...(role === 'user' ? { from: 'owner' } : { provider: 'claude', model: 'claude-opus-5-5' }), ...extra } as ChatEntry);
export const fixtureChatEntries: ChatEntry[] = [
  en('e1', 'ch-1', null, 'user', 40 * min, 'Which timeouts does a message bus need?'),
  en('e2a', 'ch-1', 'e1', 'assistant', 39 * min, 'Three: sending, acknowledge and the next part.', { provider: 'local', model: 'demo-7b' }),
  en('e2', 'ch-1', 'e1', 'assistant', 38 * min, 'Usually three:\n\n| Timer | Side | Waits for |\n|---|---|---|\n| T_SEND | sender | message sent |\n| T_ACK | sender | acknowledge |\n| T_NEXT | receiver | next part |\n\nOnly the last two should stop the transfer.', { reasoning: 'The question is about timing on a message bus. I should separate the timers that stop a transfer from those that only measure speed, because that is the usual confusion.' }),
  en('e3', 'ch-1', 'e2', 'user', 36 * min, 'How do I start T_ACK in C?'),
  en('e4', 'ch-1', 'e3', 'assistant', 35 * min, 'With a timer:\n\n```c\ntimer_start(&m->ack, 1000);\n```\n\nStop it as soon as the acknowledge arrives.'),
  en('k1', 'ch-2', null, 'user', 23 * min, 'Is a 10 second delay after three wrong codes common?', { from: 'core' }),
  en('k2', 'ch-2', 'k1', 'assistant', 22 * min, 'Yes, 10 s is a usual value.', { provider: 'local', model: 'demo-7b' }),
  en('w1', 'ch-4', null, 'user', 12 * DAY + 5 * min, 'When does the ferry to the island run in summer?'),
  en('w2', 'ch-4', 'w1', 'assistant', 12 * DAY, 'About every hour in summer, the first at 6:00. Source: [Timetable](https://ferry.example/timetable)', {
    model: 'claude-sonnet-5-5', web: [
      { kind: 'search', text: 'island ferry timetable summer', ok: true, hits: [{ title: 'Timetable', url: 'https://ferry.example/timetable' }, { title: 'How to get to the island', url: 'https://island.example/travel' }] },
      { kind: 'read', text: 'https://island.example/travel', ok: false, error: 'island.example answered with status 403 (it does not let programs read this page). Try another result.' },
      { kind: 'read', text: 'https://ferry.example/timetable', title: 'Timetable', ok: true },
    ],
  }),
  en('n1', 'ch-3', null, 'user', DAY + 2 * h, 'A short name for the export module?'),
  en('n2', 'ch-3', 'n1', 'error', DAY + 2 * h, 'Codex was not reachable.'),
];

export const fixtureJobs: ModelJob[] = [
  { id: 'j1', purpose: 'Summary of the run arm-motion', provider: 'local', model: 'demo-7b', state: 'running', prompt: 'Summarise this run in three sentences for the briefing.', startedAt: NOW - 4000 },
  { id: 'j2', purpose: 'Memory suggestions from today', provider: 'claude', model: 'claude-haiku-5-5', state: 'ok', prompt: 'Which lasting facts about the owner or the projects follow from these notes?', output: '- robot-arm and sensor-board share `common/messages.csv`', startedAt: NOW - 50 * min, endedAt: NOW - 50 * min + 8200 },
];

export const fixtureModels = [
  { provider: 'claude', ok: true, default: 'claude-opus-5-5', models: [
    { id: 'claude-opus-5-5', name: 'Opus 5.5', note: 'For hard problems', think: true, images: true }, { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', note: 'For everyday work', think: true, images: true }, { id: 'claude-haiku-5-5', name: 'Haiku 5.5', note: 'Fast and light on limits', think: false, images: true },
  ] },
  { provider: 'codex', ok: false, reason: 'The Codex limit is used up until 18:40.', default: 'gpt-5.5-codex', models: [{ id: 'gpt-5.5-codex', name: 'GPT-5.5 Codex', think: true }] },
  { provider: 'local', ok: true, default: 'demo-7b', models: [{ id: 'demo-7b', name: 'Demo 7B', note: 'On this machine, no limits', think: true, images: false }] },
];

export const fixtureCore: CoreMessage[] = [
  { id: 'c1', role: 'owner', text: 'what needs me?', ts: NOW - 9 * min, done: true },
  { id: 'c2', role: 'core', text: 'Five things. The **upload approval** for `arm-motion` is the one blocking work; the timeout decision waits for the same run. The rest can wait.', ts: NOW - 9 * min + 4000, done: true },
  { id: 'c3', role: 'owner', text: 'fire up image-studio', ts: NOW - 4 * min, done: true },
  { id: 'c4', role: 'action', text: 'app.start Image Studio', ts: NOW - 4 * min + 2000, action: { name: 'app.start', params: { app: 'app:image-studio' }, ok: false }, done: true },
  { id: 'c5', role: 'core', text: 'Image Studio did not start: the local model holds 5.4 GB VRAM. Unload it first, or say "start anyway".', ts: NOW - 4 * min + 3000, done: true, reasoning: 'Image Studio needs about 9 GB. The model server holds 5.4 GB, so the start would run out of memory. Offer to unload.', via: 'local' },
  { id: 'c6', role: 'owner', text: 'let an agent write the tests for the access lock', ts: NOW - 3 * min, done: true },
  { id: 'c7', role: 'action', text: 'agent.dispatch robot-arm', ts: NOW - 3 * min + 1000, action: { name: 'agent.dispatch', params: { project: 'robot-arm' }, ok: true, opened: { session: 'lock-tests' } }, done: true },
  { id: 'c8', role: 'action', text: 'chat.create Second opinion on the lockout delay', ts: NOW - 3 * min + 2000, action: { name: 'chat.create', params: {}, ok: true, opened: { chat: 'ch-2' } }, done: true },
  { id: 'c9', role: 'core', text: 'An agent on Codex is writing them. I also asked the local model about the delay.', ts: NOW - 3 * min + 3000, done: true, via: 'local' },
];

const ev = (ago: number, type: string, thing?: string, text?: string, to?: string): AtlasEvent => ({ id: Math.round(NOW / 1000 - ago / 1000), ts: NOW - ago, type, thing, text, to });
export const fixtureEvents: AtlasEvent[] = [
  ev(40 * min, 'agent.started', 'agent:atlas-ui', 'atlas-ui started on AtlasOS'),
  ev(31 * min, 'agent.started', 'agent:sensor-setup', 'sensor-setup started on sensor-board'),
  ev(29 * min, 'relation.found', 'project:recipe-book', 'suggested: recipe-book → sensor-board', 'project:sensor-board'),
  ev(14 * min, 'agent.tool', 'agent:arm-motion', 'edit motion.c +42 −7', 'area:robot-arm/src/bus'),
  ev(12 * min, 'file.changed', 'area:robot-arm/src/bus', 'motion.c'),
  ev(9 * min, 'briefing.updated', 'project:robot-arm', 'todos updated by lock-tests'),
  ev(4 * min, 'core.action', 'app:image-studio', 'app.start Image Studio: failed, the GPU is held by the local model'),
  ev(2.2 * min, 'attention.added', 'agent:arm-motion', 'Approval: make upload'),
  ev(1 * min, 'agent.tool', 'agent:lock-tests', 'read lock.c', 'area:robot-arm/src/lock'),
];

export const fixtureCode = `/* Motion bus of robot-arm */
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
}
`;
