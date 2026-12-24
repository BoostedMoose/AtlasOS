// Decides what is pushed and when. Level 1 goes out at once, level 2 collected for a moment, level 3 never
// (packages/protocol/src/attention.ts). In quiet hours only level 1 goes out; the rest is kept, also across a restart,
// and sent as one summary afterwards without what has been settled by then.
import { compareAttention, needsYou, pushOf } from '@atlas/protocol';
import type { AttentionItem } from '@atlas/protocol';
import type { Config } from '../../kernel/config.ts';
import type { Db } from '../../kernel/db.ts';
import { Batcher, realTimers } from './batch.ts';
import type { Timers } from './batch.ts';
import { quietUntil } from './quiet.ts';

export interface Note {
  title: string;
  body?: string;
  /** where a tap leads, as query of the app's address */
  url?: string;
  /** a later message with the same tag replaces this one on the device */
  tag?: string;
  /** seconds the push service keeps it for a device that is offline */
  ttl?: number;
  /** An approval (its id is the tag) that can be answered from the message itself, where the device shows buttons.
   *  allow: Allow and Deny. deny: only Deny, because the message does not show everything that would be allowed. */
  answer?: 'allow' | 'deny';
}

const HOUR = 3600;
const DAY = 24 * HOUR;
/** reminders and decisions still matter when the phone comes back online the next morning */
const ttlOf = (a: AttentionItem) => (a.kind === 'reminder' || a.kind === 'decision' ? DAY : HOUR);
const LABEL: Record<string, string> = { permission: 'Approval needed', question: 'Question', reminder: 'Reminder', decision: 'Decision' };
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export const urlFor = (item?: string) => `/?attention=${item ? encodeURIComponent(item) : 'all'}`;

