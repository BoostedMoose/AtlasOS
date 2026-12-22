// The way to the selection as a clickable trail over the map: machine › place › project › area › folders › file,
// each step goes there. The map reports the trail (it knows the folders it listed itself); the phone shows it
// under the layer bar, the desktop has the same trail in its top bar. At a folder or file: a way into Files.
import { useLayoutEffect, useRef } from 'react';
import { useAtlas } from '../state.ts';
import { cx, go, openPanel } from '../ui/index.tsx';
import { useMapView } from './mapview.ts';
import { overlay, showInFiles, thingOf, useOverlay } from './overlay.ts';
import './maptrail.css';

export function MapTrail() {
  const trail = useMapView((s) => s.trail);
  const insets = useMapView((s) => s.insets);
  const selected = useAtlas((s) => s.selected);
  useOverlay((s) => s.version);
  const row = useRef<HTMLElement>(null);
  // the end of a long trail is what matters: keep it in view
  useLayoutEffect(() => { const el = row.current; if (el) el.scrollLeft = el.scrollWidth; }, [trail, selected, insets.left, insets.right]);
  if (!selected || !trail?.length) return null;
  const last = trail[trail.length - 1];
  const lastThing = thingOf(last.id);
  const path = typeof lastThing?.attrs.path === 'string' ? lastThing.attrs.path : null;
  const project = trail.find((c) => c.kind === 'project');
  const cut = project ? thingOf(project.id)?.attrs.truncated === true : false;
  const files = path && ['area', 'folder', 'file'].includes(last.kind)
    // a folder the store knows opens in Files as itself; one the map listed by the folder it is in, marked
    ? () => (overlay.has(last.id) || last.kind === 'file' ? showInFiles(path) : openPanel('files', last.id))
    : null;
  return (
    <nav ref={row} className="maptrail" aria-label="Way to the selection" style={{ top: insets.top + 6, left: insets.left + 8, maxWidth: `calc(100% - ${insets.left + insets.right + 16}px)` }}>
      {trail.map((c, i) => (
        <span key={c.id} className="mtx-st">
          {i > 0 && <span className="mtx-sep" aria-hidden="true">›</span>}
          <button className={cx(c === last && 'cur', c.kind === 'file' && 'mono')} onClick={() => go(c.id)} title={`${c.kind}: ${c.name}`} aria-current={c === last ? 'location' : undefined}>{c.name}</button>
        </span>
      ))}
      {cut && <span className="mtx-cut" title="The scan of this project stopped early (depth 12, 20,000 files or its time limit): counts are lower than the real ones, the folders below are listed when opened.">scan truncated</span>}
      {files && <button className="mtx-files" onClick={files}>Open in Files</button>}
    </nav>
  );
}
