// Atlas's body (atlas/blob.ts) in the bars. On the map the engine shows it itself.
import { useEffect, useRef } from 'react';
import { useAtlas } from '../state.ts';
import { runBlob, type BlobHandle } from '../atlas/blob.ts';

export const useWorking = () => useAtlas((s) => !!s.coreState?.busy || s.core.some((m) => m.role === 'core' && !m.done));

/** size: px, otherwise the style sheet says it; pale: it stands on a coloured ground */
export function AtlasBlob({ size, pale = false, className }: { size?: number; pale?: boolean; className?: string }) {
  const working = useWorking();
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<BlobHandle>(null);
  useEffect(() => {
    const h = handle.current = runBlob(canvas.current!);
    return () => h.stop();
  }, []);
  useEffect(() => handle.current?.set(working, pale ? 'pale' : 'teal'), [working, pale]);
  return <canvas ref={canvas} className={className} style={size ? { width: size, height: size } : undefined} aria-hidden="true" />;
}
