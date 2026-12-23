// Atlas's 3D blob as a React component: a living form in the top bar and floating over the map.
import { useEffect, useRef } from 'react';
import { useAtlas } from '../state.ts';
import { runBlob, type BlobHandle } from './blob3d.ts';

interface AtlasBlobProps {
  size?: number;
  onMap?: boolean;
  className?: string;
}

export function AtlasBlob({ size = 28, onMap = false, className }: AtlasBlobProps) {
  const working = useAtlas((s) => !!s.coreState?.busy || s.core.some((m) => m.role === 'core' && !m.done));
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<BlobHandle>(null);

  useEffect(() => {
    const h = handle.current = runBlob(canvas.current!, { size, onMap });
    return () => h.stop();
  }, [size, onMap]);

  useEffect(() => handle.current?.set(working), [working]);

  return (
    <canvas
      ref={canvas}
      className={className}
      style={{ width: size, height: size, display: 'block' }}
      aria-hidden="true"
    />
  );
}
