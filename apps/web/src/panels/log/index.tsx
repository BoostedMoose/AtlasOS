// The event stream: what happened, newest first, filterable; each entry jumps to its thing.
import { useEffect, useMemo, useState } from 'react';
import type { AtlasEvent } from '@atlas/protocol';
import { definePanel } from '../../panels.ts';
import { api, useAtlas } from '../../state.ts';
import { cx, Empty, go, hms, message } from '../../ui/index.tsx';

const GROUPS = ['agent', 'app', 'file', 'core', 'attention', 'briefing', 'sheet', 'relation', 'memory'];

const tone = (type: string) => (/fail|error|denied|down/.test(type) ? 'bad' : /attention|waiting|limit/.test(type) ? 'warn' : /started|finished|resolved|up$/.test(type) ? 'ok' : '');

function Log() {
  const live = useAtlas((s) => s.events);
  const things = useAtlas((s) => s.things);
  const [past, setPast] = useState<AtlasEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<string | null>(null);
  const [limit, setLimit] = useState(200);

  useEffect(() => {
    let off = false;
    api<AtlasEvent[]>(`/api/events?limit=${limit}`).then((e) => { if (!off) { setPast(Array.isArray(e) ? e : []); setError(null); } }).catch((e) => { if (!off) setError(message(e)); });
    return () => { off = true; };
  }, [limit]);

  const events = useMemo(() => {
    const all = new Map<number, AtlasEvent>();
    for (const e of past) all.set(e.id, e);
    for (const e of live) all.set(e.id, e);
    const q = query.trim().toLowerCase();
    return [...all.values()]
      .filter((e) => !group || e.type.startsWith(`${group}.`))
      .filter((e) => !q || `${e.type} ${e.text ?? ''} ${e.thing ? things[e.thing]?.name ?? e.thing : ''}`.toLowerCase().includes(q))
      .sort((a, b) => b.ts - a.ts);
  }, [past, live, query, group, things]);

  const present = useMemo(() => {
    const seen = new Set<string>();
    for (const e of [...past, ...live]) seen.add(e.type.split('.')[0]);
    return [...GROUPS.filter((g) => seen.has(g)), ...[...seen].filter((g) => !GROUPS.includes(g)).sort()];
  }, [past, live]);

  return (
    <div className="cx">
      <input className="inp" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter: text, type or thing" aria-label="Filter events" />
      {present.length > 1 && (
        <div className="seg" style={{ marginTop: 8 }}>
          <button className={cx(!group && 'on')} onClick={() => setGroup(null)}>all</button>
          {present.map((g) => <button key={g} className={cx(group === g && 'on')} onClick={() => setGroup(group === g ? null : g)}>{g}</button>)}
        </div>
      )}
      {error && <div className="empty bad" style={{ marginTop: 8 }}>The history could not be loaded: {error}. Live events still arrive.</div>}
      <div style={{ marginTop: 8 }}>
        {events.map((e) => {
          const target = e.thing && things[e.thing] ? e.thing : e.to && things[e.to] ? e.to : null;
          const name = e.thing ? things[e.thing]?.name : undefined;
          return (
            <button key={e.id} className="logrow" onClick={() => target && go(target)} disabled={!target} title={new Date(e.ts).toLocaleString()} style={{ cursor: target ? 'pointer' : 'default' }}>
              <span className="ts">{hms(e.ts)}</span>
              <span className={cx('ty', tone(e.type))}>{e.type}</span>
              <span className="tx">{name && !(e.text ?? '').includes(name) ? <b>{name} </b> : null}{e.text ?? ''}{e.to && things[e.to] ? <span className="mu"> → {things[e.to].name}</span> : null}</span>
            </button>
          );
        })}
        {!events.length && <Empty>{query || group ? 'Nothing matches the filter.' : 'Nothing has happened yet. Events appear here as agents, apps and files change.'}</Empty>}
        {past.length >= limit && <button className="more" style={{ marginTop: 8 }} onClick={() => setLimit(limit + 300)}>Load older events</button>}
      </div>
    </div>
  );
}

export default definePanel({
  id: 'log',
  title: 'Log',
  slot: 'dock',
  order: 60,
  icon: 'M5 6h14M5 12h14M5 18h9',
  component: Log,
});
