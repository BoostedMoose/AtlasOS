// The rules of the relation lines, in one place: WHICH relations make a line, WHEN a line is seen, HOW it looks, and
// the words that tell the owner WHY it is there or not. Plain data and pure functions: no canvas, no geometry, no state.
// links.ts asks decide() for every line in every frame and draws what it says; the legend (shell/common.tsx) and the
// details of a thing (panels/context/parts.tsx) show the same table and the same words.
//
// WHICH (skip): every relation the server knows makes a line, except a dismissed one, one whose end is not on the map,
//   and one between a thing and what it lies in (an agent and its own project: the map shows that by where it stands).
//
// HOW (STYLE): four kinds of line, told apart without colour for anything but agents.
//   agent  an agent and who sent it, or an agent and a place it works in   thick, in the agents' colours, arrow
//   work   work that went from one project to another                      medium, white, arrow
//   data   something uses, needs, serves or references something           thin, cool grey, arrow
//   tie    two things belong together, neither way                         thin, dotted, no arrow
//   A relation that is only suggested and waits for the owner's word is dashed, whatever its kind.
//
// WHEN (decide): the first rule that applies hides a line, the strongest one that applies shows it.
//   hidden   off       the layer Links is off
//            type      the owner switched this kind of line off in the legend
//            agents    it is an agent's line and the agents are hidden (layer Projects or Apps alone)
//            apps      it leads to an app and the apps are hidden
//   shown    hover     the owner points at one of its ends                                 bright
//            chosen    one of its ends is selected, or lies in what is selected            bright
//            working   its agent is at work                                                clear
//            waiting   its agent waits for the owner                                       clear
//            happened  something just went along it (a tool call, a hand-over), for 7 s    clear
//            alone     the layer Links alone was asked for: every line                     half
//            inside    the view is inside the project both ends lie in                     soft, more the closer
//            trace     its agent is done but still on the map                              faint
//            passing   no relation: something went from one thing to another, for 2.6 s    clear
//   else     rests     a relation between projects in the overview: it waits for one of the above
//   While the owner looks at one thing, the lines of everything else are dimmed (not hidden).
//
// Afterwards links.ts may still leave a line out, and says so with these:
//            crowded   more lines than can be read at once: the MOST most telling ones are drawn
//            away      neither end is in view
//            together  both ends are drawn as the same box, or lie on each other: zoom in

export type Look = 'agent' | 'work' | 'data' | 'tie';
/** what the owner can switch on and off: the four looks, and the suggested ones of any look */
export type LineType = Look | 'open';
export type Lines = Record<LineType, boolean>;

export const LINE_TYPES: { id: LineType; name: string; short: string }[] = [
  { id: 'agent', name: 'an agent at work, or sent by another', short: 'Agents' },
  { id: 'work', name: 'work handed over', short: 'Handed over' },
  { id: 'data', name: 'uses or needs', short: 'Uses' },
  { id: 'tie', name: 'belong together', short: 'Belong together' },
  { id: 'open', name: 'suggested, waits for your word', short: 'Suggested' },
];
/** when lines are seen, for the legend: the table above in two sentences */
export const WHEN = 'Lines of agents are always drawn. The others rest until you point at or select one of their ends, zoom into their project, or something happens along them. The layer Links shows them all.';
export const ALL_LINES: Lines = { agent: true, work: true, data: true, tie: true, open: true };
/** what was saved may be older than the list */
export const linesFrom = (saved: unknown): Lines => ({ ...ALL_LINES, ...(saved && typeof saved === 'object' ? Object.fromEntries(Object.entries(saved).filter(([k, v]) => k in ALL_LINES && typeof v === 'boolean')) : {}) });

/** width in px, dashes, an arrow at the end, round caps; lit: how much wider when the owner looks at it */
export const STYLE: Record<Look, { width: number; lit: number; dash: number[]; arrow: boolean; round: boolean }> = {
  agent: { width: 1.9, lit: 0.7, dash: [], arrow: true, round: false },
  work: { width: 1.5, lit: 0.5, dash: [], arrow: true, round: false },
  data: { width: 1.1, lit: 0.5, dash: [], arrow: true, round: false },
  tie: { width: 1.1, lit: 0.5, dash: [1.5, 4.5], arrow: false, round: true },
};
/** a suggested relation, of any look */
export const OPEN_DASH = [6, 5];

/** how long something that happened keeps its line awake, s */
export const WARM = 7;
/** how long a flow without a relation is seen, s */
export const PASSING = 2.6;
/** how many lines are drawn at once at most: looking: something is chosen or pointed at */
export const most = (looking: boolean, phone: boolean) => (looking ? 30 : 20) >> +phone;

export type Shown = 'hover' | 'chosen' | 'working' | 'waiting' | 'happened' | 'alone' | 'inside' | 'trace' | 'passing';
export type Hidden = 'off' | 'type' | 'agents' | 'apps' | 'rests' | 'crowded' | 'away' | 'together' | 'dismissed' | 'self' | 'unknown' | 'within';
export type Why = Shown | Hidden;
const SHOWN = new Set<Why>(['hover', 'chosen', 'working', 'waiting', 'happened', 'alone', 'inside', 'trace', 'passing']);
export const isShown = (why: Why): why is Shown => SHOWN.has(why);

