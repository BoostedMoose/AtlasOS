// The menu of a thing on the map (right click, long press, or the menu key for what is selected): what can be done with it
// here and now. A small window at the pointer, a sheet from below on the phone. Only entries that work are in it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Thing } from '@atlas/protocol';
import { openArtifact } from '../artifact/store.ts';
import { openSettings } from '../panels/settings/nav.ts';
import { useAtlas } from '../state.ts';
import { DispatchForm, hasTask } from '../ui/dispatch.tsx';
import { attr, CloseIcon, copyText, cx, fire, go, Icon, openApp, openPanel } from '../ui/index.tsx';
import { openConversation, openRun } from '../ui/talk.ts';
import { stateOf } from '../ui/things.tsx';
import { currentView, follow, useMapView } from './mapview.ts';
import { PIN } from './MapTrail.tsx';
import { flyTo, folderOf, pinAt, readable, togglePin } from './nav.ts';
import { showInFiles, thingOf } from './overlay.ts';

interface Entry { label: string; icon: string; run: () => unknown; /** asks once more before it does it */ sure?: string; /** stands apart from the ones above */ part?: boolean; /** the menu stays, with something else in it */ stay?: boolean }

const I = {
  go: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8v.01', files: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  agent: 'M12 5v14M5 12h14', edit: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16', out: 'M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1', follow: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v4M12 18v4M2 12h4M18 12h4', talk: 'M4 5h16v11H9l-5 4z', stop: 'M6 6h12v12H6z', pause: 'M8 5v14M16 5v14', close: 'M4 5h16v4H4zM6 9v10h12V9M10 13h4', start: 'M7 5l12 7-12 7z', plus: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 10.5v5M9.5 13h5',
};

const KIND: Record<string, string> = { pin: 'Pinned folder', place: 'Folder', area: 'Folder', core: 'Atlas', knowledge: 'Knowledge', subagent: 'Subagent' };
const LIVE = new Set(['starting', 'running', 'waiting']);

/** the project a folder or file lies in */
function projectOf(t: Thing): Thing | undefined {
  for (let p: Thing | undefined = t, i = 0; p && i < 20; i++) {
    if (p.kind === 'project') return p;
    if (p.kind === 'pin') return thingOf(attr(p, 'target'))?.kind === 'project' ? thingOf(attr(p, 'target')) : undefined;
    p = thingOf(p.parent);
  }
  return undefined;
}

const copy = (text: string) => copyText(text).then((ok) => useAtlas.getState().toast(ok ? 'Copied' : 'The browser did not let AtlasOS copy that', ok ? 'ok' : 'warn'));

