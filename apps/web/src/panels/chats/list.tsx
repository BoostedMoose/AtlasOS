// Every conversation, as the owner looks for it: what needs me, what was pinned, then by project or by day. Old ones are
// closed or deleted from here, one by one or many at once.
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import type { Author, Chat, ModelJob, ServiceTalk, Session } from '@atlas/protocol';
import { needsYou } from '@atlas/protocol';
import { act, useAtlas } from '../../state.ts';
import { usePersisted } from './persisted.ts';
import { groupsOf } from './groups.ts';
import type { Group } from './groups.ts';
import { Btn, Chevron, Confirm, CoreMark, cx, Dot, Empty, fmtAgo, fmtDur, Icon, message, sessionName, useNow } from '../../ui/index.tsx';
import type { Tone } from '../../ui/index.tsx';
import { PROVIDER_NAMES } from '../../ui/marks.tsx';
import { modelLabel, useModels } from '../../ui/models.tsx';
import { isLive, lastAsked, shortModel, useTalk } from '../../ui/talk.ts';
import type { Conversation } from '../../ui/talk.ts';
import { jobTone } from './panes.tsx';
import { folderName } from '../agents/where.tsx';
import { notify } from '../../shell/Toasts.tsx';
import { SwipeRow } from './SwipeRow.tsx';

interface Row { key: string; to: Conversation; title: string; /** the folder or project it works in */ place?: string; about: string; path?: string; by: string; model: string; state: string; tone: Tone; group: string; at: number; since?: number; pinned: boolean; project?: string; closed?: boolean; /** at rest and the owner's to remove */ idle: boolean }

/** A further kind of conversation needs an icon here, a filter below and its rows in useRows. */
const KIND_ICON: Record<string, React.ReactNode> = {
  chat: <svg width="13" height="13" viewBox="0 0 24 24" aria-label="Chat"><path d="M4 5h16v11H9l-5 4z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /></svg>,
  run: <svg width="13" height="13" viewBox="0 0 24 24" aria-label="Agent"><path d="M12 3l2.500 4.5L19 9l-3.5 3.5.8 5L12 15.5 7.7 17.5l.8-5L5 9l4.5-1.5z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /></svg>,
  service: <svg width="13" height="13" viewBox="0 0 24 24" aria-label="Service"><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /></svg>,
};

const byWords = (by: Author | undefined) => (by === 'owner' ? 'by you' : by === 'core' ? 'by Atlas' : by === 'system' ? 'by AtlasOS' : '');

function day(ts: number, now: number): string {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const t0 = start.getTime();
  return ts >= t0 ? 'Today' : ts >= t0 - 86_400_000 ? 'Yesterday' : ts >= t0 - 6 * 86_400_000 ? 'Last 7 days' : 'Older';
}

/** Chats whose text contains the query, found by the server; null while there is nothing to ask. */
function useFound(query: string) {
  const [found, setFound] = useState<Set<string> | null>(null);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setFound(null); return; }
    let off = false;
    const t = setTimeout(() => {
      act<Chat[]>('chat.list', { query: q }).then((l) => { if (!off) setFound(new Set(Array.isArray(l) ? l.map((c) => c.id) : [])); }).catch(() => { if (!off) setFound(null); });
    }, 200);
    return () => { off = true; clearTimeout(t); };
  }, [query]);
  return found;
}

