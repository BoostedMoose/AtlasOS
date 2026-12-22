// What connected services said and got, for the owner to read. Apart from the owner's conversation with Atlas in every
// way: own tables, and nothing here is ever given to Atlas as history, summary or memory.
import { createHash } from 'node:crypto';
import type { Json, ServerMessage, ServiceEntry, ServiceLevel, ServiceTalk } from '@atlas/protocol';
import type { Db } from '../../kernel/db.ts';
import { newId } from '../../kernel/store.ts';
import type { ChatMessage, ChatResult } from '../../kernel/services.ts';

export const KEEP_TALKS = 300;
const TEXT_CHARS = 20_000;
const PARAM_CHARS = 2000;
/** actions used over MCP within this time belong together */
const MCP_GAP_MS = 30 * 60_000;

const shorten = (params: Json | undefined): Json | undefined => {
  const text = JSON.stringify(params ?? {});
  return text.length > PARAM_CHARS ? `${text.slice(0, PARAM_CHARS)}…` : params;
};
const cut = (s: string) => (s.length > TEXT_CHARS ? `${s.slice(0, TEXT_CHARS)}\n… (${s.length - TEXT_CHARS} more characters)` : s);
const titleOf = (s: string) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > 80 ? `${t.slice(0, 79)}…` : t || 'Without text'; };

/** The API has no conversations: every request brings the whole one. This names the part both sides know already. */
function print(messages: ChatMessage[]): string {
  const h = createHash('sha256');
  for (const m of messages) {
    if (m.role === 'system') continue;
    // the text beside a call is often empty, and not every service sends it back; the ids it has to send back
    h.update(`${m.role}\0${m.tool_calls ? `calls ${m.tool_calls.map((c) => c.id).join(' ')}` : m.content.trim()}\0`);
  }
  return h.digest('hex');
}

export interface TalkLog {
  id: string;
  /** `ok` missing: it starts now; `step` ties the start to the end */
  action(name: string, params: Json, ok?: boolean, error?: string, step?: string): void;
  /** the answer so far, piece by piece */
  show(text: string): void;
  /** the whole answer; `calls`: tools of the service it is asked to run */
  answer(text: string, opts: { reasoning?: string; model?: string; calls?: ChatResult['toolCalls'] }): void;
  error(text: string): void;
  /** call once when the request is over, however it ended */
  end(): void;
}

interface Service { id: string; name: string; level?: ServiceLevel }
/** what the owner's browsers are told */
type Tell = (m: Extract<ServerMessage, { t: 'service.talk' | 'service.removed' | 'service.entry' }>) => void;
const SHOW_EVERY_MS = 120;

export class Talks {
  private db: Db;
  private now: () => number;
  private tell: Tell;
  /** talks with an answer being written, and how many */
  private running = new Map<string, number>();

  constructor(db: Db, tell: Tell = () => {}, now: () => number = Date.now) {
    this.db = db;
    this.tell = tell;
    this.now = now;
    db.migrate('gateway', [
      `CREATE TABLE gateway_talks (id TEXT PRIMARY KEY, service TEXT NOT NULL, updated INTEGER NOT NULL, tail TEXT, json TEXT NOT NULL);
       CREATE INDEX gateway_talks_updated ON gateway_talks (updated);
       CREATE TABLE gateway_entries (id TEXT PRIMARY KEY, talk TEXT NOT NULL, ts INTEGER NOT NULL, json TEXT NOT NULL);
       CREATE INDEX gateway_entries_talk ON gateway_entries (talk, ts);`,
    ]);
  }

  private save(talk: ServiceTalk, tail: string | null) {
    talk.updatedAt = this.now();
    this.db.run('INSERT INTO gateway_talks (id, service, updated, tail, json) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET updated = excluded.updated, tail = excluded.tail, json = excluded.json',
      talk.id, talk.service, talk.updatedAt, tail, JSON.stringify(talk));
    this.tell({ t: 'service.talk', talk: this.live(talk) });
  }

  private live = (talk: ServiceTalk): ServiceTalk => (this.running.has(talk.id) ? { ...talk, running: true } : talk);