/** One item as a message: what it is, about what, and the first line of its detail (for an approval: the command). */
export function noteFor(a: AttentionItem): Note {
  const text = typeof a.data?.command === 'string' ? a.data.command : a.detail;
  const line = text?.split('\n').find((l) => l.trim())?.trim() ?? '';
  // a plan begins with a heading
  const first = a.kind === 'reminder' ? '' : cut(a.kind === 'question' ? line.replace(/^#+\s+/, '') : line, 160);
  const label = LABEL[a.kind];
  const has = (id: string) => a.options?.some((o) => o.id === id);
  // a step of an agent, shown to its last character; a file that is changed is named, its new text is not shown
  const whole = typeof a.data?.command === 'string' && first === a.data.command.trim();
  const answer = a.kind === 'permission' && a.session && has('allow') && has('deny') ? (whole ? 'allow' as const : 'deny' as const) : undefined;
  return {
    ...(answer ? { answer } : {}),
    title: label ?? cut(a.title, 120),
    body: (label ? [cut(a.title, 120), first] : [first]).filter(Boolean).join('\n') || undefined,
    url: urlFor(a.id), tag: a.id, ttl: ttlOf(a),
  };
}

const titles = (list: string[]) => `${list.slice(0, 3).join(' · ')}${list.length > 3 ? ` · and ${list.length - 3} more` : ''}`;

/** Several items as one message, the most urgent named first. */
export function summarize(items: AttentionItem[], notes: Note[] = [], after = false): Note | undefined {
  const sorted = [...items].sort(compareAttention);
  if (!sorted.length && !notes.length) return undefined;
  if (sorted.length === 1 && !notes.length) return noteFor(sorted[0]);
  if (!sorted.length && notes.length === 1) return notes[0];
  const parts = [
    sorted.length ? `${sorted.length} thing${sorted.length === 1 ? ' needs' : 's need'} you` : '',
    notes.length ? `${notes.length} other message${notes.length === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(', ');
  return {
    title: after ? `After quiet hours: ${parts}` : parts,
    body: titles([...sorted.map((a) => cut(a.title, 80)), ...notes.map((n) => cut([n.title, n.body].filter(Boolean).join(': '), 80))]),
    url: sorted.length ? urlFor(sorted.length === 1 ? sorted[0].id : undefined) : '/',
    tag: 'atlas', ttl: Math.max(HOUR, ...sorted.map(ttlOf), ...notes.map((n) => n.ttl ?? HOUR)),
  };
}

export const HELD_TABLE = 'CREATE TABLE push_held (id INTEGER PRIMARY KEY AUTOINCREMENT, attention TEXT, note TEXT, at INTEGER NOT NULL)';

export interface AnnouncerDeps {
  db: Db;
  send(n: Note): void;
  item(id: string): AttentionItem | undefined;
  config(): Config['notifications'];
  timers?: Timers;
  now?: () => number;
}

export class Announcer {
  private d: AnnouncerDeps;
  private now: () => number;
  private timers: Timers;
  private urgent: Batcher<string>;
  private calm: Batcher<string>;
  private wake: unknown;

  constructor(d: AnnouncerDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
    this.timers = d.timers ?? realTimers;
    // the short wait turns approvals asked for together into one message and drops what is settled right away
    this.urgent = new Batcher((ids) => this.sendItems(ids), 800, 3000, this.timers, this.now);
    this.calm = new Batcher((ids) => (this.quiet() ? ids.forEach((id) => this.hold({ attention: id })) : this.sendItems(ids)), 5000, 30_000, this.timers, this.now);
  }

  private quiet() {
    return quietUntil(this.now(), this.d.config().quietHours);
  }

  /** The items that still need the owner at the moment of sending. */
  private open(ids: string[]): AttentionItem[] {
    return [...new Set(ids)].map((id) => this.d.item(id)).filter((a): a is AttentionItem => !!a && needsYou(a, this.now()));
  }

  private sendItems(ids: string[]) {
    const note = summarize(this.open(ids));
    if (note) this.d.send(note);
  }

  /** An item was put in front of the owner. */
  added(a: AttentionItem) {
    const how = pushOf(a);
    if (how === 'now') this.urgent.add(a.id);
    else if (how === 'batched') this.calm.add(a.id);
  }

  /** A message that is not an attention item. Waits for the end of quiet hours. */
  note(n: Note) {
    if (this.quiet()) this.hold({ note: n });
    else this.d.send(n);
  }

  /** An agent ended its work normally. */
  finished(run: { session: string; title: string; ms: number; project?: string }) {
    const c = this.d.config().agentFinished;
    if (!c.enabled || run.ms < c.minMinutes * 60_000) return;
    const min = Math.round(run.ms / 60_000);
    this.note({
      title: 'Agent finished', body: `${cut(run.title, 120)}${run.project ? ` · ${run.project}` : ''} · ${min} min`,
      url: `/?run=${encodeURIComponent(run.session)}`, tag: `run:${run.session}`, ttl: HOUR,
    });
  }

  private hold(x: { attention?: string; note?: Note }) {
    this.d.db.run('INSERT INTO push_held (attention, note, at) VALUES (?, ?, ?)', x.attention ?? null, x.note ? JSON.stringify(x.note) : null, this.now());
    this.schedule();
  }

  /** Send what was held once it is not quiet; call at the start and when the settings change. */
  schedule() {
    if (this.wake !== undefined) this.timers.clear(this.wake);
    this.wake = undefined;
    const rows = this.d.db.all<{ attention: string | null; note: string | null }>('SELECT attention, note FROM push_held ORDER BY id');
    if (!rows.length) return;
    const until = this.quiet();
    if (until !== null) {
      this.wake = this.timers.set(() => this.schedule(), Math.max(1000, until - this.now()));
      return;
    }
    this.d.db.run('DELETE FROM push_held');
    const note = summarize(this.open(rows.flatMap((r) => r.attention ?? [])), rows.flatMap((r) => (r.note ? [JSON.parse(r.note) as Note] : [])), true);
    if (note) this.d.send(note);
  }

  stop() {
    this.urgent.stop();
    this.calm.stop();
    if (this.wake !== undefined) this.timers.clear(this.wake);
  }
}
