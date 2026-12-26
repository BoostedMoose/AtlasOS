// ?fixture: runs that wait with a plan, a question or at a limit, and the actions that answer them.
import type { AttentionItem, Json, RunExtras, Session } from '@atlas/protocol';
import { askData } from '@atlas/protocol';

const NOW = Date.now();
const min = 60_000;

/** what the runs of fixture-data.ts carry beside the usual */
export const RUN_EXTRA: Record<string, Partial<Session>> = {
  'arm-motion': { context: { tokens: 318_000, window: 400_000, autoAt: 367_000 }, effort: 'high' },
  'atlas-ui': { context: { tokens: 96_000, window: 400_000, autoAt: 367_000 }, plan: true },
  'sensor-setup': { context: { tokens: 142_000, window: 400_000, autoAt: 367_000 }, paused: { why: 'steps', at: NOW - 6 * min }, step: 'paused: limit of 1000 steps reached' },
  'lock-tests': { context: { tokens: 61_000, window: 258_000 } },
};

const PLAN = `## Zoom down to single files

1. **Read the levels** in \`src/atlas/index.ts\` and list where a place ends and a folder begins.
2. **Add a file level** behind the folder level. Files load only when they are in view.
3. **Tests** for 10,000 files in one folder: under 16 ms for each frame.

Not part of it: search inside files. The old level names stay, so saved views keep working.`;

export const runAttention: AttentionItem[] = [
  { id: 'at-plan', kind: 'question', level: 1, title: 'Atlas: places and file-level zoom: the plan is ready', detail: PLAN, session: 'atlas-ui', thing: 'project:atlasos', options: [{ id: 'approve', label: 'Approve', style: 'primary' }, { id: 'keep', label: 'Keep planning' }], state: 'open', createdAt: NOW - 3 * min, data: askData({ type: 'plan', plan: PLAN }) },
  { id: 'at-ask', kind: 'question', level: 1, title: 'Shortest route through five places: asks you something', detail: 'Which way of travelling counts?', session: 'short-route', thing: 'project:trip-planner', options: [{ id: 'o0', label: 'By train' }, { id: 'o1', label: 'By car' }, { id: 'none', label: 'Do not answer' }], state: 'open', createdAt: NOW - 2 * min,
    data: askData({ type: 'questions', questions: [{ question: 'Which way of travelling counts?', header: 'Travel', options: [{ label: 'By train', description: 'Uses the timetable that is in the project already' }, { label: 'By car', description: 'Needs a map service, which costs money above 1000 requests' }] }] }) },
  { id: 'at-pause', key: 'run-pause:sensor-setup', kind: 'question', level: 1, title: 'Sensor settings and wiring is paused', detail: 'It has reached the limit of 1000 steps since your last message. It goes on where it stopped, with another portion of the same size.', session: 'sensor-setup', thing: 'project:sensor-board', options: [{ id: 'go', label: 'Continue', style: 'primary' }, { id: 'ok', label: 'Not now' }], state: 'open', createdAt: NOW - 6 * min },
];

const EXTRAS: RunExtras = {
  at: NOW,
  commands: [
    { name: 'release-notes', kind: 'skill', description: 'Write the notes for a new version from the commits since the last one', hint: '[version]' },
    { name: 'check-wiring', kind: 'skill', description: 'Compare the wiring plan with the pins the code uses' },
    { name: 'compact', kind: 'command', builtin: true, description: 'Sum up the conversation so far and go on with the summary', hint: '[what to keep]' },
    { name: 'init', kind: 'command', builtin: true, description: 'Write a CLAUDE.md for this project' },
    { name: 'review', kind: 'command', builtin: true, description: 'Review a pull request' },
  ],
  servers: [
    { name: 'parts-catalogue', status: 'connected', scope: 'project', tools: ['find_part', 'price_of'] },
    { name: 'calendar', status: 'needs-auth', scope: 'user' },
    { name: 'plotter', status: 'failed', scope: 'project', error: 'The program was not found.' },
  ],
};
let hooks = false;

export const RUN_ACTIONS = ['agent.pause', 'agent.goOn', 'agent.answer', 'agent.compact', 'agent.extras', 'agent.hooks'];

/** undefined: not one of these */
export function runAction(name: string, p: Record<string, Json>, session: (id: string) => Session | undefined, put: (s: Session) => void, resolve: (id: string, option: string) => void, says: (session: string, text: string) => void): Json | undefined {
  const s = session(String(p.session));
  const work = (id: string, patch: Partial<Session> = {}) => { const x = session(id); if (x) { const { paused: _, ...rest } = x; put({ ...rest, state: 'running', step: 'goes on', updatedAt: Date.now(), ...patch }); } };
  switch (name) {
    case 'agent.pause':
      if (s) put({ ...s, state: 'idle', step: 'paused by you', paused: { why: 'owner', at: Date.now() }, updatedAt: Date.now() });
      return { now: true };
    case 'agent.goOn':
      work(String(p.session));
      resolve('at-pause', 'go');
      return null;
    case 'agent.answer': {
      const item = runAttention.find((a) => a.id === p.id);
      resolve(String(p.id), String(p.option ?? 'answered'));
      if (item?.session) {
        work(item.session, p.option === 'approve' ? { plan: undefined } : {});
        const said = typeof p.text === 'string' ? p.text : p.answers ? Object.values(p.answers as Record<string, string>).join('; ') : '';
        if (said) says(item.session, said);
      }
      return null;
    }
    case 'agent.compact':
      if (s?.context) put({ ...s, context: { ...s.context, tokens: Math.round(s.context.tokens / 6) } });
      return null;
    case 'agent.extras': return { ...EXTRAS, live: s?.state === 'running', hooks } as unknown as Json;
    case 'agent.hooks': hooks = p.on === true; return null;
    default: return undefined;
  }
}