function entriesFor(t: Thing, startAgent: () => void): Entry[] {
  const { things, sessions, actions } = useAtlas.getState();
  const can = (name: string) => actions.some((a) => a.name === name);
  const { following } = useMapView.getState();
  if (t.kind === 'agent' || t.kind === 'subagent') {
    const agent = t.kind === 'subagent' ? thingOf(t.parent) ?? t : t;
    const id = attr(agent, 'session') ?? agent.id.replace(/^agent:/, ''), s = sessions[id];
    return [
      ...(following === agent.id ? [{ label: 'Stop following', icon: I.follow, run: () => follow(null) }] : !s || LIVE.has(s.state) ? [{ label: 'Follow', icon: I.follow, run: () => follow(agent.id) }] : []),
      ...(s ? [{ label: 'Open conversation', icon: I.talk, run: () => openRun(id) }] : []),
      ...(agent.parent && things[agent.parent] ? [{ label: `Go to ${things[agent.parent].name}`, icon: I.go, run: () => flyTo(agent.parent!) }] : []),
      ...(s?.controllable && LIVE.has(s.state) && !s.paused && !s.mandate && can('agent.pause') ? [{ label: 'Pause', icon: I.pause, part: true, run: () => fire('agent.pause', { session: id }, 'It pauses when the step that runs now is done') }] : []),
      ...(s?.paused && !LIVE.has(s.state) ? [{ label: 'Continue', icon: I.start, part: true, run: () => fire('agent.goOn', { session: id }) }] : []),
      ...(s && !LIVE.has(s.state) && !s.closed ? [{ label: 'Close', icon: I.close, part: !s.paused, run: () => fire('agent.close', { session: id }, 'Closed. It stands under Closed in History') }] : []),
      ...(s?.controllable && LIVE.has(s.state) && can('agent.stop') ? [{ label: 'Stop', sure: 'Stop it now?', icon: I.stop, part: !!s.paused || !!s.mandate || !can('agent.pause'), run: () => fire('agent.stop', { session: id }, 'Run ended') }] : []),
    ];
  }
  if (t.kind === 'core') return [{ label: 'Open conversation', icon: I.talk, run: () => openConversation({ kind: 'core' }) }];
  if (t.kind === 'app') {
    const st = stateOf(t), url = attr(t, 'url'), startable = attr<boolean>(t, 'startable') !== false;
    return [
      ...(url ? [{ label: st === 'running' || !startable ? 'Open' : 'Start and open', icon: I.out, run: () => openApp(t) }] : []),
      ...(startable && (st === 'stopped' || st === 'bad') ? [{ label: 'Start', icon: I.start, run: () => fire('app.start', { app: t.id }) }] : []),
      { label: 'Details and log', icon: I.info, run: () => go(t.id) },
      ...(url ? [{ label: 'Copy address', icon: I.copy, run: () => copy(url) }] : []),
      ...(startable && st === 'running' ? [{ label: 'Stop', sure: 'Stop it now?', icon: I.stop, part: true, run: () => fire('app.stop', { app: t.id }) }] : []),
    ];
  }
  const folder = folderOf(t), path = folder ?? attr(t, 'path');
  if (!path || (!folder && t.kind !== 'file')) return [{ label: 'Go there', icon: I.go, run: () => flyTo(t.id) }, { label: 'Details', icon: I.info, run: () => go(t.id) }];
  const known = readable(path, things);
  const target = t.kind === 'pin' ? attr(t, 'target') : undefined, pinned = !!folder && !!pinAt(things, folder);
  const inStore = target ?? (things[t.id] && t.kind !== 'pin' ? t.id : undefined);
  return [
    ...(folder ? [{ label: 'Zoom in here', icon: I.go, run: () => flyTo(t.id) }] : known ? [{ label: 'Open', icon: I.out, run: () => openArtifact({ kind: 'file', path }) }] : []),
    ...(folder && can(pinned ? 'map.unpin' : 'map.pin') ? [{ label: pinned ? 'Unpin from the overview' : 'Pin to the overview', icon: PIN, run: () => togglePin(folder) }] : []),
    ...(inStore || !folder ? [{ label: 'Details', icon: I.info, run: () => go(inStore ?? t.id) }] : []),
    ...(projectOf(t) ? [{ label: t.kind === 'file' ? 'Give it to an agent' : 'Start an agent here', icon: I.agent, part: true, stay: true, run: startAgent }] : []),
    ...(known ? [
      { label: folder ? 'Open in Files' : 'Show in Files', icon: I.files, part: !projectOf(t), run: () => (folder && inStore ? openPanel('files', inStore) : showInFiles(path)) },
      ...(can('file.open') ? [{ label: 'Open in the editor', icon: I.edit, run: () => fire('file.open', { path }) }] : []),
      ...(can('file.reveal') ? [{ label: 'Show in the file manager', icon: I.out, run: () => fire('file.reveal', { path }) }] : []),
    ] : t.kind !== 'drive' ? [{ label: 'Add a folder to AtlasOS', icon: I.plus, part: true, run: () => openSettings('places', 'add') }] : []),
    { label: 'Copy path', icon: I.copy, run: () => copy(path) },
  ];
}

const shut = () => useMapView.setState({ menu: null });

