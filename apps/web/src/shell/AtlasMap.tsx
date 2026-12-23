// The map behind everything. The engine is loaded lazily and fed straight from the store, bypassing React: things and
// relations go to setData, live events to pulse, the selection to focus. What the server does not publish, the folders
// and files of the whole machine, is listed when the map opens it and merged in from the overlay (overlay.ts), which
// never enters the store.
import { useEffect, useRef, useState } from 'react';
import type { AtlasEvent } from '@atlas/protocol';
import type { CreateMap, MapView } from '../map/api.ts';
import { usePrefs } from '../prefs.ts';
import { api, onEvent, onVoice, useAtlas } from '../state.ts';
import { go } from '../ui/index.tsx';
import { attach, useMapView } from './mapview.ts';
import { followFiles, keepInView, listFolder, overlay, previewFile, refresh, showInFiles, thingOf, thumbFile, useOverlay } from './overlay.ts';
import { openArtifact } from '../artifact/store.ts';
import { useSheetViewer } from '../sheets/store.ts';
import { resolveRef } from '../sheets/refs.ts';

const engines = import.meta.glob<{ createMap?: CreateMap }>('../map/index.ts');

/** what the owner can stand in; everything else that is selected (an agent, an app) stays selected while the map moves */
const GROUND = new Set(['machine', 'drive', 'pin', 'place', 'project', 'area', 'folder', 'file']);

/** Passes on what happens, and first of all what happened while nobody looked, so that the map does not start out as if
 *  all had been quiet. The same after a lost connection. */
function events(v: MapView) {
  /** last: newest event told; live: the first one that came in by itself since the page went online */
  let last = 0, live = Infinity, owed = true;
  const past = async () => {
    owed = false;
    const since = last;
    try {
      const list = await api<AtlasEvent[]>('/api/events?limit=300&all=1');
      for (const e of Array.isArray(list) ? list : []) if (e.id > since && e.id < live) v.pulse(e);
    } catch { /* the map starts with what happens from now on */ }
  };
  const offs = [
    onEvent((e) => { live = Math.min(live, e.id); last = Math.max(last, e.id); v.pulse(e); followFiles(e); }),
    onVoice((voice) => v.say(voice)),
    // the things come right after the connection
    useAtlas.subscribe((s, prev) => {
      if (s.connection === 'online' && prev.connection !== 'online') { owed = true; live = Infinity; }
      if (owed && s.things !== prev.things) void past();
    }),
  ];
  if (Object.keys(useAtlas.getState().things).length) void past();
  return () => { for (const off of offs) off(); };
}

export function AtlasMap() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading');

  useEffect(() => {
    const loader = Object.values(engines)[0];
    if (!loader) { setStatus('missing'); return; }
    let view: MapView | null = null;
    let cancelled = false;
    const offs: (() => void)[] = [];
    loader().then((m) => {
      if (cancelled || !canvas.current) return;
      if (!m.createMap) { setStatus('missing'); return; }
      const v = m.createMap(canvas.current);
      view = v;

      // data: coalesce bursts of updates into one setData per frame; the overlay's folders and files are merged in
      let frame = 0;
      const push = () => {
        cancelAnimationFrame(frame);
        frame = 0;
        const s = useAtlas.getState();
        v.setData(overlay.merge(Object.values(s.things)), Object.values(s.relations));
      };
      push();
      // every drive shows its top folders from the start; what lies deeper is listed when it comes into view
      const drives = new Set<string>();
      let settled = false;
      const openDrives = () => {
        settled = true;
        for (const t of Object.values(useAtlas.getState().things)) if (t.kind === 'drive' && t.state !== 'offline' && !drives.has(t.id)) { drives.add(t.id); listFolder(t.id, ''); }
      };
      const lists = setTimeout(openDrives, 1200);
      offs.push(() => clearTimeout(lists));
      const later = () => { if (!frame) frame = requestAnimationFrame(push); };
      offs.push(useAtlas.subscribe((s, prev) => { if (s.things !== prev.things || s.relations !== prev.relations) { later(); if (settled) openDrives(); } }));
      offs.push(() => cancelAnimationFrame(frame));

      // the levels the server does not publish, the "+N" lists, the trail
      v.on('need', (id, path, what) => { void (what === 'folder' ? listFolder(id, path) : what === 'thumb' ? thumbFile(id, path) : previewFile(id, path)); });
      v.on('more', (id, path) => { if (path) showInFiles(path); else go(id); });
      v.on('open', (id) => { const path = thingOf(id)?.attrs.path; if (typeof path === 'string') openArtifact({ kind: 'file', path }); });
      v.on('trail', (trail) => { useMapView.setState({ trail }); keepInView(trail.map((c) => c.id)); });
      v.on('menu', (thing, at) => useMapView.setState({ menu: { thing, ...at } }));
      v.on('follow', (following) => useMapView.setState({ following }));
      v.on('card', (open) => usePrefs.getState().setPref('agentCard', open));

      // selection both ways; what comes from the map is not echoed back as a flight
      let fromMap: string | null | undefined;
      const select = (id: string | null, set: (id: string | null) => void) => {
        fromMap = id;
        set(id);
        fromMap = undefined;
      };
      v.on('select', (id) => select(id, go));
      // The owner zooms: the details follow, but only details that are there already and are about a place. Nothing opens
      // or closes a panel, an agent stays selected while the owner looks around, and an open workspace keeps its subject.
      v.on('enter', (id) => {
        const s = useAtlas.getState(), t = thingOf(s.selected);
        if (!t || !GROUND.has(t.kind) || s.panel || id === s.selected) return;
        if (t.kind === 'file' && t.parent === id) return; // still at the file, a little further away
        select(id, s.select);
        v.mark(id);
      });
      let focused: string | null = null;
      const follow = (id: string | null) => {
        refresh(id);
        if (id === fromMap) { focused = id; return; }
        // closing the details leaves the map where it is; the overview is asked for with mapHome
        if (!id) { focused = null; v.mark(null); return; }
        if (!thingOf(id)) return; // flies there once the thing arrives
        focused = id;
        v.focus(id);
      };
      const start = useAtlas.getState().selected;
      if (start) follow(start);
      offs.push(useAtlas.subscribe((s, prev) => {
        if (s.selected !== prev.selected) follow(s.selected);
        else if (s.selected && s.selected !== focused && s.things !== prev.things && s.things[s.selected]) { push(); follow(s.selected); }
      }));
      // what was listed arrives: draw it, and fly on to a selection that was waiting for it
      offs.push(useOverlay.subscribe(() => {
        push();
        const sel = useAtlas.getState().selected;
        if (sel && sel !== focused && overlay.has(sel)) { focused = sel; v.focus(sel); }
      }));

      offs.push(events(v));
      // a sheet element under the pointer lights up the thing it stands for
      offs.push(useSheetViewer.subscribe((s, prev) => {
        if (s.hover === prev.hover) return;
        v.highlight(s.hover ? resolveRef(s.hover.ref, s.hover.context ?? '', useAtlas.getState().things) ?? null : null);
      }));
      attach(v);
      setStatus('ready');
    }).catch((e) => {
      console.error('[atlas] the map failed to load', e);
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
          <div className="ph0msg">{status === 'loading' ? '' : status === 'failed' ? 'The map could not start. The panels work without it.' : 'The map is not built yet.'}</div>
        </>
      )}
      <canvas ref={canvas} aria-label="Map: machines, drives, folders, projects and the agents working in them. Drag to move, wheel or two fingers to zoom, click or tap to select, Esc to go back." />
      <div className="vig" />
    </div>
  );
}
