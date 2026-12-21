// Toasts: the store's messages (results and failures of actions) and what happens on the map while the owner watches.
import { useEffect, useState } from 'react';
import type { AtlasEvent, UiCommand } from '@atlas/protocol';
import { onEvent, onUi, useAtlas } from '../state.ts';
import { Btn, CloseIcon, Dot, go, openPanel, reachable } from '../ui/index.tsx';

interface Note { id: number; t1: string; t2?: string; tone: 'ok' | 'warn' | 'bad' | 'teal'; action?: { label: string; run: () => void }; ttl: number }

let seq = 0;
const listeners = new Set<(n: Note) => void>();
/** Show a toast with an action button (the store's toasts are text only). */
export function notify(n: Omit<Note, 'id' | 'ttl'> & { ttl?: number }) {
  const note = { ...n, id: ++seq, ttl: n.ttl ?? (n.tone === 'warn' || n.tone === 'bad' ? 8000 : 5000) };
  for (const fn of listeners) fn(note);
}

function fromEvent(e: AtlasEvent): Parameters<typeof notify>[0] | null {
  const name = (id?: string) => (id ? useAtlas.getState().things[id]?.name ?? id.replace(/^[a-z]+:/, '') : '');
  switch (e.type) {
    case 'attention.added': return { t1: 'Needs you', t2: e.text, tone: 'warn', action: { label: 'Review', run: () => openPanel('attention') } };
    case 'agent.started': return { t1: 'Agent started', t2: e.text ?? name(e.thing), tone: 'ok', action: e.thing ? { label: 'Watch', run: () => go(e.thing!) } : undefined };
    case 'agent.finished': return { t1: 'Agent finished', t2: e.text ?? name(e.thing), tone: 'teal', action: e.thing ? { label: 'Show', run: () => go(e.thing!) } : undefined };
    case 'app.started': return { t1: `${name(e.thing)} is running`, t2: e.text, tone: 'ok' };
    case 'app.stopped': return { t1: `${name(e.thing)} stopped`, t2: e.text, tone: 'teal' };
    case 'sheet.published': return { t1: 'Sheet published', t2: e.text, tone: 'teal', action: e.thing ? { label: 'Show', run: () => go(e.thing!) } : undefined };
    default: return null;
  }
}

export function Toasts({ events = true }: { events?: boolean }) {
  const storeToasts = useAtlas((s) => s.toasts);
  const [notes, setNotes] = useState<Note[]>([]);

  useEffect(() => {
    const add = (n: Note) => {
      setNotes((list) => [n, ...list].slice(0, 3));
      setTimeout(() => setNotes((list) => list.filter((x) => x.id !== n.id)), n.ttl);
    };
    listeners.add(add);
    const offEvent = events ? onEvent((e) => { const n = fromEvent(e); if (n) notify(n); }) : () => {};
    const offUi = onUi((c: UiCommand) => {
      if (c.c !== 'open') return;
      const url = reachable(c.url);
      const win = window.open(url, '_blank');
      if (!win) notify({ t1: 'Core wants to open a page', t2: url, tone: 'teal', ttl: 15000, action: { label: 'Open', run: () => window.open(url, '_blank') } });
    });
    return () => { listeners.delete(add); offEvent(); offUi(); };
  }, [events]);

  const dismissStore = (id: number) => useAtlas.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  const shown = [
    ...storeToasts.slice(-3).reverse().map((t) => ({ key: `s${t.id}`, t1: t.text, t2: undefined as string | undefined, tone: t.level as Note['tone'], action: undefined as Note['action'], close: () => dismissStore(t.id) })),
    ...notes.map((n) => ({ key: `n${n.id}`, t1: n.t1, t2: n.t2, tone: n.tone, action: n.action, close: () => setNotes((l) => l.filter((x) => x.id !== n.id)) })),
  ].slice(0, 4);

  return (
    <div className="toasts" aria-live="polite">
      {shown.map((n) => (
        <div key={n.key} className={`toast ${n.tone}`} role={n.tone === 'bad' ? 'alert' : 'status'}>
          <Dot tone={n.tone === 'ok' ? 'ok' : n.tone === 'teal' ? 'teal' : n.tone} />
          <div style={{ minWidth: 0 }}>
            <div className="t1">{n.t1}</div>
            {n.t2 && <div className="t2">{n.t2}</div>}
          </div>
          <div className="acts">
            {n.action && <Btn sm kind={n.tone === 'warn' ? 'warn' : 'ghost'} onClick={() => { n.action!.run(); n.close(); }}>{n.action.label}</Btn>}
            <button className="x" onClick={n.close} aria-label="Dismiss"><CloseIcon /></button>
          </div>
        </div>
      ))}
    </div>
  );
}
