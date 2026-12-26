// Where one is on the map, as a trail: overview › machine › drive › project › folder. Each step flies there; the pin at
// the end keeps the folder large in the overview. Without a map, the way to the selection.
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Thing } from '@atlas/protocol';
import { useAtlas } from '../state.ts';
import { attr, copyText, cx, go, Icon } from '../ui/index.tsx';
import type { Crumb } from '../map/api.ts';
import { useMapView } from './mapview.ts';
import { flyTo, folderOf, goHome, pinAt, togglePin, useCan } from './nav.ts';
import { thingOf, useOverlay } from './overlay.ts';
import './maptrail.css';

const HOME = 'M4 11l8-7 8 7M6 9.5V20h12V9.5M10 20v-6h4v6';
export const PIN = 'M9 4h6l-1 6 3 3v2H7v-2l3-3zM12 15v6';
/** a longer way shows its first and its last steps until the rest is asked for */
const MOST = 5;

function useTrail(): Crumb[] {
  const map = useMapView((s) => s.trail);
  const selected = useAtlas((s) => s.selected);
  const things = useAtlas((s) => s.things);
  return useMemo(() => {
    if (map) return map;
    const out: Thing[] = [];
    for (let t = selected ? things[selected] : undefined; t && out.length < 12; t = t.parent ? things[t.parent] : undefined) out.unshift(t);
    return out;
  }, [map, selected, things]);
}

/** The whole path of where one is: the file the followed agent is at, else the innermost folder in view. Its end stays readable. */
export function MapPath() {
  const following = useMapView((s) => s.following);
  const trail = useMapView((s) => s.trail);
  const agent = useAtlas((s) => (following ? s.things[following] : undefined));
  useOverlay((s) => s.version);
  const path = agent ? attr(agent, 'file') ?? attr(agent, 'cwd') : trail?.map((c) => { const t = thingOf(c.id); return folderOf(t) ?? (t?.kind === 'file' ? attr(t, 'path') : undefined); }).findLast((p) => !!p);
  if (!path) return null;
  const copy = () => copyText(path).then((ok) => useAtlas.getState().toast(ok ? 'Path copied' : 'The browser did not let AtlasOS copy that', ok ? 'ok' : 'warn'));
  return <button type="button" className={cx('mappath', !!agent && 'live')} onClick={copy} title={`${agent ? `${agent.name} is at\n` : ''}${path}\nClick to copy`} aria-label={`${agent ? `${agent.name} is at` : 'You are in'} ${path}. Copy the path`}><bdi>{path}</bdi></button>;
}

export function MapTrail() {
  const trail = useTrail();
  const onMap = useMapView((s) => !!s.trail);
  const things = useAtlas((s) => s.things);
  useOverlay((s) => s.version);
  const [all, setAll] = useState<string | null>(null);
  const row = useRef<HTMLElement>(null);
  const last = trail.at(-1);
  // the end of a long trail is what matters: keep it in view
  useLayoutEffect(() => { const el = row.current; if (el) el.scrollLeft = el.scrollWidth; }, [trail]);
  const canPin = useCan('map.pin');
  const folder = canPin ? trail.map((c) => folderOf(thingOf(c.id))).findLast((p) => !!p) : null;
  const pinned = folder ? pinAt(things, folder) : undefined;
  const cut = trail.length > MOST && all !== last?.id ? trail.length - 4 : 0;
  const shown = cut ? [trail[0], null, ...trail.slice(cut + 1)] : trail;
  return (
    <nav ref={row} className="maptrail" aria-label="Where you are on the map">
      <button className={cx('home', !last && 'cur')} onClick={goHome} title="Whole environment" aria-label="Whole environment" aria-current={last ? undefined : 'location'}>
        <Icon d={HOME} size={15} />{!last && <span>Overview</span>}
      </button>
      {shown.map((c, i) => (
        <span key={c?.id ?? 'cut'} className={cx('mtx-st', c === last && 'end')}>
          <span className="mtx-sep" aria-hidden="true">›</span>
          {c
            ? <button className={cx(c === last && 'cur', c.kind === 'file' && 'mono')} onClick={() => (onMap ? flyTo(c.id) : go(c.id))} title={`${c.kind}: ${c.name}`} aria-current={c === last ? 'location' : undefined}>{c.name}</button>
            : <button onClick={() => setAll(last!.id)} title={trail.slice(i, i + cut).map((x) => x.name).join(' › ')} aria-label="Show the whole way">…</button>}
        </span>
      ))}
      {folder && (
        <button className={cx('mtx-pin', pinned && 'on')} onClick={() => togglePin(folder)} aria-pressed={!!pinned} aria-label={pinned ? 'Unpin from the overview' : 'Pin to the overview'} title={pinned ? `Unpin ${folder}` : `Pin ${folder}: it stays large in the overview`}>
          <Icon d={PIN} size={15} />
        </button>
      )}
    </nav>
  );
}
