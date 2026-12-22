// The local model's sleep: a button that puts it to sleep for a while, and the line that says it sleeps and wakes it.
import { useState } from 'react';
import type { Thing } from '@atlas/protocol';
import { act, useAtlas } from '../state.ts';
import { Btn, call, Icon } from './index.tsx';

export interface Nap { why: 'owner' | 'gpu'; by: string | null; until: number | null }

export function useNap(): { asleep: Nap | null; can: boolean } {
  const model: Thing | undefined = useAtlas((s) => s.things['model:local']);
  return { asleep: (model?.attrs.asleep as unknown as Nap | null | undefined) ?? null, can: model?.attrs.sleepable === true };
}

const clock = (t: number) => {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
};

export const napText = (n: Nap) => n.why === 'gpu'
  ? `Asleep while ${n.by ?? 'another program'} uses the GPU`
  : n.until ? `Asleep until ${clock(n.until)}` : 'Asleep until you wake it';

const CHOICES: [string, number | undefined][] = [['1 h', 60], ['3 h', 180], ['Until I wake it', undefined]];

const wake = () => call('model.wake', {}, 'The local model is loading').catch(() => undefined);

/** The moon: asks for how long. While asleep it wakes the model. */
export function NapButton() {
  const { asleep, can } = useNap();
  const [ask, setAsk] = useState(false);
  if (asleep) return <button className="ib" onClick={() => void wake()} aria-label="Wake the local model" title={`${napText(asleep)}. Click to wake it.`}><Icon size={15} d="M12 4V2M12 22v-2M4 12H2M22 12h-2M6 6 4.6 4.6M19.4 19.4 18 18M18 6l1.4-1.4M4.6 19.4 6 18M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8" /></button>;
  if (!can) return null;
  const sleep = (minutes?: number) => {
    setAsk(false);
    act('model.sleep', minutes ? { minutes } : {}).catch((e) => useAtlas.getState().toast((e as Error).message, 'bad'));
  };
  if (ask) {
    return (
      <span className="clearask napask" role="group" aria-label="Put the local model to sleep">Sleep for
        {CHOICES.map(([label, m]) => <Btn key={label} kind="ghost" sm onClick={() => sleep(m)}>{label}</Btn>)}
        <Btn kind="ghost" sm onClick={() => setAsk(false)}>Cancel</Btn>
      </span>
    );
  }
  return <button className="ib" onClick={() => setAsk(true)} aria-label="Put the local model to sleep" title="Put the local model to sleep: frees the GPU and memory"><Icon size={15} d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5" /></button>;
}

/** Above the conversation while it sleeps. */
export function NapLine() {
  const { asleep } = useNap();
  if (!asleep) return null;
  return (
    <div className="napline" role="status">
      <span>{napText(asleep)}{asleep.why === 'gpu' ? '. It wakes up by itself afterwards.' : '.'}</span>
      <Btn kind="ghost" sm onClick={() => void wake()}>Wake</Btn>
    </div>
  );
}
