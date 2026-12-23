// Atlas's place in the bottom bar: larger than the others, its body moves (atlas/blob.ts).
import { cx } from '../ui/index.tsx';
import { AtlasBlob, useWorking } from './AtlasBlob.tsx';

export function AtlasTab({ name, on, onClick }: { name: string; on: boolean; onClick: () => void }) {
  const working = useWorking();
  return (
    <button type="button" className={cx('patlas', on && 'on', working && 'busy')} aria-current={on ? 'page' : undefined} onClick={onClick}>
      <span><AtlasBlob pale={on} /></span>{name}
    </button>
  );
}
