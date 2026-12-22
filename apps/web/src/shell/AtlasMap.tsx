// The map behind everything. The renderer is loaded lazily and fed straight from the store, bypassing React:
// things and relations go to setData, live events to pulse, the selection to focus. Below the areas the server
// publishes nothing: folders and files are listed when the map opens them and merged in from the overlay
// (overlay.ts), which never enters the store.
import { useEffect, useRef, useState } from 'react';
import type { AtlasView, CreateAtlas } from '../atlas/api.ts';
import { onEvent, useAtlas } from '../state.ts';
import { go } from '../ui/index.tsx';
import { attach, useMapView } from './mapview.ts';
import { MapTrail } from './MapTrail.tsx';
import { listFolder, overlay, previewFile, refresh, showInFiles, thingOf, thumbFile, useOverlay } from './overlay.ts';
import { openArtifact } from '../artifact/store.ts';
import { useSheetViewer } from '../sheets/store.ts';
import { resolveRef } from '../sheets/refs.ts';

const renderers = import.meta.glob<{ createAtlas?: CreateAtlas; default?: CreateAtlas }>('../atlas/index.ts');

export function AtlasMap() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading');

  useEffect(() => {
    const loader = Object.values(renderers)[0];
    if (!loader) { setStatus('missing'); return; }
    let view: AtlasView | null = null;
    let cancelled = false;
    const offs: (() => void)[] = [];
    loader().then((m) => {
      const create = m.createAtlas ?? m.default;
      if (cancelled || !canvas.current || !labels.current) return;
      if (!create) { setStatus('missing'); return; }
      const v = create(canvas.current, labels.current);
      view = v;

      // data: coalesce bursts of updates into one setData per frame; the overlay's folders and files are merged in
      let frame = 0;
      const push = () => {
        frame = 0;
        const s = useAtlas.getState();
        v.setData(overlay.merge(Object.values(s.things)), Object.values(s.relations));
      };
      push();
      const later = () => { if (!frame) frame = requestAnimationFrame(push); };
      offs.push(useAtlas.subscribe((s, prev) => { if (s.things !== prev.things || s.relations !== prev.relations) later(); }));
      offs.push(() => cancelAnimationFrame(frame));

      // the levels the server does not publish, the "+N" lists, the trail
      v.on('need', (id, path, what) => { void (what === 'folder' ? listFolder(id, path) : what === 'thumb' ? thumbFile(id, path) : previewFile(id, path)); });
      v.on('more', (id, path) => { if (path) showInFiles(path); else go(id); });
      v.on('open', (id) => { const path = thingOf(id)?.attrs.path; if (typeof path === 'string') openArtifact({ kind: 'file', path }); });
      v.on('trail', (trail) => useMapView.setState({ trail }));

      // selection both ways; a click on the map is not echoed back as a flight
      const known = (id: string) => !!useAtlas.getState().things[id] || overlay.has(id);
      let fromMap: string | null | undefined;
      v.on('select', (id) => {
        fromMap = id;
        go(id);
      });
      let focused: string | null = null;
      const follow = (id: string | null) => {
        refresh(id);
        if (id === fromMap) { fromMap = undefined; focused = id; return; }
        fromMap = undefined;
        if (id && !known(id)) return; // flies there once the thing arrives
        focused = id;
        v.focus(id);
      };
      follow(useAtlas.getState().selected);
      offs.push(useAtlas.subscribe((s, prev) => {
        if (s.selected !== prev.selected) follow(s.selected);
        else if (s.selected && s.selected !== focused && s.things !== prev.things && s.things[s.selected]) follow(s.selected);
      }));
      // what was listed arrives: draw it, and fly on to a selection that was waiting for it
      offs.push(useOverlay.subscribe(() => {
        push();
        const sel = useAtlas.getState().selected;
        if (sel && sel !== focused && overlay.has(sel)) { focused = sel; v.focus(sel); }
      }));

      offs.push(onEvent((e) => v.pulse(e)));
      // a sheet element under the pointer lights up the thing it stands for
      offs.push(useSheetViewer.subscribe((s, prev) => {
        if (s.hover === prev.hover) return;
        v.highlight(s.hover ? resolveRef(s.hover.ref, s.hover.context ?? '', useAtlas.getState().things) ?? null : null);
      }));
      attach(v);
      setStatus('ready');
    }).catch((e) => {
      console.error('[atlas] renderer failed to load', e);
      if (!cancelled) setStatus('failed');
    });
    return () => {
      cancelled = true;
      for (const off of offs) off();
      attach(null);
      view?.destroy();
    };
  }, []);

  return (
    <div className="map" aria-label="Map">
      {status !== 'ready' && (
        <>
          <div className="ph0" />
          <div className="ph0msg">{status === 'loading' ? '' : status === 'failed' ? 'The map could not start. The panels work without it.' : 'The map renderer is not built yet.'}</div>
        </>
      )}
      <canvas ref={canvas} aria-label="Map: projects, agents, apps and links. Drag to orbit, wheel to zoom, click to select, Esc to go back." />
      <div ref={labels} className="labels" />
      <div className="vig" />
      {status === 'ready' && <MapTrail />}
    </div>
  );
}
