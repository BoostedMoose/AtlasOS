// Which runs end when the server does, and how the owner is told.
import type { Session } from '@atlas/protocol';
import { ActionError } from './actions.ts';

/** AtlasOS runs it, and it is in the middle of something (waiting: for an answer of the owner) */
export const atWork = (s: Session) => s.controllable && (s.state === 'starting' || s.state === 'running' || s.state === 'waiting');

const nameOf = (s: Session) => {
  const task = (s.task ?? '').replace(/\s+/g, ' ').trim();
  return `"${s.title}"${task && task !== s.title ? ` (${task.length > 80 ? `${task.slice(0, 80)}…` : task})` : ''}`;
};

/** The runs a restart would end; refuses when there are any, unless it is meant. */
export function endedBy(sessions: Iterable<Session>, force: boolean): Session[] {
  const busy = [...sessions].filter(atWork);
  if (busy.length && !force) {
    const one = busy.length === 1;
    throw new ActionError(`${one ? 'One agent is' : `${busy.length} agents are`} working and would be cut off: ${busy.map(nameOf).join(', ')}. Wait until ${one ? 'it has' : 'they have'} finished, or restart anyway.`);
  }
  return busy;
}

export const endedText = (runs: Session[]) => `${runs.map((s) => `- ${nameOf(s)}`).join('\n')}\n\nNothing they wrote is lost. Send a run a message and it goes on where it was.`;
