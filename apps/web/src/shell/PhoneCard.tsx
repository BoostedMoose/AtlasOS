// What was tapped on the map, in brief: name, kind, state, and the few things one wants to do with it. It is the head of
// the phone's sheet; pulled up, the details stand under it.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { Item, Thing } from '@atlas/protocol';
import { openArtifact } from '../artifact/store.ts';
import { openSettings } from '../panels/settings/nav.ts';
import { api, useAtlas } from '../state.ts';
import { addPath } from '../ui/attachments.tsx';
import { attr, Btn, Chevron, CloseIcon, cx, FileIcon, fileKind, fire, fmtDur, fmtGb, fmtSize, go, Icon, openApp, openPanel, statsFor, useNow } from '../ui/index.tsx';
import { PROVIDER_NAMES, ProviderMark } from '../ui/marks.tsx';
import { lastAsked, openRun, promptsOf, shortModel } from '../ui/talk.ts';
import { stateOf } from '../ui/things.tsx';
import { SubagentsToggle } from './common.tsx';
import { useCrew } from './crew.ts';
import { follow, useMapView } from './mapview.ts';
import { folderOf, pinAt, readable, togglePin, useCan } from './nav.ts';
import { overlay, showInFiles, thingOf } from './overlay.ts';

/** the nearest thing of a kind above this one, itself included */
export function above(t: Thing | undefined, kind: string): Thing | undefined {
  for (let i = 0; t && i < 40; i++) { if (t.kind === kind) return t; t = thingOf(t.parent); }
  return undefined;
}

const MARKS: Record<string, string> = {
  machine: 'M4 5h16v11H4zM9 20h6M12 16v4', drive: 'M4 7h16v10H4zM16 12h1', project: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  app: 'M4 4h16v16H4zM4 9h16', model: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  memory: 'M6 4h12v16l-6-4-6 4z', knowledge: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z',
  pin: 'M9 3h6l-1 6 3 3H7l3-3zM12 12v9', core: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
};
const FOLDERS = new Set(['pin', 'place', 'project', 'area', 'folder']);
const KIND: Record<string, string> = { pin: 'pinned folder', place: 'folder', core: 'assistant' };

function Mark({ t, rgb }: { t: Thing; rgb?: string }) {
  if (t.kind === 'agent' || t.kind === 'subagent') return <span className="pc-mark agent" style={rgb ? { color: `rgb(${rgb})`, borderColor: `rgba(${rgb},.5)` } : undefined}><ProviderMark provider={String(attr(t, 'provider') ?? 'claude')} /></span>;
  return <span className={cx('pc-mark', t.kind === 'core' && 'core')}>{MARKS[t.kind] ? <Icon d={MARKS[t.kind]} size={20} /> : <FileIcon kind={t.kind === 'file' ? fileKind(t.name) : 'dir'} />}</span>;
}

/** What an agent was asked last: one line, opened the whole text. The session only knows how it begins; the rest is
 *  fetched when it is asked for. */
function Task({ session, brief }: { session: string; brief: string | undefined }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || text !== null) return;
    let gone = false;
    setFailed(false);
    api<Item[]>(`/api/sessions/${encodeURIComponent(session)}/items?type=user`)
      .then((items) => { if (!gone) setText(promptsOf(items).at(-1)?.text?.trim() ?? ''); })
      .catch(() => { if (!gone) setFailed(true); });
    return () => { gone = true; };
  }, [open, session, text]);
  return (
    <div className={cx('pc-task', open && 'open')}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}><span>{open ? 'Task' : brief || 'Show the task'}</span><Chevron dir={open ? 'up' : 'down'} /></button>
      {/* a finger on the text scrolls it, it does not pull the sheet */}
      {open && <div className="pc-full" tabIndex={0} role="region" aria-label="The whole task" onPointerDown={(e) => { if (e.currentTarget.scrollHeight > e.currentTarget.clientHeight) e.stopPropagation(); }}>
        {text || brief || (text === null && !failed ? 'Loading…' : '')}
        {(failed || text === '') && <small>{failed ? 'The whole text could not be loaded.' : 'The whole text of this run is no longer stored.'}</small>}
      </div>}
    </div>
  );
}