function useRows(now: number): Row[] {
  const sessions = useAtlas((s) => s.sessions);
  const chats = useAtlas((s) => s.chats);
  const things = useAtlas((s) => s.things);
  const services = useAtlas((s) => s.serviceTalks);
  const attention = useAtlas((s) => s.attention);
  const { list } = useModels();
  const today = Math.floor(now / 60_000); // groups by day; a minute is close enough
  return useMemo(() => {
    // also a run that ended with a question or a failure the owner has not settled yet
    const asking = new Set(attention.filter((a) => a.session && needsYou(a, now)).map((a) => a.session));
    const run = (s: Session): Row => {
      const live = isLive(s);
      const needs = s.state === 'waiting' || asking.has(s.id);
      const group = needs ? 'Needs you' : live ? 'Working now' : day(s.updatedAt, now);
      // the folder it works in, where the project's name does not already say it
      const name = (s.project && things[s.project]?.name) || '';
      const folder = folderName(s.cwd);
      const key = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
      const at = s.mandate ? `${name || folder} · worktree` : !name ? folder : key(name) === key(folder) ? name : `${name} (${folder})`;
      return {
        key: `r${s.id}`, to: { kind: 'run', id: s.id }, title: s.title || sessionName(s), place: at, about: lastAsked(s) ?? '', path: s.cwd, by: s.controllable ? byWords(s.startedBy) : 'outside AtlasOS',
        model: `${PROVIDER_NAMES[s.provider] ?? s.provider}${s.model ? ` ${shortModel(s.model)}` : ''}`,
        state: s.state === 'failed' ? 'failed' : needs ? 'needs you' : '', tone: s.state === 'failed' ? 'bad' : needs ? 'warn' : live ? 'ok' : 'idle',
        group, at: s.updatedAt, since: live && !needs ? s.startedAt : undefined, pinned: false, project: s.project, closed: !!s.closed, idle: !live,
      };
    };
    const chat = (c: Chat): Row => ({
      key: `c${c.id}`, to: { kind: 'chat', id: c.id }, title: c.title || 'New chat', about: '', by: byWords(c.startedBy),
      model: modelLabel(list, c), state: c.state === 'answering' ? 'writing' : '', tone: c.state === 'answering' ? 'ok' : 'idle',
      group: c.state === 'answering' ? 'Working now' : day(c.updatedAt, now), at: c.updatedAt, pinned: !!c.pinned, project: c.project ?? undefined, idle: c.state !== 'answering',
    });
    const service = (t: ServiceTalk): Row => ({
      key: `s${t.id}`, to: { kind: 'service', id: t.id }, title: t.title, about: t.name, by: '',
      model: t.via === 'mcp' ? 'used actions' : t.model === 'core' ? 'asked Atlas' : `asked ${PROVIDER_NAMES[t.model ?? ''] ?? t.model}`,
      state: t.running ? 'answering' : '', tone: t.running ? 'ok' : 'idle', group: t.running ? 'Working now' : day(t.updatedAt, now), at: t.updatedAt, pinned: false, idle: false,
    });
    return [...Object.values(sessions).map(run), ...Object.values(chats).map(chat), ...Object.values(services).map(service)];
  }, [sessions, chats, things, services, attention, list, today]); // eslint-disable-line react-hooks/exhaustive-deps
}

const same = (a: Conversation | null, b: Conversation) => !!a && a.kind === b.kind && (!('id' in a) || a.id === (b as { id: string }).id);