/** The menu key (or Shift + F10) opens the menu of what is selected, in the middle of the map. */
function useMenuKey() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const { selected } = useAtlas.getState();
      if (!selected || !currentView() || !(e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) || (e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
      e.preventDefault();
      useMapView.setState({ menu: { thing: selected, x: innerWidth / 2 - 120, y: innerHeight / 3 } });
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
}

export function MapMenu() {
  const menu = useMapView((s) => s.menu);
  useMenuKey();
  // an agent that ends, a folder that goes: its menu goes with it
  const there = useAtlas((s) => !!menu && !!(s.things[menu.thing] ?? thingOf(menu.thing)));
  return menu && there ? <Menu key={`${menu.thing}:${menu.x}:${menu.y}`} {...menu} /> : null;
}

function Menu({ thing: id, x, y }: { thing: string; x: number; y: number }) {
  const t = thingOf(id)!;
  const [agent, setAgent] = useState(false);
  const [sure, setSure] = useState<string | null>(null);
  const [list] = useState(() => entriesFor(t, () => setAgent(true)));
  const box = useRef<HTMLDivElement>(null);
  const path = folderOf(t) ?? attr(t, 'path'), project = projectOf(t)?.id;
  const [at, setAt] = useState({ x, y });
  useLayoutEffect(() => {
    const el = box.current!, m = 8;
    const place = () => setAt({ x: Math.max(m, Math.min(x, innerWidth - el.offsetWidth - m)), y: Math.max(m, Math.min(y, innerHeight - el.offsetHeight - m)) });
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [x, y]);
  useEffect(() => {
    const before = document.activeElement;
    // a press beside it does not take away a form somebody is writing in
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !(box.current?.querySelector('textarea') && hasTask(project))) shut(); };
    // the list of models in the form closes first
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !box.current?.querySelector('.mmenu')) { e.stopPropagation(); shut(); } };
    // the press that opened it is still on its way
    const later = setTimeout(() => addEventListener('pointerdown', out, true), 0);
    addEventListener('keydown', esc, true);
    box.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true });
    return () => {
      clearTimeout(later);
      removeEventListener('pointerdown', out, true);
      removeEventListener('keydown', esc, true);
      if (before instanceof HTMLElement && document.activeElement === document.body) before.focus({ preventScroll: true });
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const field = agent && box.current?.querySelector('textarea');
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }, [agent]);
  const move = (e: React.KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[e.key];
    if (step === undefined || agent) return;
    e.preventDefault();
    e.stopPropagation();
    const all = [...box.current!.querySelectorAll<HTMLElement>('[role=menuitem]')], i = all.indexOf(document.activeElement as HTMLElement);
    all[step === -Infinity ? 0 : step === Infinity ? all.length - 1 : (i + step + all.length) % all.length]?.focus();
  };
  const press = (e: Entry) => {
    if (e.sure && sure !== e.label) return setSure(e.label);
    if (!e.stay) shut();
    void e.run();
  };
  return (
    <div className="mmback">
      <div ref={box} className={cx('mapmenu', agent && 'form')} style={{ '--x': `${at.x}px`, '--y': `${at.y}px` } as React.CSSProperties} onKeyDown={move} onContextMenu={(e) => e.preventDefault()}>
        <div className="mmh"><b>{t.name}</b><span title={path ?? undefined}>{path ?? KIND[t.kind] ?? t.kind[0].toUpperCase() + t.kind.slice(1)}</span>{agent && <button type="button" className="ib x" onClick={shut} aria-label="Close" title="Close (Esc). What is written stays"><CloseIcon /></button>}</div>
        {agent && project ? (
          <DispatchForm project={project} {...(t.kind === 'project' || t.kind === 'pin' || !path ? {} : { context: path })} onDone={shut} />
        ) : (
          <div role="menu" aria-label={t.name}>
            {list.map((e) => (
              <button key={e.label} type="button" role="menuitem" className={cx(e.part && 'part', e.sure && 'end', sure === e.label && 'sure')} onClick={() => press(e)}>
                <Icon d={e.icon} size={15} />{sure === e.label ? e.sure : e.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