export function ThingCard({ id, t, asks, onStart, onOpen, onClose }: { id: string; t: Thing | undefined; /** its approval stands below: no need to say it twice */ asks: boolean; onStart: () => void; onOpen: () => void; onClose: () => void }) {
  const session = useAtlas((s) => (t?.kind === 'agent' || t?.kind === 'subagent' ? s.sessions[String(t.attrs.session ?? id.replace(/^agent:/, ''))] : undefined));
  const mate = useCrew().find((m) => m.id === (t?.kind === 'subagent' ? t.parent : id));
  const following = useMapView((s) => s.following) === id;
  const stats = useAtlas((s) => (t?.kind === 'machine' ? statsFor(s.stats, id) : undefined));
  const path = typeof t?.attrs.path === 'string' ? t.attrs.path : typeof t?.attrs.mount === 'string' ? t.attrs.mount : undefined;
  const folder = folderOf(t);
  const pinned = useAtlas((s) => !!folder && !!pinAt(s.things, folder));
  const canPin = useCan('map.pin');
  // the server opens only what lies in the folders the owner added
  const known = useAtlas((s) => !!path && readable(path, s.things));
  const now = useNow(1000);
  const close = <button type="button" className="ib pc-x" onClick={onClose} aria-label="Close"><CloseIcon /></button>;
  if (!t) return <div className="pcard"><div className="pc-top"><div className="pc-t"><b>Not on the map any more</b><small className="mono">{id}</small></div>{close}</div></div>;

  const project = above(t, 'project');
  const files = path && known ? () => (overlay.has(id) || t.kind === 'file' ? showInFiles(path) : openPanel('files', t.kind === 'pin' && typeof t.attrs.target === 'string' ? t.attrs.target : id)) : undefined;
  const add = path && !known && t.kind !== 'drive' && <Btn key="add" kind="pri" title="AtlasOS opens what lies in the folders you add" onClick={() => openSettings('places', 'add')}>Add a folder</Btn>;
  const pin = folder && canPin && <Btn key="pin" className={cx(pinned && 'on')} aria-pressed={pinned} title="A pinned folder stays large in the overview" onClick={() => togglePin(folder)}>{pinned ? 'Pinned' : 'Pin'}</Btn>;
  const here = project && <Btn key="start" kind={t.kind === 'project' ? 'pri' : 'plain'} onClick={onStart}>{t.kind === 'project' ? 'Start agent' : 'Start agent here'}</Btn>;

  let line: ReactNode = t.summary, facts: ReactNode[] = [], state: ReactNode = null, acts: ReactNode[] = [];
  if (t.kind === 'agent' || t.kind === 'subagent') {
    const waits = mate?.state === 'waiting' && t.kind === 'agent';
    const st = session?.state ?? t.state;
    facts = [PROVIDER_NAMES[String(attr(t, 'provider') ?? session?.provider)] ?? attr<string>(t, 'provider'), shortModel(session?.model), mate?.project ?? project?.name, session && mate && fmtDur(now - session.startedAt)];
    state = waits ? <span className="pc-st warn">waits for you</span> : st === 'failed' || st === 'bad' ? <span className="pc-st bad">failed</span> : !mate && <span className="pc-st">{st}</span>;
    line = asks ? null : mate?.action || t.summary;
    acts = [
      session && <Btn key="open" kind="pri" onClick={() => (t.kind === 'agent' ? onOpen() : openRun(session.id))}>Conversation</Btn>,
      mate && <Btn key="follow" className={cx(following && 'on')} aria-pressed={following} onClick={() => follow(following ? null : id)}>{following ? 'Following' : 'Follow'}</Btn>,
      mate && following && t.kind === 'agent' && <SubagentsToggle key="subs" />,
      project && <Btn key="project" onClick={() => go(project.id)}>To {project.name}</Btn>,
    ];
  } else if (t.kind === 'app') {
    const st = stateOf(t), can = attr<boolean>(t, 'startable') !== false;
    facts = ['app', st];
    acts = st === 'running'
      ? [<Btn key="open" kind="pri" onClick={() => openApp(t)}>Open</Btn>, can && <Btn key="stop" onClick={() => fire('app.stop', { app: t.id })}>Stop</Btn>]
      : st === 'starting' || st === 'stopping' ? [<Btn key="wait" disabled>{st === 'starting' ? 'Starting…' : 'Stopping…'}</Btn>]
      : [can && <Btn key="start" kind="pri" onClick={() => fire('app.start', { app: t.id })}>Start</Btn>, !!attr(t, 'url') && <Btn key="open" onClick={() => openApp(t)}>{can ? 'Start and open' : 'Open'}</Btn>];
  } else if (t.kind === 'file' && path) {
    facts = [fmtSize(attr<number>(t, 'size')), project?.name];
    line = <span className="mono">{path}</span>;
    acts = !known ? [add] : [
      <Btn key="open" kind="pri" onClick={() => openArtifact({ kind: 'file', path })}>Open</Btn>,
      <Btn key="files" onClick={files}>In Files</Btn>,
      <Btn key="attach" onClick={() => { addPath('core', path, t.name); openPanel('core'); }}>Attach for Atlas</Btn>,
    ];
  } else if (FOLDERS.has(t.kind) || t.kind === 'drive') {
    const used = attr<number>(t, 'usedGb'), total = attr<number>(t, 'totalGb');
    const agents = attr<number>(t, 'agents');
    facts = t.kind === 'drive' ? [attr(t, 'network') ? 'network drive' : 'drive', total && used != null ? `${fmtGb(total - used)} free of ${fmtGb(total)}` : null]
      : [KIND[t.kind] ?? t.kind, t.kind !== 'project' && project && project.id !== t.id ? `in ${project.name}` : null, agents ? `${agents} agents` : null];
    line = t.summary && t.kind !== 'drive' ? t.summary : <span className="mono">{path}</span>;
    acts = t.kind === 'project' ? [here, files && <Btn key="files" onClick={files}>Files</Btn>, pin] : [files && <Btn key="files" kind={here ? 'plain' : 'pri'} onClick={files}>Files</Btn>, add, here, pin];
  } else if (t.kind === 'machine') {
    facts = ['computer', stats ? `CPU ${Math.round(stats.cpuPct)}%` : null, stats ? `RAM ${Math.round(stats.ramUsedGb)}/${Math.round(stats.ramTotalGb)} GB` : null, stats?.gpu ? `GPU ${Math.round(stats.gpu.utilPct)}%` : null];
  } else if (t.kind === 'core') {
    facts = ['your assistant', t.state === 'running' ? 'at work' : 'ready'];
    acts = [<Btn key="talk" kind="pri" onClick={() => openPanel('core')}>Conversation</Btn>];
  } else facts = [KIND[t.kind] ?? t.kind, t.state && t.state !== 'ok' ? t.state : null];

  const buttons = acts.filter(Boolean);
  return (
    <div className="pcard">
      <div className="pc-top">
        <Mark t={t} rgb={mate?.rgb} />
        <div className="pc-t"><b title={t.name}>{session?.title && t.kind === 'agent' ? session.title : t.name}</b><small>{state}{facts.filter(Boolean).join(' · ')}</small></div>
        {close}
      </div>
      {session && t.kind === 'agent' && <Task key={`${session.id}${session.asked ?? ''}`} session={session.id} brief={lastAsked(session)} />}
      {line && <div className="pc-line">{line}</div>}
      {buttons.length > 0 && <div className="pc-acts">{buttons}</div>}
    </div>
  );
}
