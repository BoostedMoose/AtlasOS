// An app in the same window, over the map: on a phone and in the app on the home screen, where a second window has no way
// back. Its page comes through AtlasOS's other port, which is another origin, so it reaches nothing of this page.
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { needsYou } from '@atlas/protocol';
import { act, useAtlas } from '../state.ts';
import { canFrame } from '../ui/appaddress.ts';
import { closeApp, minimizeApp, showApp, started, takeNext, useAppFrame } from '../ui/appframe.ts';
import { openAttention } from '../ui/attention.ts';
import { addressOf, Btn, CloseIcon, cx, Icon, message, openWindow, stopApp } from '../ui/index.tsx';
import { AppSymbol, startableApp, stateOf, ThingLog } from '../ui/things.tsx';
import { useVisualViewport } from './common.tsx';
import { setCovered } from './mapview.ts';
import './appframe.css';

/** no allow-top-navigation: a page of an app must not take the place of AtlasOS */
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox';
const I = {
  again: 'M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6', out: 'M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5', down: 'M5 9l7 7 7-7',
  stop: 'M12 3v8M7 6.3a8 8 0 1 0 10 0',
};

export function AppFrame({ phone }: { phone: boolean }) {
  const app = useAppFrame((s) => s.app);
  const shown = useAppFrame((s) => s.shown);
  useEffect(() => { setCovered(!!app && shown, 'app'); return () => setCovered(false, 'app'); }, [app, shown]);
  return app ? <Frame key={app} id={app} phone={phone} /> : null;
}

/** On the map of a wide window: the app that was put away, one click brings it back. The phone has it in its top row. */
export function MinimizedApp() {
  const { app: id, shown } = useAppFrame();
  const app = useAtlas((s) => (id ? s.things[id] : undefined));
  if (!app || shown) return null;
  return <button type="button" className="miniapp" onClick={() => showApp(app.id)} aria-label={`Back to ${app.name}`} title={`Back to ${app.name}`}><AppSymbol app={app} /></button>;
}

function Frame({ id, phone }: { id: string; phone: boolean }) {
  const { shown, start, next } = useAppFrame();
  const t = useAtlas((s) => s.things[id]);
  const other = useAtlas((s) => (next ? s.things[next]?.name ?? 'the other app' : ''));
  const waits = useAtlas((s) => s.attention.some((a) => needsYou(a)));
  const box = useRef<HTMLElement>(null);
  useVisualViewport(box);
  const [page, setPage] = useState<{ src: string; round: number } | null>(null);
  const [problem, setProblem] = useState<{ text: string; question?: string; port?: boolean } | null>(null);
  /** the start is on its way, and what the server says about it */
  const [asked, setAsked] = useState<string | null>(null);
  const [ran, setRan] = useState(false);
  /** Stop was tapped and waits for a yes */
  const [ending, setEnding] = useState(false);
  const name = t?.name ?? id.replace(/^app:/, ''), state = t ? stateOf(t) : 'gone', startable = !!t && startableApp(t);

  const run = async () => {
    setProblem(null);
    setAsked('');
    try {
      const r = await act<{ status?: string; message?: string; question?: string } | null>('app.start', { app: id });
      if (r?.status === 'asked') { setAsked(null); setProblem({ text: r.message ?? 'It waits for your answer.', question: r.question }); }
      else setAsked((a) => (a === null ? a : r?.message ?? ''));
    } catch (e) { setAsked(null); setProblem({ text: message(e) }); }
  };
  useEffect(() => {
    if (!start || next) return;
    started();
    if (state === 'stopped' && startable) void run();
  }, [start, next]); // eslint-disable-line react-hooks/exhaustive-deps

  // the address once it runs, and its page anew each time it runs again
  useEffect(() => {
    if (state !== 'stopped') setAsked(null);
    if (state === 'starting' || state === 'running') setRan(true);
    if (state !== 'running') return;
    let off = false;
    setProblem(null);
    addressOf(id).then((src) => {
      if (off) return;
      if (canFrame(src, location)) setPage((p) => ({ src, round: (p?.round ?? 0) + 1 }));
      else setProblem({ port: true, text: 'Apps come through the second port of AtlasOS, and that one is closed. Switch on “Also serve over HTTPS” in Settings → Access: it opens the port. You go on using AtlasOS over http.' });
    }).catch((e) => { if (!off) setProblem({ text: message(e) }); });
    return () => { off = true; };
  }, [id, state]);

  // the keys go to the window that is seen
  useEffect(() => { if (shown) box.current?.focus({ preventScroll: true }); }, [shown]);

  const say = (title: string, text?: ReactNode, buttons?: ReactNode, log?: boolean) => (
    <div className="af-say">
      <b>{title}</b>
      {text && <p>{text}</p>}
      {buttons && <div className="acts">{buttons}</div>}
      {log && <ThingLog thing={id} limit={5} />}
    </div>
  );
  const over = next ? say(`Open ${other}?`, `One app at a time can be open here. The page of ${name} closes, the app itself keeps running.`, <><Btn kind="pri" onClick={() => takeNext(true)}>Open {other}</Btn><Btn onClick={() => takeNext(false)}>Back to {name}</Btn></>)
    : state === 'gone' ? say(`${name} is not set up any more`)
      : problem?.question ? say(`${name} waits for you`, problem.text, <Btn kind="pri" onClick={() => { closeApp(); openAttention(problem.question); }}>Show the question</Btn>)
        : state === 'starting' || asked !== null ? say(`Starting ${name}…`, asked)
          : state === 'stopping' ? say(`Stopping ${name}…`)
            : state !== 'running' ? say(ran || problem ? `${name} stopped` : `${name} is not running`, problem?.text ?? (startable ? undefined : 'AtlasOS has no start command for it.'), startable && <Btn kind="pri" onClick={run}>Start</Btn>, ran || !!problem)
              : ending ? say(`Stop ${name}?`, 'The app ends, also for other devices that have it open. What is not saved in it is lost.', <><Btn kind="danger" onClick={() => { setEnding(false); return stopApp(id); }}>Stop {name}</Btn><Btn onClick={() => setEnding(false)}>Keep it running</Btn></>)
              : problem ? say(`${name} cannot open here`, problem.text)
                : page ? null : say(`Opening ${name}…`);

  const tool = (label: string, icon: ReactNode, onClick: () => void, dot = false) => <button type="button" className="ib" onClick={onClick} aria-label={label} title={label}>{icon}{dot && <i className="dot warn" />}</button>;
  return (
    <section ref={box} className={cx('atlas-root appframe', phone && 'phone', !shown && 'away')} role="dialog" aria-modal="true" aria-label={name} tabIndex={-1} inert={!shown}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') minimizeApp(); }}>
      <header>
        {t && <AppSymbol app={t} />}
        <b>{name}</b>
        {page && tool('Load again', <Icon d={I.again} size={18} />, () => setPage({ ...page, round: page.round + 1 }))}
        {tool('Open in the browser', <Icon d={I.out} size={18} />, () => void openWindow(id))}
        {startable && state === 'running' && tool('Stop the app', <Icon d={I.stop} size={18} />, () => setEnding(true))}
        {tool(waits ? 'Back to the map. Something waits for you' : 'Back to the map', <Icon d={I.down} size={20} />, minimizeApp, waits)}
        {tool('Close. The app keeps running', <CloseIcon />, closeApp)}
      </header>
      <div className="af-page">
        {page && <iframe key={page.round} src={page.src} title={name} sandbox={SANDBOX} allow="fullscreen" inert={!!over} />}
        {over}
      </div>
    </section>
  );
}
