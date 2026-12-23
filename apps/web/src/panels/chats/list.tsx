// Every conversation, as the owner looks for it: what needs me, what is working, what was pinned, then by day.
import { useEffect, useMemo, useState } from 'react';
import type { Author, Chat, ModelJob, ServiceTalk, Session } from '@atlas/protocol';
import { needsYou } from '@atlas/protocol';
import { act, useAtlas } from '../../state.ts';
import { Btn, CoreMark, cx, Dot, Empty, fmtAgo, fmtDur, sessionName, useNow } from '../../ui/index.tsx';
import type { Tone } from '../../ui/index.tsx';
import { PROVIDER_NAMES } from '../../ui/marks.tsx';
import { modelLabel, useModels } from '../../ui/models.tsx';
import { isLive, shortModel, useTalk } from '../../ui/talk.ts';
import type { Conversation } from '../../ui/talk.ts';
import { jobTone } from './panes.tsx';
import { folderName } from '../agents/where.tsx';

interface Row { key: string; to: Conversation; title: string; about: string; path?: string; by: string; model: string; state: string; tone: Tone; group: string; at: number; since?: number; pinned: boolean }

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
const GROUPS = ['Needs you', 'Working now', 'Pinned', 'Today', 'Yesterday', 'Last 7 days', 'Older'];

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
      const about = [at, s.task].filter(Boolean).join(' · ');
      return {
        key: `r${s.id}`, to: { kind: 'run', id: s.id }, title: s.title || sessionName(s), about, path: s.cwd, by: s.controllable ? byWords(s.startedBy) : 'outside AtlasOS',
        model: `${PROVIDER_NAMES[s.provider] ?? s.provider}${s.model ? ` ${shortModel(s.model)}` : ''}`,
        state: s.state === 'failed' ? 'failed' : needs ? 'needs you' : '', tone: s.state === 'failed' ? 'bad' : needs ? 'warn' : live ? 'ok' : 'idle',
        group, at: s.updatedAt, since: live && !needs ? s.startedAt : undefined, pinned: false,
      };
    };
    const chat = (c: Chat): Row => ({
      key: `c${c.id}`, to: { kind: 'chat', id: c.id }, title: c.title || 'New chat', about: '', by: byWords(c.startedBy),
      model: modelLabel(list, c), state: c.state === 'answering' ? 'writing' : '', tone: c.state === 'answering' ? 'ok' : 'idle',
      group: c.state === 'answering' ? 'Working now' : c.pinned ? 'Pinned' : day(c.updatedAt, now), at: c.updatedAt, pinned: !!c.pinned,
    });
    const service = (t: ServiceTalk): Row => ({
      key: `s${t.id}`, to: { kind: 'service', id: t.id }, title: t.title, about: t.name, by: '',
      model: t.via === 'mcp' ? 'used actions' : t.model === 'core' ? 'asked Atlas' : `asked ${PROVIDER_NAMES[t.model ?? ''] ?? t.model}`,
      state: t.running ? 'answering' : '', tone: t.running ? 'ok' : 'idle', group: t.running ? 'Working now' : day(t.updatedAt, now), at: t.updatedAt, pinned: false,
    });
    return [...Object.values(sessions).map(run), ...Object.values(chats).map(chat), ...Object.values(services).map(service)].sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || (b.since ?? b.at) - (a.since ?? a.at)); // what is running keeps its place while it writes
  }, [sessions, chats, things, services, attention, list, today]); // eslint-disable-line react-hooks/exhaustive-deps
}

const same = (a: Conversation | null, b: Conversation) => !!a && a.kind === b.kind && (!('id' in a) || a.id === (b as { id: string }).id);

function RowButton({ r, now }: { r: Row; now: number }) {
  const on = useTalk((s) => same(s.open, r.to));
  return (
    <button type="button" className={cx('crow', on && 'on')} aria-current={on || undefined} onClick={() => useTalk.getState().show(r.to)} title={r.path ? `${r.title}\n${r.path}` : r.title}>
      <span className={cx('k', r.tone)}>{KIND_ICON[r.to.kind]}</span>
      <span className="n">{r.title}</span>
      <span className={cx('e', r.tone === 'warn' && 'warn', r.tone === 'bad' && 'bad', r.tone === 'ok' && 'tt')}>{r.state || (r.since ? fmtDur(now - r.since) : fmtAgo(r.at, now).replace(' ago', ''))}</span>
      <span className="d">{[r.about, r.model, r.by].filter(Boolean).join(' · ')}</span>
    </button>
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
  const [max, setMax] = useState(STEP);
  const found = useFound(query);
  const q = query.trim().toLowerCase();
  const kept = rows.filter((r) => (filter === 'all' ? r.to.kind !== 'service' : KEEPS[filter] === r.to.kind)
    && (!q || `${r.title} ${r.about} ${r.model} ${r.by}`.toLowerCase().includes(q) || (r.to.kind === 'chat' && found?.has(r.to.id))));
  const shown = kept.slice(0, max);
  return (
    <>
      <div className="ctools">
        <div className="acts">
          <Btn kind="pri" onClick={() => show({ kind: 'new-chat' })}>New chat</Btn>
          <Btn onClick={() => show({ kind: 'new-agent' })}>New agent</Btn>
        </div>
        <input className="inp" type="search" value={query} onChange={(e) => { setQuery(e.target.value); setMax(STEP); }} placeholder="Search titles and chats" aria-label="Search conversations" />
        <div className="seg" role="radiogroup" aria-label="Show">
          {FILTERS.filter(([id]) => id !== 'services' || serviceTalks || filter === id).map(([id, name]) => <button key={id} type="button" role="radio" aria-checked={filter === id} className={cx(filter === id && 'on')} onClick={() => { useTalk.setState({ filter: id }); setMax(STEP); }}>{name}{((id === 'jobs' && jobsRunning) || (id === 'services' && serviceRunning)) && <span className="dot teal" />}</button>)}
        </div>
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
            {shown.map((r, i) => (
              <div key={r.key} style={{ display: 'contents' }}>
                {r.group !== shown[i - 1]?.group && <div className={cx('cap cgroup', r.group === 'Needs you' && 'warn')}>{r.group}</div>}
                <RowButton r={r} now={now} />
              </div>
            ))}
            {kept.length > max && <button className="more" onClick={() => setMax(max + STEP)}>Show more ({kept.length - max})</button>}
            {!kept.length && <Empty>{q ? 'Nothing found.' : filter === 'agents' ? 'No agent has run yet. Start one above, or ask Atlas.' : filter === 'services' ? 'Nothing yet. Services get their keys under Settings → Connections.' : filter === 'chats' ? 'No direct chats yet. A chat talks with one model, without tools on your files: start one with New chat. Claude Code and Codex sessions are under Agents.' : 'No chats yet. Start one above, or ask Atlas.'}</Empty>}
          </>
        )}
      </div>
    </>
  );
}
