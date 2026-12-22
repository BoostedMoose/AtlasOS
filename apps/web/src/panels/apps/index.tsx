// The launchpad: every hosted app with state and health; start, stop, open, and its log.
import { useMemo, useState } from 'react';
import type { Thing } from '@atlas/protocol';
import { definePanel } from '../../panels.ts';
import { useAtlas } from '../../state.ts';
import { attr, Btn, cx, Dot, Empty, go, Panel, toneOf, usePhone, useSlot } from '../../ui/index.tsx';
import { AppButtons, stateOf, ThingLog, where } from '../../ui/things.tsx';
import { openSettings } from '../settings/nav.ts';

function useApps() {
  const things = useAtlas((s) => s.things);
  const attention = useAtlas((s) => s.attention);
  return useMemo(() => {
    const apps = Object.values(things).filter((t) => t.kind === 'app');
    const crashed = new Set(attention.filter((a) => a.key?.startsWith('app-crash:')).map((a) => a.thing));
    const ill = (a: Thing) => (crashed.has(a.id) || (stateOf(a) === 'running' && attr(a, 'health') === 'down') ? 0 : 1);
    const rank = (a: Thing) => (a.parent && things[a.parent]?.attrs.local ? 0 : 1);
    return { things, crashed, apps: apps.sort((a, b) => ill(a) - ill(b) || rank(a) - rank(b) || a.name.localeCompare(b.name)) };
  }, [things, attention]);
}

const noApps = (
  <Empty action={<Btn sm kind="ghost" onClick={() => openSettings('apps')}>Open Settings</Btn>}>
    No apps yet. Add apps in Settings, or let AtlasOS detect the ones running on this machine.
  </Empty>
);

function Launchpad() {
  const { things, apps, crashed } = useApps();
  if (!apps.length) return <div className="pb">{noApps}</div>;
  return (
    <div className="pb" style={{ paddingTop: 4 }}>
      {apps.map((a) => {
        const st = stateOf(a);
        return (
          <div key={a.id} className="app">
            <div className="n"><Dot tone={crashed.has(a.id) ? 'bad' : st === 'running' ? (attr(a, 'health') === 'down' ? 'bad' : 'ok') : toneOf(st)} /><button onClick={() => go(a.id)}>{a.name}</button></div>
            <div className="w" title={`${where(a, things)} · ${st}`}>{st === 'running' ? where(a, things) : crashed.has(a.id) ? 'crashed' : st}</div>
            <AppButtons app={a} />
          </div>
        );
      })}
    </div>
  );
}

function AppsFull() {
  const { things, apps, crashed } = useApps();
  const [log, setLog] = useState<string | null>(null);
  const phone = usePhone();
  if (!apps.length) return <div className="pb">{noApps}</div>;
  return (
    <div className="pb">
      {apps.map((a) => {
        const st = stateOf(a);
        const health = attr<string>(a, 'health') ?? 'unknown';
        return (
          <div key={a.id} className="app full">
            <Dot tone={crashed.has(a.id) ? 'bad' : st === 'running' ? (health === 'down' ? 'bad' : 'ok') : toneOf(st)} />
            <div style={{ minWidth: 0 }}>
              <div className="n"><button onClick={() => go(a.id)}>{a.name}</button>{attr(a, 'gpu') ? <span className="kind">GPU</span> : null}</div>
              <div className="d">{where(a, things) || '–'} · {crashed.has(a.id) ? 'crashed' : st} · health {health}{a.parent && things[a.parent] ? ` · ${things[a.parent].name}` : ''}</div>
            </div>
            <div className="acts" style={{ flexWrap: phone ? 'wrap' : 'nowrap', justifyContent: 'flex-end' }}>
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
  const slot = useSlot();
  if (slot === 'rail') return <Panel title="Launchpad" right="hosted apps"><Launchpad /></Panel>;
  return <AppsFull />;
}

export default definePanel({
  id: 'apps',
  title: 'Apps',
  slot: 'dock',
  order: 30,
  icon: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  component: Apps,
});