/** Why a relation makes no line at all; null: it makes one. inside: one end lies in the other. */
export function skip(rel: { from: string; to: string; status?: string }, known: (id: string) => boolean, inside: (a: string, b: string) => boolean): Hidden | null {
  if (rel.status === 'dismissed') return 'dismissed';
  if (rel.from === rel.to) return 'self';
  if (!known(rel.from) || !known(rel.to)) return 'unknown';
  if (inside(rel.from, rel.to) || inside(rel.to, rel.from)) return 'within';
  return null;
}

export interface Case {
  look: Look;
  /** only suggested */
  open: boolean;
  /** one end is an app */
  app: boolean;
  /** no relation: a flow that passes */
  passing: boolean;
  /** state of the agent the line belongs to: the one that was sent, or the one that works somewhere */
  state?: string;
  /** what the owner points at, and what is selected: 1 it is an end, 0.7 it holds an end, 0 neither (links-model touch) */
  hover: number;
  chosen: number;
  /** what is selected is a drive, a machine or a pin: everything on it is meant, so nothing in particular */
  wide: boolean;
  /** something is pointed at, or something that is not wide is selected: the lines of everything else step back */
  looking: boolean;
  /** 0..1: how far the view is inside the project both ends lie in (roomShare); 0: they share none, or it is not open */
  room: number;
  /** 0..1: weight among its equals: declared before found before suggested */
  weight: number;
  /** 1 when something just went along it, 0 after WARM seconds */
  warm: number;
  layers: { links: boolean; projects: boolean; agents: boolean; apps: boolean };
  types: Lines;
}

export interface Verdict {
  /** 0..1: how clearly the line is drawn; 0.02 or less: not at all */
  level: number;
  /** 1: the owner looks at it (wider, with its words), 0.4: at what it lies in, 0: not */
  lit: number;
  why: Why;
  /** it stepped back for what the owner looks at */
  dimmed: boolean;
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** 0..1: how far the view is inside a project: nothing while it takes up a third of the width, all from three quarters on */
export const roomShare = (boxWidth: number, viewWidth: number) => smooth(clamp01((boxWidth / Math.max(1, viewWidth) - 0.35) / 0.4));

/** When a line is seen, how clearly, and why. The table at the top of this file in code. */
export function decide(c: Case): Verdict {
  const hide = (why: Hidden): Verdict => ({ level: 0, lit: 0, why, dimmed: false });
  if (!c.layers.links) return hide('off');
  if (!c.types[c.look] || (c.open && !c.types.open)) return hide('type');
  if (c.passing) return { level: 0.8, lit: 0, why: 'passing', dimmed: false };
  // the layer Links alone: all of them, whatever they join
  const alone = !c.layers.projects, agent = c.look === 'agent';
  if (!alone && agent && !c.layers.agents) return hide('agents');
  if (!alone && c.app && !c.layers.apps) return hide('apps');

  const warm = c.warm > 0 ? 0.7 * smooth(Math.min(1, c.warm * 2.5)) : 0;
  const hover = c.hover * 0.92, chosen = c.chosen * (c.wide ? 0.45 : 1), eye = Math.max(hover, chosen);
  if (eye > 0.3) {
    // of an agent that only works in what is looked at one soft line is enough to know it was sent
    const guest = eye < 0.9 && agent;
    return { level: Math.max(guest ? Math.min(eye, 0.5) : eye * 0.95, warm), lit: eye > 0.6 && !guest ? 1 : 0.4, why: hover >= chosen ? 'hover' : 'chosen', dimmed: false };
  }

  let level = 0, why: Why = 'rests';
  if (agent) [level, why] = c.state === 'running' || c.state === 'starting' ? [0.62, 'working'] : c.state === 'waiting' ? [0.5, 'waiting'] : [0.2, 'trace'];
  else if (c.room > 0) [level, why] = [0.4 * c.room * (0.6 + 0.4 * c.weight), 'inside'];
  if (warm > level) [level, why] = [warm, 'happened'];
  if (alone && level < 0.5) [level, why] = [0.5, 'alone'];
  if (c.looking) level *= alone ? 0.5 : agent ? 0.3 : 0.12;
  if (level <= 0.02) return hide('rests');
  return { level, lit: 0, why, dimmed: c.looking };
}

const BECAUSE: Record<Why, string> = {
  hover: 'you point at one of its ends',
  chosen: 'one of its ends is selected',
  working: 'its agent is at work',
  waiting: 'its agent waits for you',
  happened: 'something just happened along it',
  alone: 'the layer Links shows every line',
  inside: 'you are inside the project it lies in',
  trace: 'its agent is done, so it is faint',
  passing: 'something just went from one to the other',
  off: 'the layer Links is off',
  type: 'this kind of line is switched off in the legend',
  agents: 'the agents are hidden',
  apps: 'the apps are hidden',
  rests: 'it rests until you point at or select one of its ends, or something happens along it',
  crowded: 'there are more lines than can be read at once',
  away: 'neither end is in view',
  together: 'both ends are in the same box right now: zoom in',
  dismissed: 'you dismissed it',
  self: 'it leads back to itself',
  unknown: 'one of its ends is not on the map',
  within: 'one lies inside the other, the map shows that already',
};

/** the reason in words, to follow "Shown because" or "No line on the map:" */
export const because = (why: Why) => BECAUSE[why];