/** `under`: the heading it stands under, which need not be said again. `picked`: while several are chosen, a click chooses instead of opening. */
function RowButton({ r, now, under, picked, pick }: { r: Row; now: number; under?: string; picked?: boolean; pick?: () => void }) {
  const on = useTalk((s) => same(s.open, r.to));
  return (
    <button type="button" className={cx('crow', pick ? picked && 'on' : on && 'on')} aria-current={(!pick && on) || undefined} role={pick ? 'checkbox' : undefined} aria-checked={pick ? !!picked : undefined} disabled={!!pick && !r.idle}
      onClick={pick ?? (() => useTalk.getState().show(r.to))} title={pick && !r.idle ? 'Still working' : r.path ? `${r.title}\n${r.path}` : r.title}>
      <span className={cx('k', r.tone)}>{pick ? <span className={cx('cbox', picked && 'on')}>{picked && <Icon size={11} d="M5 12l5 5 9-10" />}</span> : KIND_ICON[r.to.kind]}</span>
      <span className="n">{r.title}</span>
      <span className={cx('e', r.tone === 'warn' && 'warn', r.tone === 'bad' && 'bad', r.tone === 'ok' && 'tt')}>{r.state || (r.since ? fmtDur(now - r.since) : fmtAgo(r.at, now).replace(' ago', ''))}</span>
      <span className="d">{[r.place !== under && r.place, r.about, r.model, r.by].filter(Boolean).join(' · ')}</span>
    </button>
  );
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** One after the other; what could not be done is said once at the end. */
async function forAll(rows: Row[], one: (r: Row) => Promise<unknown>, done?: string) {
  let failed = 0, why = '';
  for (const r of rows) { try { await one(r); } catch (e) { failed++; why = message(e); } }
  const { toast } = useAtlas.getState();
  if (failed) toast(`${failed} of ${rows.length} could not be changed: ${why}`, 'bad');
  else if (done) toast(done, 'ok');
}

const idOf = (r: Row) => (r.to as { id: string }).id;
async function deleteRows(rows: Row[], quiet = false) {
  const { open, show } = useTalk.getState();
  const shown = rows.some((r) => same(open, r.to));
  await forAll(rows, (r) => (r.to.kind === 'run' ? act('agent.delete', { session: idOf(r) }) : act('chat.delete', { chat: idOf(r) })), quiet ? undefined : rows.length === 1 ? 'Deleted' : `${rows.length} conversations deleted`);
  if (shown) show(null);
}

// ── wiped away ──

/** time to take it back; until then nothing is deleted */
const UNDO_MS = 6000;
/** rows wiped away: out of the list, and deleted once the time is up */
const useWiped = create<{ keys: Set<string> }>(() => ({ keys: new Set() }));
let wiped: Row[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

const showAgain = (rows: Row[]) => useWiped.setState((s) => ({ keys: new Set([...s.keys].filter((k) => !rows.some((r) => r.key === k))) }));
function deleteWiped() {
  clearTimeout(timer);
  const rows = wiped;
  wiped = [];
  // what could not be deleted is in the list again
  if (rows.length) void deleteRows(rows, true).finally(() => showAgain(rows));
}
function wipe(r: Row) {
  clearTimeout(timer);
  wiped = [...wiped, r];
  const rows = wiped;
  useWiped.setState((s) => ({ keys: new Set([...s.keys, r.key]) }));
  timer = setTimeout(deleteWiped, UNDO_MS);
  notify({
    key: 'wiped', tone: 'ok', ttl: UNDO_MS, t1: rows.length === 1 ? 'Deleted' : `${rows.length} conversations deleted`, t2: rows.length === 1 ? r.title : undefined,
    action: { label: 'Undo', run: () => { if (wiped !== rows) return; clearTimeout(timer); wiped = []; showAgain(rows); } },
  });
}
// put away, the phone stops the clock: then it is done at once
document.addEventListener('visibilitychange', () => { if (document.hidden) deleteWiped(); });

function whatGoes(rows: Row[]): string {
  const runs = rows.filter((r) => r.to.kind === 'run'), chats = rows.length - runs.length;
  const what = [runs.length && count(runs.length, 'agent'), chats && count(chats, 'chat')].filter(Boolean).join(' and ');
  return `Delete ${what}? This cannot be undone.${runs.length ? ' Steps and pictures go; task reports and what the agents changed in the projects stay.' : ''}${runs.some((r) => r.by === 'outside AtlasOS') ? ' Of runs from outside only the copy here goes.' : ''}`;
}

const DAY = 86_400_000;
/** Choose many: all shown, by age, or what is closed; then close or delete them together. */
function Many({ rows, picked, set, now }: { rows: Row[]; picked: Set<string>; set: (next: Set<string> | null) => void; now: number }) {
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const free = rows.filter((r) => r.idle);
  const chosen = free.filter((r) => picked.has(r.key));
  const open = chosen.filter((r) => r.to.kind === 'run' && !r.closed);
  const take = (which: (r: Row) => boolean) => { setAsk(false); set(new Set(free.filter(which).map((r) => r.key))); };
  // by age: what is pinned or needs an answer is not old
  const older = (days: number) => (r: Row) => !r.pinned && r.group !== 'Needs you' && now - r.at > days * DAY;
  const run = async (what: Promise<unknown>) => { setBusy(true); await what; setBusy(false); set(null); };
  return (
    <div className="cmany" role="group" aria-label="Choose several">
      <div className="acts">
        <Btn sm kind="ghost" onClick={() => take(() => true)}>All</Btn>
        <Btn sm kind="ghost" onClick={() => take(older(7))}>Older than a week</Btn>
        <Btn sm kind="ghost" onClick={() => take(older(30))}>Older than a month</Btn>
        {free.some((r) => r.closed) && <Btn sm kind="ghost" onClick={() => take((r) => !!r.closed)}>Closed</Btn>}
      </div>
      {ask && chosen.length ? <Confirm label={busy ? 'Deleting…' : 'Delete'} text={whatGoes(chosen)} onCancel={() => setAsk(false)} onGo={() => { if (!busy) void run(deleteRows(chosen)); }} /> : (
        <div className="acts">
          <span className="n">{chosen.length} chosen</span>
          <Btn sm disabled={!open.length || busy} title="Done with them: they end and stand under Closed. Nothing is deleted" onClick={() => void run(forAll(open, (r) => act('agent.close', { session: idOf(r) }), `${count(open.length, 'agent')} closed`))}>Close{open.length ? ` ${open.length}` : ''}</Btn>
          <Btn sm kind="warn" disabled={!chosen.length || busy} onClick={() => setAsk(true)}>Delete{chosen.length ? ` ${chosen.length}` : ''}</Btn>
          <Btn sm kind="ghost" onClick={() => set(null)}>Cancel</Btn>
        </div>
      )}
    </div>
  );
}

const FIRST = 6;
/** One category: folds, and shows the newest few until more are wanted. */
function Section({ g, all, folded, fold, row }: { g: Group<Row>; all: boolean; folded: boolean; fold?: () => void; row: (r: Row, under: string) => React.ReactNode }) {
  const [max, setMax] = useState(FIRST);
  const shown = all ? g.rows : g.rows.slice(0, max);
  return (
    <section aria-label={g.title}>
      {fold ? <button type="button" className={cx('cap cgroup', g.warn && 'warn')} onClick={fold} aria-expanded={!folded}><Chevron dir={folded ? 'right' : 'down'} /><span className="gt">{g.title}</span><span className="gn">{g.rows.length}</span></button>
        : <div className={cx('cap cgroup', g.warn && 'warn')}><span className="gt">{g.title}</span></div>}
      {!folded && shown.map((r) => row(r, g.title))}
      {!folded && g.rows.length > shown.length && <button className="more" onClick={() => setMax(max + STEP)}>Show more ({g.rows.length - shown.length})</button>}
    </section>
  );
}

function Jobs({ query, now }: { query: string; now: number }) {
  const jobs = useAtlas((s) => s.jobs);
  const open = useTalk((s) => s.open);
  const list = useMemo(() => Object.values(jobs).filter((j) => !query || j.purpose.toLowerCase().includes(query)).sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || b.startedAt - a.startedAt), [jobs, query]);
  const row = (j: ModelJob) => (
    <button key={j.id} type="button" className={cx('crow', open?.kind === 'job' && open.id === j.id && 'on')} onClick={() => useTalk.getState().show({ kind: 'job', id: j.id })}>
      <span className="k"><Dot tone={jobTone(j)} /></span>
      <span className="n">{j.purpose}</span>
      <span className={cx('e', j.state === 'failed' && 'bad')}>{j.state === 'failed' ? 'failed' : fmtDur((j.endedAt ?? now) - j.startedAt)}</span>
      <span className="d">{PROVIDER_NAMES[j.provider] ?? j.provider}{j.model ? ` ${shortModel(j.model)}` : ''} · {j.state === 'running' ? 'working now' : fmtAgo(j.startedAt, now)}</span>
    </button>
  );
  return (
    <>
      <div className="chint">What AtlasOS asks a model on its own: summaries, memory, suggestions. It never opens by itself.</div>
      {list.map(row)}
      {!list.length && <Empty>{query ? 'Nothing found.' : 'Nothing yet.'}</Empty>}
    </>
  );
}

const FILTERS = [['all', 'All'], ['chats', 'Chats'], ['agents', 'Agents'], ['services', 'Services'], ['jobs', 'Background']] as const;
/** the kind of conversation a filter keeps */
const KEEPS: Record<string, Conversation['kind']> = { chats: 'chat', agents: 'run', services: 'service' };
const STEP = 60;

export function ConversationList() {
  const now = useNow(1000);
  const rows = useRows(now);
  const filter = useTalk((s) => s.filter);
  const open = useTalk((s) => s.open);
  const wide = useTalk((s) => s.wide);
  const show = useTalk((s) => s.show);
  const jobsRunning = useAtlas((s) => Object.values(s.jobs).some((j) => j.state === 'running'));
  const serviceTalks = useAtlas((s) => Object.keys(s.serviceTalks).length > 0);
  const serviceRunning = useAtlas((s) => Object.values(s.serviceTalks).some((t) => t.running));
  const coreWriting = useAtlas((s) => (s.coreState ? s.coreState.busy : s.core.some((m) => m.role === 'core' && !m.done)));
  const [query, setQuery] = useState('');
  const [by, setBy] = usePersisted<'project' | 'day'>('atlas.chats.by', 'project');
  /** categories the owner folded or unfolded */
  const [folds, setFolds] = usePersisted<Record<string, boolean>>('atlas.chats.folds', {});
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  const names = useAtlas((s) => s.things);
  const found = useFound(query);
  const away = useWiped((s) => s.keys);
  const q = query.trim().toLowerCase();
  const kept = rows.filter((r) => !away.has(r.key) && (filter === 'all' ? r.to.kind !== 'service' : KEEPS[filter] === r.to.kind)
    && (!q || `${r.title} ${r.place ?? ''} ${r.about} ${r.model} ${r.by}`.toLowerCase().includes(q) || (r.to.kind === 'chat' && found?.has(r.to.id))));
  const sorted = filter === 'services' ? 'day' : by;
  const groups = useMemo(() => groupsOf(kept, sorted, (p) => names[p]?.name), [kept, sorted, names]);
  const row = (r: Row, under: string) => {
    if (picked) return <RowButton key={r.key} r={r} now={now} under={under} picked={picked.has(r.key)} pick={() => { const next = new Set(picked); if (!next.delete(r.key)) next.add(r.key); setPicked(next); }} />;
    return (
      <div key={r.key} className={cx('crowbox', r.idle && 'can')}>
        {r.idle ? <SwipeRow onAway={() => { setAsk(null); wipe(r); }}><RowButton r={r} now={now} under={under} /></SwipeRow> : <RowButton r={r} now={now} under={under} />}
        {r.idle && <button type="button" className="ib cdel" onClick={() => setAsk(ask === r.key ? null : r.key)} aria-label={`Delete ${r.title}`} title="Delete"><Icon size={14} d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /></button>}
        {ask === r.key && <Confirm label="Delete" text={whatGoes([r])} onCancel={() => setAsk(null)} onGo={() => { setAsk(null); void deleteRows([r]); }} />}
      </div>
    );
  };
  return (
    <>
      <div className="ctools">
        <div className="acts">
          <Btn kind="pri" onClick={() => show({ kind: 'new-chat' })}>New chat</Btn>
          <Btn onClick={() => show({ kind: 'new-agent' })}>New agent</Btn>
        </div>
        <input className="inp" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search titles and chats" aria-label="Search conversations" />
        <div className="seg" role="radiogroup" aria-label="Show">
          {FILTERS.filter(([id]) => id !== 'services' || serviceTalks || filter === id).map(([id, name]) => <button key={id} type="button" role="radio" aria-checked={filter === id} className={cx(filter === id && 'on')} onClick={() => { useTalk.setState({ filter: id }); setPicked(null); }}>{name}{((id === 'jobs' && jobsRunning) || (id === 'services' && serviceRunning)) && <span className="dot teal" />}</button>)}
        </div>
        {filter !== 'jobs' && filter !== 'services' && (picked ? <Many rows={kept} picked={picked} set={setPicked} now={now} /> : (
          <div className="cby">
            <span role="radiogroup" aria-label="Sort into">
              {([['project', 'By project'], ['day', 'By day']] as const).map(([id, name]) => <button key={id} type="button" role="radio" aria-checked={by === id} className={cx('lnk', by === id && 'on')} onClick={() => setBy(id)}>{name}</button>)}
            </span>
            {kept.some((r) => r.idle) && <button type="button" className="lnk" onClick={() => { setAsk(null); setPicked(new Set()); }} title="Close or delete several at once">Clean up</button>}
          </div>
        ))}
      </div>
      <div className="crows">
        {filter === 'jobs' ? <Jobs query={q} now={now} /> : (
          <>
            {!q && (filter === 'all' || filter === 'chats') && (
              <button type="button" className={cx('crow core', (open?.kind === 'core' || (!open && wide)) && 'on')} onClick={() => show({ kind: 'core' })}>
                <span className="k tt"><CoreMark /></span><span className="n">Atlas</span>{coreWriting && <span className="e tt">writing</span>}
                <span className="d">Your point of contact</span>
              </button>
            )}
            {filter === 'services' && <div className="chint">What other programs asked Atlas or a model with a key of yours. It never opens by itself.</div>}
            {groups.map((g) => (
              // what needs the owner is never folded away; a search, or choosing several, shows everything it finds
              <Section key={g.id} g={g} row={row} all={!!q || !!picked || !!g.warn} folded={!g.warn && !q && !picked && (folds[g.id] ?? !!g.aside)}
                fold={g.warn || q || picked ? undefined : () => setFolds({ ...folds, [g.id]: !(folds[g.id] ?? !!g.aside) })} />
            ))}
            {!kept.length && <Empty>{q ? 'Nothing found.' : filter === 'agents' ? 'No agent has run yet. Start one above, or ask Atlas.' : filter === 'services' ? 'Nothing yet. Services get their keys under Settings → Connections.' : filter === 'chats' ? 'No direct chats yet. A chat talks with one model, without tools on your files: start one with New chat. Claude Code and Codex sessions are under Agents.' : 'No chats yet. Start one above, or ask Atlas.'}</Empty>}
          </>
        )}
      </div>
    </>
  );
}
