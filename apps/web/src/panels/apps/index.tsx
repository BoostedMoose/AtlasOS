// Every hosted app with state and health; start, stop, open, and its log. On the phone the launchpad alone.
import { useState } from 'react';
import { definePanel } from '../../panels.ts';
import { attr, Btn, cx, Dot, go, openPanel, useSlot } from '../../ui/index.tsx';
import { AppButtons, stateOf, ThingLog, where } from '../../ui/things.tsx';
import { GRID, Launchpad, noApps, toneOfApp, useApps } from './Launchpad.tsx';

function AppsFull() {
  const { things, apps, crashed } = useApps();
  const [log, setLog] = useState<string | null>(null);
  if (!apps.length) return <div className="pb">{noApps}</div>;
  return (
    <div className="pb">
      {apps.map((a) => {
        const st = stateOf(a);
        const health = attr<string>(a, 'health') ?? 'unknown';
        return (
          <div key={a.id} className="app full">
            <Dot tone={toneOfApp(a, crashed)} />
            <div style={{ minWidth: 0 }}>
              <div className="n"><button onClick={() => go(a.id)}>{a.name}</button>{attr(a, 'gpu') ? <span className="kind">GPU</span> : null}</div>
              <div className="d">{where(a, things) || '–'} · {crashed.has(a.id) ? 'crashed' : st} · health {health}{a.parent && things[a.parent] ? ` · ${things[a.parent].name}` : ''}</div>
            </div>
            <div className="acts" style={{ justifyContent: 'flex-end' }}>
              <AppButtons app={a} full />
              <Btn sm kind="ghost" className={cx(log === a.id && 'on')} onClick={() => setLog(log === a.id ? null : a.id)}>{log === a.id ? 'Hide log' : 'Log'}</Btn>
            </div>
            {log === a.id && <div className="applog"><ThingLog thing={a.id} /></div>}
          </div>
        );
      })}
    </div>
  );
}

function Apps() {
  return useSlot() === 'sheet' ? <Launchpad done={() => openPanel(null)} /> : <AppsFull />;
}

export default definePanel({
  id: 'apps',
  title: 'Apps',
  slot: 'dock',
  order: 30,
  icon: GRID,
  component: Apps,
});
