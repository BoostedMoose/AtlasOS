// Who wrote a session's task. Only the owner's own words may name an "on request" place for an agent:
// a task Atlas wrote (perhaps steered by something it read) never opens one.
// The agent runtime records the author with every start (`agent.started`, data.by); the first start of a
// session is the dispatch that set its task, so its author is the task's author, after a restart as well.
import type { Db } from '../../kernel/db.ts';

export type TaskAuthor = 'owner' | 'core' | 'system' | 'unknown';

export class TaskAuthors {
  private db: Db;
  private known = new Map<string, TaskAuthor>();

  constructor(db: Db) {
    this.db = db;
  }

  of(session: string): TaskAuthor {
    const hit = this.known.get(session);
    if (hit) return hit;
    const row = this.db.get<{ data: string | null }>(
      "SELECT data FROM events WHERE thing = ? AND type = 'agent.started' ORDER BY id LIMIT 1", `agent:${session}`,
    );
    let by: unknown;
    try { by = row?.data ? (JSON.parse(row.data) as { by?: unknown }).by : undefined; } catch { by = undefined; }
    const author: TaskAuthor = by === 'owner' || by === 'core' || by === 'system' ? by : 'unknown';
    // an unknown author is asked again next time: the start may not be recorded yet
    if (author !== 'unknown') this.known.set(session, author);
    return author;
  }

  /** The task text that may name places for the policy: the owner's own task, else nothing. */
  ownerText(session: string, task: string): string {
    return this.of(session) === 'owner' ? task : '';
  }
}
