// Runs are called by a name, not by their prompt: "Agent Smith". What a run is for stands in Session.task.
import type { Session } from '@atlas/protocol';

const NAMES = [
  'Smith', 'Jones', 'Brown', 'Johnson', 'Jackson', 'Thompson', 'White', 'Miller', 'Taylor', 'Wilson', 'Clark', 'Walker', 'Young', 'Hall', 'King', 'Wright',
  'Baker', 'Carter', 'Cooper', 'Reed', 'Bailey', 'Bell', 'Ward', 'Gray', 'Brooks', 'Price', 'Bennett', 'Wood', 'Ross', 'Foster', 'Hayes', 'Ford',
  'Hunter', 'Mason', 'Stone', 'Palmer', 'Webb', 'Lane', 'Fox', 'Knight', 'Marsh', 'Drake', 'Frost', 'Hale', 'Quinn', 'Sharp', 'Vance', 'West',
];

/** A name that no run has; when all are taken, that of the run that was at work longest ago. Two at work never share one. */
export function agentName(sessions: Iterable<Pick<Session, 'title' | 'state' | 'updatedAt'>>): string {
  const last = new Map<string, number>();
  for (const s of sessions) {
    const at = s.state === 'starting' || s.state === 'running' || s.state === 'waiting' ? Infinity : s.updatedAt;
    last.set(s.title, Math.max(last.get(s.title) ?? 0, at));
  }
  for (let round = 1; ; round++) {
    const names = NAMES.map((n) => `Agent ${n}${round > 1 ? ` ${round}` : ''}`), free = names.find((n) => !last.has(n));
    if (free) return free;
    const oldest = names.reduce((a, b) => (last.get(b)! < last.get(a)! ? b : a));
    if (last.get(oldest)! < Infinity) return oldest;
  }
}