  private count(talk: ServiceTalk, by: 1 | -1) {
    const n = (this.running.get(talk.id) ?? 0) + by;
    if (n > 0) this.running.set(talk.id, n); else this.running.delete(talk.id);
    if (by < 0 && this.has(talk.id)) this.tell({ t: 'service.talk', talk: this.live(talk) });
  }

  private has = (id: string) => !!this.db.get('SELECT id FROM gateway_talks WHERE id = ?', id);

  private add(talk: string, e: Omit<ServiceEntry, 'id' | 'talk' | 'ts'>, id = newId('sm')) {
    const entry: ServiceEntry = { id, talk, ts: this.now(), ...e, text: cut(e.text) };
    this.db.run('INSERT INTO gateway_entries (id, talk, ts, json) VALUES (?, ?, ?, ?)', entry.id, talk, entry.ts, JSON.stringify(entry));
    this.tell({ t: 'service.entry', entry });
  }

  /** The service sent what its own tool returned: it belongs to the call that was shown. */
  private result(talk: string, m: ChatMessage) {
    const row = this.db.get<{ json: string }>("SELECT json FROM gateway_entries WHERE talk = ? AND json_extract(json, '$.role') = 'tool' AND json_extract(json, '$.call') = ? ORDER BY ts DESC, rowid DESC LIMIT 1", talk, m.tool_call_id ?? '');
    if (!row) { this.add(talk, { role: 'service', text: `(Result of its own tool)\n${m.content}` }); return; }
    const { done: _open, ...entry } = JSON.parse(row.json) as ServiceEntry;
    entry.text = cut(m.content);
    this.db.run('UPDATE gateway_entries SET json = ? WHERE id = ?', JSON.stringify(entry), entry.id);
    this.tell({ t: 'service.entry', entry });
  }

  private prune() {
    const old = this.db.all<{ id: string }>('SELECT id FROM gateway_talks ORDER BY updated DESC LIMIT -1 OFFSET ?', KEEP_TALKS);
    for (const { id } of old) if (!this.running.has(id)) this.remove(id);
  }

