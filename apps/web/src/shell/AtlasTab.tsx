// Atlas's place in the bottom bar: larger than the others, its mark made of pixels that move (pixelmark.ts).
import { useEffect, useRef } from 'react';
import { useAtlas } from '../state.ts';
import { cx } from '../ui/index.tsx';
import { runMark } from './pixelmark.ts';

export function AtlasTab({ name, on, onClick }: { name: string; on: boolean; onClick: () => void }) {
  const working = useAtlas((s) => !!s.coreState?.busy || s.core.some((m) => m.role === 'core' && !m.done));
  const canvas = useRef<HTMLCanvasElement>(null);
  const mark = useRef<ReturnType<typeof runMark>>(null);
  useEffect(() => {
    const m = mark.current = runMark(canvas.current!);
    return () => m.stop();
  }, []);
  useEffect(() => mark.current?.set(working), [working, on]);
  return (
    <button type="button" className={cx('patlas', on && 'on', working && 'busy')} aria-current={on ? 'page' : undefined} onClick={onClick}>
      <span><canvas ref={canvas} aria-hidden="true" /></span>{name}
    </button>
  );
}
