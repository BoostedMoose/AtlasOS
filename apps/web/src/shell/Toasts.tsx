// Toasts: the store's messages (results and failures of actions) and what happens on the map while the owner watches.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AtlasEvent, UiCommand } from '@atlas/protocol';
import { isQuiet, levelOf } from '@atlas/protocol';
import { onEvent, onUi, TOAST_MS, useAtlas } from '../state.ts';
import { Btn, CloseIcon, Dot, framesHere, go, openPanel, reachable } from '../ui/index.tsx';
import { showApp } from '../ui/appframe.ts';
import { isCovered } from '../ui/approval.tsx';
import { KIND_LABEL, openAttention } from '../ui/attention.ts';
import { openRun } from '../ui/talk.ts';

interface Note { id: number; /** takes the place of the one with the same key */ key?: string; t1: string; t2?: string; tone: 'ok' | 'warn' | 'bad' | 'teal'; action?: { label: string; run: () => void };
  /** milliseconds; 0: until closed */
  ttl: number }

let seq = 0;
const listeners = new Set<(n: Note) => void>();
/** Show a toast with an action button (the store's toasts are text only). */
export function notify(n: Omit<Note, 'id' | 'ttl'> & { ttl?: number }) {
  const note = { ...n, id: ++seq, ttl: n.ttl ?? TOAST_MS[n.tone === 'teal' ? 'ok' : n.tone] };
  for (const fn of listeners) fn(note);
}

function fromEvent(e: AtlasEvent): Parameters<typeof notify>[0] | null {
  const name = (id?: string) => (id ? useAtlas.getState().things[id]?.name ?? id.replace(/^[a-z]+:/, '') : '');
  const session = e.thing?.startsWith('agent:') ? e.thing.slice(6) : undefined;
  switch (e.type) {
    case 'attention.added': {
      const item = useAtlas.getState().attention.find((a) => a.id === e.data?.id);
      const level = item ? levelOf(item) : e.data?.level;
      if (level === 3 || (item && isQuiet(item))) return null;
      const action = { label: 'Show', run: () => openAttention(item?.id ?? null) };
      return level === 2
        ? { t1: KIND_LABEL[item?.kind ?? ''] ?? 'For you', t2: e.text, tone: 'teal', ttl: TOAST_MS.warn, action }
        : { t1: 'Needs you', t2: e.text, tone: 'warn', action };
    }
    case 'agent.started': {
      // agents started from here or by Atlas are announced by follow.ts, which may open them right away
      if (session && useAtlas.getState().sessions[session]?.controllable) return null;
      return { t1: 'Agent started', t2: e.text ?? name(e.thing), tone: 'ok', action: session ? { label: 'Watch', run: () => openRun(session) } : undefined };
    }
    case 'agent.turn': {
      // a failure or a question is announced by its item; whoever has the run open sees its end
      if (e.data?.outcome !== 'done' || !session || useAtlas.getState().watching === session) return null;
      return { t1: 'Agent finished', t2: useAtlas.getState().sessions[session]?.title || name(e.thing), tone: 'teal', action: { label: 'Show', run: () => openRun(session) } };
    }
    case 'app.started': return { t1: `${name(e.thing)} is running`, t2: e.text, tone: 'ok' };
    case 'app.crashed': return { t1: e.text ?? `${name(e.thing)} crashed`, t2: 'Its last output is in the log.', tone: 'bad', action: e.thing ? { label: 'Log', run: () => go(e.thing!) } : undefined };
    case 'app.restarting': return { t1: `${name(e.thing)} is being restarted`, t2: e.text, tone: 'warn' };
    case 'limit.high': return { t1: 'Limit nearly used up', t2: e.text, tone: 'warn' };
    case 'app.stopped': return { t1: `${name(e.thing)} stopped`, t2: e.text, tone: 'teal' };
    case 'sheet.published':
      // announced by the item that asks for the decision or the review
      if (e.data?.template === 'decision' || String(e.data?.sheet ?? '').startsWith('review-')) return null;
      return { t1: 'Sheet published', t2: e.text, tone: 'teal', action: e.thing ? { label: 'Show', run: () => go(e.thing!) } : undefined };
    default: return null;
  }
}

export function Toasts({ events = true }: { events?: boolean }) {
  const storeToasts = useAtlas((s) => s.toasts);
  const [notes, setNotes] = useState<Note[]>([]);
  const box = useRef<HTMLDivElement>(null);

  // where toasts share the screen with a conversation, the layout makes room for them (shell.css)
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const root = document.documentElement.style;
    const ro = new ResizeObserver(() => root.setProperty('--toasts', `${Math.ceil(el.getBoundingClientRect().height)}px`));
    ro.observe(el);
    return () => { ro.disconnect(); root.removeProperty('--toasts'); };
  }, []);

  useEffect(() => {
    const add = (n: Note) => {
      setNotes((list) => [n, ...list.filter((x) => !n.key || x.key !== n.key)].slice(0, 3));
      if (n.ttl) setTimeout(() => setNotes((list) => list.filter((x) => x.id !== n.id)), n.ttl);
    };
    listeners.add(add);
    const offEvent = events ? onEvent((e) => {
      const n = fromEvent(e);
      if (!n) return;
      if (e.type !== 'attention.added') return notify(n);
      // an approval that pops up above a text field needs no toast; give it the moment to do so
      setTimeout(() => { if (!isCovered(String(e.data?.id))) notify(n); }, 300);
    }) : () => {};
    const offUi = onUi((c: UiCommand) => {
      if (c.c !== 'open') return;
      const app = c.through && `app:${c.through.path.split('/').pop()}`;
      if (app && framesHere(useAtlas.getState().things[app])) return showApp(app);
      const url = reachable(c.url, true, c.through);
      const win = window.open(url, '_blank');
      if (!win) notify({ t1: 'Atlas wants to open a page', t2: url, tone: 'teal', ttl: 15000, action: { label: 'Open', run: () => window.open(url, '_blank') } });
    });
    return () => { listeners.delete(add); offEvent(); offUi(); };
  }, [events]);

  const dismissStore = (id: number) => useAtlas.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  const shown = [
    ...storeToasts.slice(-3).reverse().map((t) => ({ key: `s${t.id}`, t1: t.text, t2: undefined as string | undefined, tone: t.level as Note['tone'], action: undefined as Note['action'], close: () => dismissStore(t.id) })),
    ...notes.map((n) => ({ key: `n${n.id}`, t1: n.t1, t2: n.t2, tone: n.tone, action: n.action, close: () => setNotes((l) => l.filter((x) => x.id !== n.id)) })),
  ].slice(0, 4);

  return (
    <div ref={box} className="toasts" aria-live="polite">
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
