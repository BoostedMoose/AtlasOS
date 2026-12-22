// Todos (optionally attached to a project) and reminders with a due time. A due reminder becomes an
// attention item of kind `reminder` and a push notification; "In 1 hour" on it sets it again.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json } from '@atlas/protocol';
import { DATA_DIR, ROOT } from '../../kernel/config.ts';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import { newId, slug } from '../../kernel/store.ts';
import { localIso, parseWhen, relative, schedule } from './time.ts';

interface TodoRow { id: string; text: string; project: string | null; done: number; created: number; done_at: number | null }
interface ReminderRow { id: string; text: string; due: number; created: number; state: string; attention: string | null; project: string | null; fired_at: number | null }

const SNOOZE_MS = 60 * 60_000;
/** done todos stay in the default list this long */
const RECENT_DONE_MS = 3 * 86_400_000;

function setupTodos(ctx: ModuleContext) {
  const { db, store } = ctx;
  db.migrate('todos', [
    `CREATE TABLE todos (id TEXT PRIMARY KEY, text TEXT NOT NULL, project TEXT, done INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, done_at INTEGER);
     CREATE TABLE reminders (id TEXT PRIMARY KEY, text TEXT NOT NULL, due INTEGER NOT NULL, created INTEGER NOT NULL,
       state TEXT NOT NULL, attention TEXT, project TEXT, fired_at INTEGER);
     CREATE INDEX reminders_state ON reminders (state, due);`,
  ]);

  // Todos and reminders are the owner's content, so they also live in a plain file next to the settings.
  // The database is only the working copy: an empty database is refilled from the file.
  // a server running on a separate data folder (tests) keeps its file there and never touches the owner's
  const file = process.env.ATLAS_TODOS ?? join(process.env.ATLAS_DATA ? DATA_DIR : ROOT, 'todos.json');
  const TODO_COLS = ['id', 'text', 'project', 'done', 'created', 'done_at'];
  const REMINDER_COLS = ['id', 'text', 'due', 'created', 'state', 'attention', 'project', 'fired_at'];
  const empty = !db.get('SELECT 1 FROM todos LIMIT 1') && !db.get('SELECT 1 FROM reminders LIMIT 1');
  if (empty && existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { todos?: Record<string, unknown>[]; reminders?: Record<string, unknown>[] };
      db.tx(() => {
        for (const t of saved.todos ?? []) db.run(`INSERT OR IGNORE INTO todos (${TODO_COLS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?)`, ...TODO_COLS.map((c) => t[c] ?? null));
        // an attention item from before does not exist any more: a fired reminder comes due again
        for (const r of saved.reminders ?? []) db.run(`INSERT OR IGNORE INTO reminders (${REMINDER_COLS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, ...REMINDER_COLS.map((c) => (c === 'attention' ? null : c === 'state' && r[c] === 'fired' ? 'pending' : r[c] ?? null)));
      });
      ctx.log.info(`restored ${saved.todos?.length ?? 0} todos and ${saved.reminders?.length ?? 0} reminders from todos.json`);
      store.clear('todos:read');
    } catch (e) {
      store.notice('todos.json could not be read', `${(e as Error).message}. Todos and reminders start empty; the file is left as it is.`, undefined, { level: 1, key: 'todos:read' });
    }
  }
  let written = existsSync(file) ? readFileSync(file, 'utf8') : '';
  // a notice from before a restart is settled by the first successful write
  let unsaved = [...store.attention.values()].some((a) => a.key === 'todos:write');
  const saveFile = () => {
    const text = JSON.stringify({
      todos: db.all('SELECT * FROM todos ORDER BY created'),
      reminders: db.all("SELECT * FROM reminders WHERE state IN ('pending', 'fired') ORDER BY due"),
    }, null, 2) + '\n';
    try {
      if (text !== written) writeFileSync(file, text);
      written = text;
      if (unsaved) { unsaved = false; store.clear('todos:write'); }
    } catch (e) {
      if (unsaved) return;
      unsaved = true;
      ctx.log.warn('todos.json not written:', (e as Error).message);
      store.notice('Todos and reminders are not being saved', `${file} could not be written (${(e as Error).message}). They still work, but only the database holds the latest changes. AtlasOS keeps trying.`, undefined, { level: 1, key: 'todos:write' });
    }
  };
  const saver = setInterval(saveFile, 5000);
  ctx.onStop(() => { clearInterval(saver); saveFile(); });

  /** thing id of a project reference; null for none */
  function projectRef(ref: Json | undefined): string | null {
    if (ref === undefined || ref === null || ref === '') return null;
    const s = String(ref);
    const projects = ctx.use('projects');
    if (projects) {
      const thing = projects.resolve(s);
      if (!thing) throw new ActionError(`Project "${s}" was not found. project.list shows the names.`);
      return thing.id;
    }
    return s.startsWith('project:') ? s : `project:${slug(s)}`;
  }

  const projectName = (id: string | null) => (id ? store.things.get(id)?.name ?? id.replace(/^project:/, '') : null);

  const todoOut = (t: TodoRow) => ({
    id: t.id, text: t.text, project: t.project, projectName: projectName(t.project), done: !!t.done, createdAt: t.created, doneAt: t.done_at,
  });

  function findTodo(ref: Json | undefined, openOnly: boolean): TodoRow {
    const s = String(ref ?? '').trim();
    const byId = db.get<TodoRow>('SELECT * FROM todos WHERE id = ?', s);
    if (byId) return byId;
    const rows = db.all<TodoRow>(`SELECT * FROM todos ${openOnly ? 'WHERE done = 0' : ''} ORDER BY created DESC`)
      .filter((t) => t.text.toLowerCase().includes(s.toLowerCase()));
    if (rows.length === 1 && s.length >= 3) return rows[0];
    if (!rows.length || s.length < 3) throw new ActionError(`No ${openOnly ? 'open ' : ''}todo matches "${s}". todo.list shows the ids.`);
    throw new ActionError(`"${s}" matches ${rows.length} todos: ${rows.slice(0, 5).map((t) => `${t.id} "${t.text}"`).join('; ')}. Use the id.`);
  }

  // ── reminders ──

  const reminderOut = (r: ReminderRow) => ({
    id: r.id, text: r.text, when: localIso(r.due), in: relative(r.due), state: r.state, project: r.project, projectName: projectName(r.project),
  });

  function findReminder(ref: Json | undefined): ReminderRow {
    const s = String(ref ?? '').trim();
    const byId = db.get<ReminderRow>('SELECT * FROM reminders WHERE id = ?', s);
    if (byId) return byId;
    const rows = db.all<ReminderRow>("SELECT * FROM reminders WHERE state IN ('pending', 'fired') ORDER BY due")
      .filter((r) => r.text.toLowerCase().includes(s.toLowerCase()));
    if (rows.length === 1 && s.length >= 3) return rows[0];
    if (!rows.length || s.length < 3) throw new ActionError(`No reminder matches "${s}". reminder.list shows the ids.`);
    throw new ActionError(`"${s}" matches ${rows.length} reminders: ${rows.slice(0, 5).map((r) => `${r.id} "${r.text}"`).join('; ')}. Use the id.`);
  }

  function fire(r: ReminderRow, now: number) {
    const late = now - r.due > 5 * 60_000;
    const { item } = store.ask({
      kind: 'reminder', key: `reminder:${r.id}`, level: 1, title: r.text, thing: r.project ?? undefined,
      detail: `Reminder for ${localIso(r.due).replace('T', ' ')}${late ? ' (AtlasOS was not running then)' : ''}.`,
      options: [{ id: 'done', label: 'Done', style: 'primary' }, { id: 'snooze', label: 'In 1 hour', style: 'plain' }],
      data: { reminder: r.id, due: r.due },
    });
    db.run("UPDATE reminders SET state = 'fired', attention = ?, fired_at = ? WHERE id = ?", item.id, now, r.id);
    store.emit('reminder.fired', { thing: r.project ?? undefined, text: r.text, data: { id: r.id } });
  }

  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  function tick() {
    clearTimeout(timer);
    if (stopped) return;
    const now = Date.now();
    const pending = db.all<ReminderRow>("SELECT * FROM reminders WHERE state = 'pending'");
    const { due, waitMs } = schedule(pending, now);
    for (const id of due) {
      const r = pending.find((x) => x.id === id)!;
      try { fire(r, now); } catch (e) { ctx.log.error('reminder failed', e); }
    }
    timer = setTimeout(tick, waitMs);
  }
  ctx.onStop(() => { stopped = true; clearTimeout(timer); });

  store.on('attention.resolved', (ev) => {
    const id = ev.data?.id;
    if (typeof id !== 'string') return;
    const r = db.get<ReminderRow>('SELECT * FROM reminders WHERE attention = ?', id);
    if (!r || r.state !== 'fired') return;
    if (ev.data?.resolution === 'snooze') {
      db.run("UPDATE reminders SET state = 'pending', due = ?, attention = NULL WHERE id = ?", Date.now() + SNOOZE_MS, r.id);
      tick();
    } else {
      db.run("UPDATE reminders SET state = 'done' WHERE id = ?", r.id);
    }
  });

  // ── actions ──

  ctx.action({
    name: 'todo.add',
    description: 'Add a todo for the owner, optionally attached to a project.',
    params: {
      type: 'object',
      properties: { text: { type: 'string', description: 'the todo' }, project: { type: 'string', description: 'optional project name or id' } },
      required: ['text'],
    },
    handler: (p) => {
      const t: TodoRow = { id: newId('todo'), text: String(p.text).trim(), project: projectRef(p.project), done: 0, created: Date.now(), done_at: null };
      db.run('INSERT INTO todos (id, text, project, done, created) VALUES (?, ?, ?, 0, ?)', t.id, t.text, t.project, t.created);
      store.emit('todo.added', { thing: t.project ?? undefined, text: t.text, data: { id: t.id } });
      return todoOut(t);
    },
  });

  ctx.action({
    name: 'todo.list',
    description: 'List todos, open first (done ones of the last days too), optionally of one project.',
    params: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'optional project name or id' },
        all: { type: 'boolean', description: 'include all done todos' },
      },
    },
    handler: (p) => {
      const project = projectRef(p.project);
      const rows = db.all<TodoRow>(
        `SELECT * FROM todos WHERE (? IS NULL OR project = ?) AND (done = 0 OR ? OR done_at > ?) ORDER BY done, created DESC LIMIT 300`,
        project, project, p.all ? 1 : 0, Date.now() - RECENT_DONE_MS,
      );
      return rows.map(todoOut);
    },
  });

  ctx.action({
    name: 'todo.done',
    description: 'Mark a todo as done.',
    params: { type: 'object', properties: { id: { type: 'string', description: 'todo id, or a unique part of its text' } }, required: ['id'] },
    handler: (p) => {
      const t = findTodo(p.id, true);
      const now = Date.now();
      db.run('UPDATE todos SET done = 1, done_at = ? WHERE id = ?', now, t.id);
      store.emit('todo.done', { thing: t.project ?? undefined, text: t.text, data: { id: t.id } });
      return todoOut({ ...t, done: 1, done_at: now });
    },
  });

  ctx.action({
    name: 'todo.remove',
    description: 'Remove a todo entirely.',
    params: { type: 'object', properties: { id: { type: 'string', description: 'todo id, or a unique part of its text' } }, required: ['id'] },
    handler: (p) => {
      const t = findTodo(p.id, false);
      db.run('DELETE FROM todos WHERE id = ?', t.id);
      return { removed: t.id, text: t.text };
    },
  });

  ctx.action({
    name: 'reminder.set',
    description: 'Remind the owner at a time (push notification and an item in the attention list).',
    params: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'what to remind of' },
        when: { type: 'string', description: 'local time, ISO like 2026-12-22T09:00, or "in 20 minutes"' },
        project: { type: 'string', description: 'optional project name or id' },
      },
      required: ['text', 'when'],
    },
    handler: (p) => {
      const now = Date.now();
      const when = parseWhen(String(p.when), now);
      if (!when.ok) throw new ActionError(when.error);
      if (when.at < now - 60_000) throw new ActionError(`${localIso(when.at).replace('T', ' ')} has already passed. Give a time in the future.`);
      const r: ReminderRow = {
        id: newId('rem'), text: String(p.text).trim(), due: when.at, created: now, state: 'pending', attention: null, project: projectRef(p.project), fired_at: null,
      };
      db.run('INSERT INTO reminders (id, text, due, created, state, project) VALUES (?, ?, ?, ?, ?, ?)', r.id, r.text, r.due, r.created, r.state, r.project);
      store.emit('reminder.set', { thing: r.project ?? undefined, text: r.text, data: { id: r.id, due: r.due } });
      tick();
      return reminderOut(r);
    },
  });

  ctx.action({
    name: 'reminder.list',
    description: 'List reminders that are still to come or waiting to be acknowledged.',
    handler: () => db.all<ReminderRow>("SELECT * FROM reminders WHERE state IN ('pending', 'fired') ORDER BY due LIMIT 200").map(reminderOut),
  });

  ctx.action({
    name: 'reminder.cancel',
    description: 'Cancel a reminder.',
    params: { type: 'object', properties: { id: { type: 'string', description: 'reminder id, or a unique part of its text' } }, required: ['id'] },
    handler: (p, caller) => {
      const r = findReminder(p.id);
      if (r.state !== 'pending' && r.state !== 'fired') throw new ActionError(`The reminder "${r.text}" is already ${r.state}.`);
      if (r.state === 'fired' && caller.kind !== 'owner' && caller.kind !== 'system') {
        throw new ActionError(`The reminder "${r.text}" has already come due and waits in the attention list; only the owner closes it there.`);
      }
      db.run("UPDATE reminders SET state = 'cancelled' WHERE id = ?", r.id);
      if (r.attention) store.withdrawAttention(r.attention);
      tick();
      return { cancelled: r.id, text: r.text };
    },
  });

  return { start: tick };
}

let startScheduler: (() => void) | undefined;

export default defineModule({
  id: 'todos',
  name: 'Todos and reminders',
  description: 'Todos (optionally per project) and reminders that notify the owner when due.',
  setup(ctx) {
    startScheduler = setupTodos(ctx).start;
  },
  ready() {
    // reminders that came due while the server was off fire once every module (the notifier too) is ready
    startScheduler?.();
  },
});
