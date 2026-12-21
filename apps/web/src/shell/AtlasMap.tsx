// The map behind everything. The renderer is loaded lazily and fed straight from the store, bypassing React:
// things and relations go to setData, live events to pulse, the selection to focus.
import { useEffect, useRef, useState } from 'react';
import type { AtlasView, CreateAtlas } from '../atlas/api.ts';
import { onEvent, useAtlas } from '../state.ts';
import { go } from '../ui/index.tsx';
import { attach } from './mapview.ts';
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

      // data: coalesce bursts of updates into one setData per frame
      let frame = 0;
      const push = () => {
        frame = 0;
        const s = useAtlas.getState();
        v.setData(Object.values(s.things), Object.values(s.relations));
      };
      push();
      offs.push(useAtlas.subscribe((s, prev) => {
        if ((s.things !== prev.things || s.relations !== prev.relations) && !frame) frame = requestAnimationFrame(push);
      }));
      offs.push(() => cancelAnimationFrame(frame));

      // selection both ways; a click on the map is not echoed back as a flight
      let fromMap: string | null | undefined;
      v.on('select', (id) => {
        fromMap = id;
        go(id);
      });
      let focused: string | null = null;
      const follow = (id: string | null) => {
        if (id === fromMap) { fromMap = undefined; focused = id; return; }
        fromMap = undefined;
        if (id && !useAtlas.getState().things[id]) return; // flies there once the thing arrives
        focused = id;
        v.focus(id);
      };
      follow(useAtlas.getState().selected);
      offs.push(useAtlas.subscribe((s, prev) => {
        if (s.selected !== prev.selected) follow(s.selected);
        else if (s.selected && s.selected !== focused && s.things !== prev.things && s.things[s.selected]) follow(s.selected);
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
    <div className="map" aria-label="Atlas map">
      {status !== 'ready' && (
        <>
          <div className="ph0" />
          <div className="ph0msg">{status === 'loading' ? '' : status === 'failed' ? 'The map could not start. The panels work without it.' : 'The map renderer is not built yet.'}</div>
        </>
      )}
      <canvas ref={canvas} aria-label="Atlas: projects, agents, apps and links. Drag to orbit, wheel to zoom, click to select, Esc to go back." />
      <div ref={labels} className="labels" />
      <div className="vig" />
    </div>
  );
}
