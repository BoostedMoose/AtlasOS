// Building blocks of the context panel: header, relations with their origin, agents of a thing, facts.
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Json, Relation, Session, Thing } from '@atlas/protocol';
import { useAtlas } from '../../state.ts';
import { attr, Btn, Dot, Empty, fire, fmtDur, go, Og, Sec, sessionName, toneOf, useNow } from '../../ui/index.tsx';
import { lastAsked, openRun } from '../../ui/talk.ts';
import { lineNote } from '../../shell/mapview.ts';

export function Head({ cap, right }: { cap: string; right?: ReactNode }) {
  return (
    <div className="ph ctxhead">
      <span className="cap">{cap}</span>
      {right != null && <span className="r">{right}</span>}
    </div>
  );
}

const PENDING = (r: Relation) => r.status === 'pending' || (r.origin === 'suggested' && r.status !== 'active' && r.status !== 'dismissed');

export function useRelations(id: string | undefined) {
  const relations = useAtlas((s) => s.relations);
  return useMemo(() => Object.values(relations).filter((r) => r.status !== 'dismissed' && (!id || r.from === id || r.to === id)), [relations, id]);
}

export function originCounts(rels: Relation[]) {
  const n: Record<string, number> = {};
  for (const r of rels) n[r.origin] = (n[r.origin] ?? 0) + 1;
  return ['found', 'observed', 'suggested', 'declared'].filter((o) => n[o]).map((o) => `${n[o]} ${o}`).join(' · ');
}

const KIND_TEXT: Record<string, [string, string]> = {
  depends: ['depends on', 'is needed by'], references: ['references', 'is referenced by'], submodule: ['has submodule', 'is a submodule of'],
  serves: ['serves', 'is served by'], uses: ['uses', 'is used by'], handoff: ['handed off to', 'took over from'], memory: ['shares memory with', 'shares memory with'],
  cochange: ['changes with', 'changes with'], works_on: ['works on', 'is worked on by'],
};

/** note: why the map draws no line for it right now */
export function RelRow({ r, self, note }: { r: Relation; self?: string; note?: string }) {
  const things = useAtlas((s) => s.things);
  const otherId = self === r.to ? r.from : r.to;
  const fromId = self ? undefined : r.from;
  const other = things[otherId];
  const label = typeof r.attrs?.label === 'string' ? r.attrs.label : (KIND_TEXT[r.kind]?.[self === r.to ? 1 : 0] ?? r.kind);
  const name = (id: string) => things[id]?.name ?? id.replace(/^[a-z_]+:/, '');
  return (
    <div className="rel">
      <Og origin={PENDING(r) ? 'suggested' : r.origin} />
      <span style={{ display: 'flex', gap: 4, minWidth: 0 }}>
        {fromId && <><button className="ro" onClick={() => go(fromId)}>{name(fromId)}</button><span className="mu">→</span></>}
        {other ? <button className="ro" onClick={() => go(otherId)}>{other.name}</button> : <span className="ro">{name(otherId)}</span>}
      </span>
      <span className="rl">{label}</span>
      {r.evidence && <div className="ev">{r.evidence}</div>}
      {note && <div className="ev noline">No line on the map: {note}.</div>}
      {PENDING(r) && (
        <div className="acts">
          <Btn sm onClick={() => fire('relation.confirm', { id: r.id }, 'Relation confirmed')}>Confirm</Btn>
          <Btn sm kind="ghost" onClick={() => fire('relation.dismiss', { id: r.id })}>Dismiss</Btn>
        </div>
      )}
    </div>
  );
}

/**
 * Why the map draws no line for some of these relations, by relation: the map's own words (map/links-rules.ts). It depends on
 * the view, the layers and what is pointed at, so it is asked again every second while the relations are listed.
 */
