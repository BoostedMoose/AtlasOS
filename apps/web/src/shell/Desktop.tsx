// The desktop shell: the map over the whole window is the stage. Over it stand only the bar at the top, the agents at
// work, Atlas's conversation and the map's own buttons; everything else comes when it is needed and goes again.
import { useEffect, useRef, useState } from 'react';
import { useAtlas } from '../state.ts';
import { cx, Icon } from '../ui/index.tsx';
import { AtlasMap } from './AtlasMap.tsx';
import { LayersMenu, Mount, Pop, SideArea, useInsets, useLayer, useMedia } from './common.tsx';
import { Crew } from './Crew.tsx';
import { MapMenu } from './MapMenu.tsx';
import { mapZoom, setCovered, useMapView } from './mapview.ts';
import { goHome, sideOpen } from './nav.ts';
import { Needs, useNeeds } from './Needs.tsx';
import { byId, overlayPanels } from './registry.ts';
import { TopBar } from './TopBar.tsx';
import { MinimizedApp } from './AppFrame.tsx';
import { GRID, Launchpad } from '../panels/apps/Launchpad.tsx';
import { Toasts } from './Toasts.tsx';
import { ArtifactTile } from '../artifact/Tile.tsx';
import { useTile } from '../artifact/store.ts';
import { useTalk } from '../ui/talk.ts';
import type { Layer } from '../map/api.ts';

/** as long as the side area takes to slide out (shell.css) */
const SLIDE_MS = 200;

function MapControls({ layer, setLayer }: { layer: Layer | 'all'; setLayer: (l: Layer | 'all') => void }) {
  return (
    <div className="mapctl" role="group" aria-label="Map">
      <MinimizedApp />
      <Pop up className="launchpop" label="Launchpad" button={() => <Icon d={GRID} size={16} />}>{(close) => <Launchpad done={close} />}</Pop>
      <LayersMenu layer={layer} setLayer={setLayer} />
      <span className="zooms">
        <button type="button" onClick={() => mapZoom(-1)} aria-label="Zoom out" title="Zoom out (−)"><Icon d="M5 12h14" size={16} /></button>
        <button type="button" onClick={goHome} aria-label="Whole environment" title="Whole environment (0)"><Icon d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" size={15} /></button>
        <button type="button" onClick={() => mapZoom(1)} aria-label="Zoom in" title="Zoom in (+)"><Icon d="M12 5v14M5 12h14" size={16} /></button>
      </span>
    </div>
  );
}

export function Desktop() {
  const root = useRef<HTMLDivElement>(null);
  const [layer, setLayer] = useLayer();
  const selected = useAtlas((s) => s.selected);
  const panel = useAtlas((s) => s.panel);
  const large = useTalk((s) => s.wide);
  const tile = useTile((s) => !!s.current);
  const open = sideOpen(panel, selected);
  const wide = open && large && !!byId(panel)?.wide;
  const needs = useNeeds();
  // the list of what waits, a workspace or the tile show it themselves or leave no room
  const rail = needs.list.length > 0 && !wide && !tile && panel !== 'attention';

  // what the side area showed last slides out with it
  const last = useRef({ panel, selected, wide });
  const [gone, setGone] = useState(!open);
  if (open) last.current = { panel, selected, wide };
  useEffect(() => {
    if (open) return setGone(false);
    const t = setTimeout(() => setGone(true), SLIDE_MS);
    return () => clearTimeout(t);
  }, [open]);
  const narrow = useMedia('(max-width: 1700px)');
  const following = useMapView((s) => !!s.following);
  useInsets(root, [open, wide, rail, tile, following]);

  useEffect(() => { setCovered(wide || tile); return () => setCovered(false); }, [wide, tile]);

  return (
    <div ref={root} className={cx('atlas-root desktop', open && 'aside', rail && 'railed', wide && 'wide', tile && 'tiled')}>
      <AtlasMap />
      <TopBar />
      <Crew />
      {rail && <Needs {...needs} brief={open && narrow} />}
      {/* over the whole map there is nothing left to frame: the map keeps its place behind the workspace */}
      {(open || !gone) && (
        <aside className={cx('side', !open && 'out', last.current.wide && 'large')} data-inset={open && !wide ? 'right' : undefined}>
          <SideArea {...last.current} />
        </aside>
      )}
      <ArtifactTile />
      <MapControls layer={layer} setLayer={setLayer} />
      <Toasts />
      {overlayPanels().map((p) => <Mount key={p.id} panel={p} slot="overlay" />)}
      <MapMenu />
    </div>
  );
}
