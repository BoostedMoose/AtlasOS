// The agents at work as a strip under the top bar: colour and shape as on the map, what each one does now, the ones that
// wait for the owner first. Pointing at one lights it up on the map; a click lets the camera go along with it.
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAtlas } from '../state.ts';
import { cx, fmtDur, go, useNow } from '../ui/index.tsx';
import { PROVIDER_NAMES } from '../ui/marks.tsx';
import { AgentMark, Pop, SubagentsToggle } from './common.tsx';
import { useCrew } from './crew.ts';
import type { Mate } from './crew.ts';
import { follow, highlight, useMapView } from './mapview.ts';

/** px an agent needs to say something, px for the fold at the end, and for the button of the one that is followed */
const LEAST = 172, FOLD = 56, SUBS = 92, GAP = 6;

const doing = (m: Mate) => (m.state === 'waiting' ? 'waits for you' : m.state === 'starting' ? 'starting' : m.action || 'working');

function Agent({ m, onPick }: { m: Mate; onPick?: () => void }) {
  const following = useMapView((s) => s.following === m.id);
  const sender = useAtlas((s) => (m.parent ? s.things[m.parent]?.name : undefined));
  const now = useNow(30_000);
  const pick = () => {
    if (following) follow(null);
    else {
      go(m.id);
      follow(m.id);
    }
    onPick?.();
  };
  return (
    <button type="button" className={cx('mate', m.state, following && 'on')} style={{ '--rgb': m.rgb } as React.CSSProperties} onClick={pick} aria-pressed={following}
      onPointerEnter={() => highlight(m.id)} onPointerLeave={() => highlight(null)} onFocus={() => highlight(m.id)} onBlur={() => highlight(null)}
      title={[`${m.name}\n${m.project ? `${m.project} · ` : ''}${m.action}`, [PROVIDER_NAMES[m.provider] ?? m.provider, fmtDur(now - m.startedAt), sender && `sent by ${sender}`, m.subs > 0 && `${m.subs} helping`].filter(Boolean).join(' · '), following ? 'Click: stop following' : 'Click: follow it on the map'].join('\n')}>
      <AgentMark provider={m.provider} size={16} />
      <span className="mt"><b>{m.name}</b><span><i>{m.project}</i>{doing(m)}</span></span>
    </button>
  );
}

export function Crew() {
  const crew = useCrew();
  const box = useRef<HTMLDivElement>(null);
  const mine = useMapView((s) => crew.findIndex((m) => m.id === s.following));
  const [room, setRoom] = useState(0);
  const some = crew.length > 0;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setRoom(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [some]);
  // an agent that ends while the pointer is on it leaves no light behind
  useEffect(() => () => highlight(null), [crew.length]);
  if (!some) return null;
  const fits = (px: number) => Math.max(1, Math.floor((px + GAP) / (LEAST + GAP)));
  const left = mine < 0 ? room : room - SUBS - GAP;
  const n = fits(left) >= crew.length ? crew.length : fits(left - FOLD - GAP);
  const rest = crew.slice(n);
  return (
    <div ref={box} className="crew" role="group" aria-label={`${crew.length} agents at work`} data-inset="top">
      {crew.slice(0, n).map((m, i) => <Fragment key={m.id}><Agent m={m} />{i === mine && <SubagentsToggle />}</Fragment>)}
      {rest.length > 0 && (
        <Pop className="morecrew" label={`${rest.length} more agents`} button={() => <span className={cx(rest.some((m) => m.state === 'waiting') && 'warn')}>+{rest.length}</span>}>
          {(close) => rest.map((m) => <Agent key={m.id} m={m} onPick={close} />)}
        </Pop>
      )}
      {mine >= n && <SubagentsToggle />}
    </div>
  );
}
