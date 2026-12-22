// The background calls AtlasOS makes to a model on its own (summaries, memory, suggestions, titles), kept so the
// owner can see what ran, with prompt and answer. Only the latest ones stay.
import type { ModelJob } from '@atlas/protocol';
import type { Db } from '../../kernel/db.ts';
import { newId } from '../../kernel/store.ts';
import type { Store } from '../../kernel/store.ts';
import type { ChatResult } from '../../kernel/services.ts';

export const KEEP_JOBS = 200;

export class Jobs {
  private db: Db;
  private store: Pick<Store, 'job'>;

  constructor(db: Db, store: Pick<Store, 'job'>) {
    this.db = db;
    this.store = store;
    db.migrate('local', ['CREATE TABLE model_jobs (id TEXT PRIMARY KEY, started INTEGER NOT NULL, json TEXT NOT NULL)']);
    // what was running when the server stopped did not finish
    for (const j of this.list()) if (j.state === 'running') this.save({ ...j, state: 'failed', output: 'The server stopped before this finished.', endedAt: j.startedAt });
  }

  private save(job: ModelJob) {
    this.db.run('INSERT INTO model_jobs (id, started, json) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json', job.id, job.startedAt, JSON.stringify(job));
  }

  /** newest first */
  list(limit = KEEP_JOBS): ModelJob[] {
    return this.db.all<{ json: string }>('SELECT json FROM model_jobs ORDER BY started DESC, rowid DESC LIMIT ?', limit).map((r) => JSON.parse(r.json));
  }

  /** Record a call from its start to its end; the call's own result or error is passed on. */
  async record(info: Pick<ModelJob, 'purpose' | 'provider' | 'model' | 'prompt'>, call: () => Promise<ChatResult>): Promise<ChatResult> {
    const job: ModelJob = { id: newId('job'), ...info, state: 'running', startedAt: Date.now() };
    const put = () => { this.save(job); this.store.job({ ...job }); };
    put();
    this.db.run('DELETE FROM model_jobs WHERE rowid NOT IN (SELECT rowid FROM model_jobs ORDER BY started DESC, rowid DESC LIMIT ?)', KEEP_JOBS);
    try {
      const res = await call();
      Object.assign(job, { state: 'ok', output: res.content, model: res.model ?? job.model, ...(res.reasoning ? { reasoning: res.reasoning } : {}) });
      return res;
    } catch (e) {
      Object.assign(job, { state: 'failed', output: (e as Error).message });
      throw e;
    } finally {
      job.endedAt = Date.now();
      put();
    }
  }
}
