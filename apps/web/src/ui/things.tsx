// Widgets about things that several panels show: an app's buttons and address, a thing's recent events.
import { useEffect, useMemo, useState } from 'react';
import type { AtlasEvent, Thing } from '@atlas/protocol';
import { isDetail } from '@atlas/protocol';
import { act, api, useAtlas } from '../state.ts';
import { attr, Btn, Empty, fire, hms, message, openApp, stopApp } from './index.tsx';

export function where(app: Thing, things: Record<string, Thing>) {
  const url = attr<string>(app, 'url');
  let host = '';
  try { if (url) { const u = new URL(url); host = `${u.hostname}${u.port ? `:${u.port}` : ''}`; } } catch { /* not a URL */ }
  const machine = app.parent ? things[app.parent] : undefined;
  if (host && /^(localhost|127\.0\.0\.1)$/.test(host.split(':')[0]) && machine) host = `${(attr<string>(machine, 'host') ?? machine.name).toLowerCase()}:${host.split(':')[1] ?? ''}`;
  return host || machine?.name || '';
}

/** The symbol of an app (server: modules/apps/icons.ts), or the first letters of its name. */
export function AppSymbol({ app }: { app: Thing }) {
  const version = attr(app, 'icon');
  const [broken, setBroken] = useState<string>();
  if (version && version !== broken) return <img className="appsym" src={`/api/apps/icon?app=${encodeURIComponent(app.id)}&v=${version}`} alt="" draggable={false} onError={() => setBroken(version)} />;
  const words = app.name.split(/[\s_-]+/).filter(Boolean);
  return <span className="appsym" aria-hidden="true">{(words[1] ? words[0][0] + words[1][0] : app.name.slice(0, 2)).toUpperCase()}</span>;
}

export const stateOf = (a: Thing) => a.state ?? (attr<string>(a, 'health') === 'up' ? 'running' : 'stopped');

/** AtlasOS can start and stop it: it runs on this machine and is set up with a command. */
export const startableApp = (a: Thing) => attr<boolean>(a, 'startable') !== false;

/** Stop for a running app. The first tap asks, the second one stops it; without that it forgets the first. */
export function StopApp({ app }: { app: Thing }) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const t = setTimeout(() => setSure(false), 4000);
    return () => clearTimeout(t);
  }, [sure]);
  if (stateOf(app) === 'stopping') return <Btn sm disabled>Stopping…</Btn>;
  return <Btn sm kind={sure ? 'danger' : 'plain'} aria-label={sure ? `Stop ${app.name} now?` : `Stop ${app.name}`} onClick={() => { setSure(!sure); if (sure) return stopApp(app.id); }}>{sure ? 'Stop it now?' : 'Stop'}</Btn>;
}

/** Start / Open / Stop for one app, as the state allows. */
export function AppButtons({ app, full }: { app: Thing; full?: boolean }) {
  const st = stateOf(app);
  const startable = startableApp(app);
  if (st === 'starting' || st === 'stopping') return <Btn sm disabled>{st === 'starting' ? 'Starting…' : 'Stopping…'}</Btn>;
  if (st === 'running') {
    return (
      <div className="acts">
        <Btn sm kind={full ? 'pri' : 'ghost'} onClick={() => openApp(app)}>Open</Btn>
        {full && startable && <Btn sm kind="ghost" onClick={() => stopApp(app.id)}>Stop</Btn>}
      </div>
    );
  }
  return (
    <div className="acts">
      {startable && <Btn sm onClick={() => fire('app.start', { app: app.id })}>Start</Btn>}
      {(full || !startable) && attr(app, 'url') && <Btn sm kind="ghost" onClick={() => openApp(app)}>{startable ? 'Start & open' : 'Open'}</Btn>}
    </div>
  );
}

/** Recent events of one thing (its log as AtlasOS sees it); app.logs when the app module offers it. */
export function ThingLog({ thing, limit = 30 }: { thing: string; limit?: number }) {
  const live = useAtlas((s) => s.events);
  const hasLogs = useAtlas((s) => s.actions.some((a) => a.name === 'app.logs'));
  const [past, setPast] = useState<AtlasEvent[] | null>(null);
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // for a file or an agent the changes and tool calls are the log; for a project they would bury everything else
  const detail = /^(file|folder|agent|run):/.test(thing);
  useEffect(() => {
    let off = false;
    api<AtlasEvent[]>(`/api/events?thing=${encodeURIComponent(thing)}&limit=${limit}${detail ? '&all=1' : ''}`).then((e) => { if (!off) setPast(e); }).catch((e) => { if (!off) { setPast([]); setError(message(e)); } });
    if (hasLogs && thing.startsWith('app:')) {
      act<{ lines: string[]; note: string | null }>('app.logs', { app: thing }).then((r) => {
        if (!off) setLines(r.lines.length || !r.note ? r.lines : [r.note]);
      }).catch((e) => { if (!off) setError(message(e)); });
    }
    return () => { off = true; };
  }, [thing, limit, hasLogs, detail]);
  const events = useMemo(() => {
    const all = new Map<number, AtlasEvent>();
    for (const e of past ?? []) all.set(e.id, e);
    for (const e of live) if ((e.thing === thing || e.to === thing) && (detail || !isDetail(e))) all.set(e.id, e);
    return [...all.values()].sort((a, b) => b.ts - a.ts).slice(0, limit);
  }, [past, live, thing, limit, detail]);
  return (
    <div>
      {error && <div className="empty bad">{error}</div>}
      {lines && <pre ref={(el) => { if (el) el.scrollTop = el.scrollHeight; }} className="mono" style={{ font: '11px/1.5 var(--font-mono)', color: 'var(--color-text-2)', background: 'var(--color-ground)', border: '1px solid var(--color-line)', borderRadius: 8, padding: '6px 8px', maxHeight: 220, overflow: 'auto', whiteSpace: 'pre-wrap' }}>{lines.slice(-200).join('\n') || 'No output yet.'}</pre>}
      {events.map((e) => (
        <div key={e.id} className="evrow"><span className="ts">{hms(e.ts)}</span><span className="tx"><span className="ty">{e.type}</span>{e.text}</span></div>
      ))}
      {past && !events.length && !lines && <Empty>Nothing recorded yet.</Empty>}
    </div>
  );
}