  private log(talk: ServiceTalk, known: ChatMessage[]): TalkLog {
    // the text being written; an action in between ends one piece and starts the next
    let piece: { id: string; ts: number; text: string } | undefined;
    let split = false;
    let last = 0;
    let timer: NodeJS.Timeout | undefined;
    let ended = false;
    const steps = new Map<string, string>();
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      last = Date.now();
      if (piece && this.has(talk.id)) this.tell({ t: 'service.entry', entry: { ...piece, text: cut(piece.text), talk: talk.id, role: 'answer', done: false } });
    };
    const keep = (extra: Partial<ServiceEntry> = {}, whole?: string) => {
      clearTimeout(timer);
      timer = undefined;
      const text = (whole ?? piece?.text ?? '').trim();
      if (text || extra.reasoning) this.add(talk.id, { role: 'answer', text, ...extra }, piece?.id);
      piece = undefined;
    };
    // the owner may have deleted it while it was running
    const alive = () => this.has(talk.id);
    return {
      id: talk.id,
      action: (name, params, ok, error, step) => {
        if (!alive()) return;
        if (piece) { keep(); split = true; }
        const shown = shorten(params);
        const id = (step && steps.get(step)) || newId('sm');
        if (ok === undefined) {
          if (step) steps.set(step, id);
          this.tell({ t: 'service.entry', entry: { id, talk: talk.id, ts: this.now(), role: 'action', text: '', action: { name, params: shown }, done: false } });
          return;
        }
        this.add(talk.id, { role: 'action', text: error ?? '', action: { name, ok, params: shown } }, id);
        if (step) steps.delete(step);
        if (talk.via === 'mcp') this.save(talk, null);
      },
      show: (text) => {
        if (!text) return;
        piece ??= { id: newId('sm'), ts: this.now(), text: '' };
        piece.text += text;
        if (Date.now() - last >= SHOW_EVERY_MS) flush();
        else timer ??= setTimeout(flush, SHOW_EVERY_MS);
      },
      answer: (text, opts) => {
        if (!alive()) return;
        keep({ ...(opts.reasoning ? { reasoning: cut(opts.reasoning) } : {}), ...(opts.model ? { model: opts.model } : {}) }, split ? undefined : text);
        const calls = opts.calls ?? [];
        for (const c of calls) this.add(talk.id, { role: 'tool', text: '', action: { name: c.name, params: shorten(c.arguments) }, call: c.id, done: false });
        this.save(talk, print([...known, { role: 'assistant', content: text, ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.raw } })) } : {}) }]));
      },
      error: (text) => {
        if (!alive()) return;
        keep();
        this.add(talk.id, { role: 'error', text });
        // the service may send the same question again: that goes on here
        this.save(talk, print(known.slice(0, known.findLastIndex((m) => m.role === 'assistant') + 1)));
      },
      end: () => {
        clearTimeout(timer);
        if (ended || talk.via === 'mcp') return;
        ended = true;
        this.count(talk, -1);
      },
    };
  }

  /** A chat request came in: it goes on with the conversation it continues, or starts a new one. */
  chat(service: Service, model: string, messages: ChatMessage[]): TalkLog {
    const last = messages.findLastIndex((m) => m.role === 'assistant');
    const row = last < 0 ? undefined : this.db.get<{ json: string }>('SELECT json FROM gateway_talks WHERE service = ? AND tail = ? ORDER BY updated DESC LIMIT 1', service.id, print(messages.slice(0, last + 1)));
    const talk: ServiceTalk = row ? { ...(JSON.parse(row.json) as ServiceTalk), model, level: service.level } : {
      id: newId('st'), service: service.id, name: service.name, via: 'chat', model, level: service.level,
      title: titleOf(messages.findLast((m) => m.role === 'user')?.content ?? ''), createdAt: this.now(), updatedAt: this.now(),
    };
    this.count(talk, 1);
    this.db.tx(() => {
      this.save(talk, null);
      const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
      if (!row && system) this.add(talk.id, { role: 'service', text: `(Instructions it sent along)\n${system}` });
      if (!row && last >= 0) this.add(talk.id, { role: 'service', text: `(Earlier messages it sent along)\n${messages.slice(0, last + 1).filter((m) => m.role !== 'system').map((m) => `${m.role}: ${[m.content, ...(m.tool_calls ?? []).map((c) => `(calls ${c.function.name} ${c.function.arguments})`)].filter(Boolean).join(' ')}`).join('\n')}` });
      for (const m of messages.slice(last + 1)) {
        if (m.role === 'tool') this.result(talk.id, m);
        else if (m.role !== 'system') this.add(talk.id, { role: 'service', text: m.content });
      }
      if (!row) this.prune();
    });
    return this.log(talk, messages);
  }

  /** Actions a service uses with a model of its own. */
  mcp(service: Service): TalkLog {
    const row = this.db.get<{ json: string }>("SELECT json FROM gateway_talks WHERE service = ? AND updated > ? AND json_extract(json, '$.via') = 'mcp' ORDER BY updated DESC LIMIT 1", service.id, this.now() - MCP_GAP_MS);
    const talk: ServiceTalk = row ? { ...JSON.parse(row.json) as ServiceTalk, level: service.level } : {
      id: newId('st'), service: service.id, name: service.name, via: 'mcp', level: service.level, title: 'Actions used over MCP', createdAt: this.now(), updatedAt: this.now(),
    };
    this.save(talk, null);
    if (!row) this.prune();
    return this.log(talk, []);
  }

  list(service?: string, limit = 50): ServiceTalk[] {
    const rows = service
      ? this.db.all<{ json: string }>('SELECT json FROM gateway_talks WHERE service = ? ORDER BY updated DESC LIMIT ?', service, limit)
      : this.db.all<{ json: string }>('SELECT json FROM gateway_talks ORDER BY updated DESC LIMIT ?', limit);
    return rows.map((r) => this.live(JSON.parse(r.json)));
  }

  entries(talk: string): ServiceEntry[] {
    return this.db.all<{ json: string }>('SELECT json FROM gateway_entries WHERE talk = ? ORDER BY ts, rowid LIMIT 1000', talk).map((r) => JSON.parse(r.json));
  }

  remove(id: string): boolean {
    this.db.run('DELETE FROM gateway_entries WHERE talk = ?', id);
    const known = Number(this.db.run('DELETE FROM gateway_talks WHERE id = ?', id).changes) > 0;
    if (known) this.tell({ t: 'service.removed', id });
    return known;
  }
}
