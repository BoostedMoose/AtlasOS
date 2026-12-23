// While AtlasOS restarts: how far it is and for how long, on every screen that is open, whoever pressed the button.
import { useAtlas } from '../state.ts';
import { cx, Icon, useNow } from '../ui/index.tsx';
import './restart.css';

/** usually it is back within half a minute */
const LONG_MS = 60_000;
const STEPS = ['Shut down', 'Start', 'Connect'];

export function RestartStatus() {
  const on = useAtlas((s) => s.goingDown === 'restart');
  return on ? <Card /> : null;
}

function Card() {
  const since = useAtlas((s) => s.downSince);
  const connection = useAtlas((s) => s.connection);
  const now = useNow(500);
  const step = connection === 'online' ? 0 : connection === 'connecting' ? 2 : 1;
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const long = now - since > LONG_MS;
  return (
    <div className="restart" role="status" aria-label={`AtlasOS restarts: ${STEPS[step]}`}>
      <div className="rs-h"><b>AtlasOS restarts</b><span aria-hidden="true">{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span></div>
      <ol>
        {STEPS.map((name, i) => (
          <li key={name} className={cx(i < step && 'done', i === step && 'now')}>
            <i>{i < step && <Icon size={10} d="M5 12l5 5 9-10" />}</i>{name}
          </li>
        ))}
      </ol>
      <p>{long ? 'This takes longer than usual. If AtlasOS was not started with start.cmd or start.sh, it has to be started again on its computer. This page goes on trying.' : 'This page connects again by itself.'}</p>
    </div>
  );
}
