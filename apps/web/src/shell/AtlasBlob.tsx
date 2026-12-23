// Atlas's body (atlas/blob.ts) in the phone's bar. On the map the engine shows it itself.
import { useEffect, useRef } from 'react';
import { useAtlas } from '../state.ts';
import { runBlob, type BlobHandle } from '../atlas/blob.ts';

export const useWorking = () => useAtlas((s) => !!s.coreState?.busy || s.core.some((m) => m.role === 'core' && !m.done));

export function AtlasBlob() {
  const working = useWorking();
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<BlobHandle>(null);
  useEffect(() => {
    const h = handle.current = runBlob(canvas.current!);
    return () => h.stop();
  }, []);
  useEffect(() => handle.current?.set(working), [working]);
  return <canvas ref={canvas} aria-hidden="true" />;
}
