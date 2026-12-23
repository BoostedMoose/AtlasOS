// Atlas's place in the bottom bar: larger than the others, its mark is the 3D blob (blob3d.ts).
import { useEffect, useRef } from 'react';
import { useAtlas } from '../state.ts';
import { cx } from '../ui/index.tsx';
import { runBlob, type BlobHandle } from './blob3d.ts';

export function AtlasTab({ name, on, onClick }: { name: string; on: boolean; onClick: () => void }) {
  const working = useAtlas((s) => !!s.coreState?.busy || s.core.some((m) => m.role === 'core' && !m.done));
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<BlobHandle>(null);
  useEffect(() => {
    const h = handle.current = runBlob(canvas.current!, { size: 32 });
    return () => h.stop();
  }, []);
  useEffect(() => handle.current?.set(working), [working, on]);
  return (
    <button type="button" className={cx('patlas', on && 'on', working && 'busy')} aria-current={on ? 'page' : undefined} onClick={onClick}>
      <span><canvas ref={canvas} aria-hidden="true" /></span>{name}
    </button>
  );
}