function useMissingLines(rels: Relation[]): Record<string, string> {
  const [notes, setNotes] = useState<Record<string, string>>({});
  useEffect(() => {
    const ask = () => {
      const next: Record<string, string> = {};
      for (const r of rels) { const n = lineNote(r.id); if (n && !n.shown) next[r.id] = n.text; }
      setNotes((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    // the map needs a moment to fly to what was just selected
    const first = setTimeout(ask, 400), again = setInterval(ask, 1000);
    return () => { clearTimeout(first); clearInterval(again); };
  }, [rels]);
  return notes;
}

export function Relations({ id, title = 'Relations', empty = 'None detected yet.' }: { id: string; title?: string; empty?: string }) {
  const rels = useRelations(id), notes = useMissingLines(rels);
  return (
    <>
      <Sec label={title} right={originCounts(rels) || undefined} />
      {rels.length ? rels.map((r) => <RelRow key={r.id} r={r} self={id} note={notes[r.id]} />) : <Empty>{empty}</Empty>}
    </>
  );
}

export const LIVE = new Set(['starting', 'running', 'waiting']);

export function SessionLine({ s, now, showProject = true }: { s: Session; now: number; showProject?: boolean }) {
  const project = useAtlas((st) => (s.project ? st.things[s.project] : undefined));
  const open = () => {
    const id = `agent:${s.id}`;
    if (useAtlas.getState().things[id]) go(id);
    else openRun(s.id);
  };
  const live = LIVE.has(s.state);
  return (
    <button className="row" onClick={open}>
      <Dot tone={s.state === 'waiting' ? 'warn' : s.state === 'failed' ? 'bad' : live ? 'ok' : 'idle'} />
      <span style={{ minWidth: 0 }}>
        <div className="n">{sessionName(s)}<small>{s.provider}{showProject && project ? ` · ${project.name}` : ''}{s.state === 'waiting' ? ' · waiting' : ''}{s.controllable ? '' : ' · view-only'}</small></div>
        <div className="d">{s.state === 'waiting' ? <><span className="warn">waiting on you</span>{s.step ? ` · ${s.step}` : ''}</> : s.step ?? lastAsked(s) ?? (sessionName(s) !== s.title ? s.title : '')}</div>
      </span>
      <span className="e">{live ? fmtDur(now - s.startedAt) : s.state}</span>
    </button>
  );
}

export function useSessionsOf(project?: string) {
  const sessions = useAtlas((s) => s.sessions);
  return useMemo(() => Object.values(sessions)
    .filter((s) => !project || s.project === project)
    .sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting') || Number(LIVE.has(b.state)) - Number(LIVE.has(a.state)) || b.updatedAt - a.updatedAt), [sessions, project]);
}

export function AgentsHere({ project, title = 'Agents here' }: { project: string; title?: string }) {
  const now = useNow(1000);
  const all = useSessionsOf(project);
  const live = all.filter((s) => LIVE.has(s.state) || s.state === 'idle');
  const recent = all.filter((s) => !live.includes(s)).slice(0, 3);
  return (
    <>
      <Sec label={title} right={String(live.length)} />
      {live.map((s) => <SessionLine key={s.id} s={s} now={now} showProject={false} />)}
      {!live.length && <Empty>No agents running here.</Empty>}
      {recent.length > 0 && recent.map((s) => <SessionLine key={s.id} s={s} now={now} showProject={false} />)}
    </>
  );
}

export function useChildren(id: string | undefined, kind?: string) {
  const things = useAtlas((s) => s.things);
  return useMemo(() => Object.values(things).filter((t) => t.parent === id && (!kind || t.kind === kind)).sort((a, b) => a.name.localeCompare(b.name)), [things, id, kind]);
}

/** the remaining attrs, for kinds no module describes in detail */
export function AttrTable({ thing, skip = [] }: { thing: Thing; skip?: string[] }) {
  const rows = Object.entries(thing.attrs ?? {}).filter(([k, v]) => !skip.includes(k) && v !== null && v !== '' && !(Array.isArray(v) && !v.length));
  if (!rows.length) return null;
  const show = (v: Json): string => (Array.isArray(v) ? v.map(show).join(', ') : typeof v === 'object' && v ? JSON.stringify(v) : typeof v === 'number' && v > 1e12 ? new Date(v).toLocaleString() : String(v));
  return (
    <div className="kvt" style={{ marginTop: 8 }}>
      {rows.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><span className="k">{k}</span><span className="v">{show(v)}</span></div>)}
    </div>
  );
}

export const stateTone = (t: Thing) => toneOf(t.state ?? (attr(t, 'health') === 'up' ? 'running' : undefined));
