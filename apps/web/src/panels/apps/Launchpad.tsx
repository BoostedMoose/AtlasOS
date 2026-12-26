// The launchpad: every app as a symbol, those of a project with a ring around it. A tap starts and opens it, a long press or a right click has the rest (MapMenu).
// Below the symbols, what runs and can be stopped here.
import { useMemo, useRef } from 'react';
import type { Thing } from '@atlas/protocol';
import { useMapView } from '../../shell/mapview.ts';
import { useAtlas } from '../../state.ts';
import { attr, Btn, cx, Empty, openApp, toneOf } from '../../ui/index.tsx';
import type { Tone } from '../../ui/index.tsx';
import { AppSymbol, startableApp, stateOf, StopApp } from '../../ui/things.tsx';
import { openSettings } from '../settings/nav.ts';
import { projectOf } from './project.ts';
import './launchpad.css';

export const GRID = 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z';
const PRESS_MS = 480;

/** The hosted apps: what is wrong first, then those of this machine. */
export function useApps() {
  const things = useAtlas((s) => s.things);
  const attention = useAtlas((s) => s.attention);
  return useMemo(() => {
    const apps = Object.values(things).filter((t) => t.kind === 'app');
    const crashed = new Set(attention.filter((a) => a.key?.startsWith('app-crash:')).map((a) => a.thing));
    const ill = (a: Thing) => (toneOfApp(a, crashed) === 'bad' ? 0 : 1);
    const rank = (a: Thing) => (a.parent && things[a.parent]?.attrs.local ? 0 : 1);
    return { things, crashed, apps: apps.sort((a, b) => ill(a) - ill(b) || rank(a) - rank(b) || a.name.localeCompare(b.name)) };
  }, [things, attention]);
}

export function toneOfApp(a: Thing, crashed: Set<string | undefined>): Tone {
  return crashed.has(a.id) || (stateOf(a) === 'running' && attr(a, 'health') === 'down') ? 'bad' : toneOf(stateOf(a));
}

export const noApps = (
  <Empty action={<Btn sm kind="ghost" onClick={() => openSettings('apps')}>Open Settings</Btn>}>
    No apps yet. Add apps in Settings, or let AtlasOS detect the ones running on this machine.
  </Empty>
);

export function Launchpad({ done }: { done: () => void }) {
  const all = useApps();
  const relations = useAtlas((s) => s.relations);
  // in the order of the alphabet: a symbol keeps its place whatever state its app is in. The model server is not an app
  // to open; it has Settings → Models.
  const apps = [...all.apps].filter((a) => a.id !== 'app:atlasos' && !attr(a, 'builtin')).sort((a, b) => a.name.localeCompare(b.name));
  if (!apps.length) return <div className="pb">{noApps}</div>;
  const running = apps.filter((a) => startableApp(a) && ['running', 'stopping'].includes(stateOf(a)));
  return (
    <>
      <div className="launchpad">{apps.map((a) => <Tile key={a.id} app={a} tone={toneOfApp(a, all.crashed)} project={projectOf(a, all.things, relations)?.name} done={done} />)}</div>
      {running.length > 0 && (
        <section className="lprun" aria-label="Running apps">
          <h3>Running</h3>
          {running.map((a) => <div key={a.id}><AppSymbol app={a} /><span>{a.name}</span><StopApp app={a} /></div>)}
        </section>
      )}
    </>
  );
}

/** A tap, and a long press or right click. iOS knows no context menu event: the press is measured here. */
export function usePress(tap: () => void, hold: (x: number, y: number) => void) {
  const press = useRef<{ timer?: ReturnType<typeof setTimeout>; x: number; y: number; held: boolean }>({ x: 0, y: 0, held: false }).current;
  const end = () => clearTimeout(press.timer);
  return {
    onPointerDown: (e: React.PointerEvent) => {
      Object.assign(press, { x: e.clientX, y: e.clientY, held: false });
      if (e.pointerType !== 'mouse') press.timer = setTimeout(() => { press.held = true; hold(press.x, press.y); }, PRESS_MS);
    },
    onPointerMove: (e: React.PointerEvent) => { if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) end(); },
    onPointerUp: end, onPointerCancel: end, onPointerLeave: end,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      end();
      if (press.held) return;
      press.held = e.nativeEvent instanceof PointerEvent && e.nativeEvent.pointerType === 'touch';
      hold(e.clientX, e.clientY);
    },
    onClick: () => { if (press.held) press.held = false; else tap(); },
  };
}

function Tile({ app, tone, project, done }: { app: Thing; tone: Tone; /** the project it belongs to */ project?: string; done: () => void }) {
  const press = usePress(() => { openApp(app); done(); }, (x, y) => useMapView.setState({ menu: { thing: app.id, x, y } }));
  const state = stateOf(app), says = tone === 'bad' ? (state === 'running' ? 'does not answer' : 'crashed') : state;
  return (
    <button type="button" title={`${app.name}: ${says}${project ? `\nProject ${project}` : ''}`} aria-label={`${app.name}, ${says}${project ? `, project ${project}` : ''}`} {...press}>
      <span className={cx('lpi', project && 'own')}><AppSymbol app={app} /><i className={cx('dot', tone !== 'ok' && tone, state === 'starting' && 'busy')} /></span>
      <span className="lpn">{app.name}</span>
    </button>
  );
}
