// What a connected service and Atlas (or a model) said to each other. The owner reads along and can stop an answer;
// writing is between the service and the model.
import { useEffect, useState } from 'react';
import type { CoreMessage, ServiceEntry } from '@atlas/protocol';
import { act, mergeById, useAtlas } from '../../state.ts';
import { Btn, call, Confirm, CoreMark, Empty, Icon, Kind, message } from '../../ui/index.tsx';
import { PROVIDER_NAMES, ProviderMark } from '../../ui/marks.tsx';
import { Answer, CopyAction, JumpToEnd, Typing } from '../../ui/messages.tsx';
import { useStickToEnd } from '../../ui/scroll.ts';
import { LEVEL_NAMES, shortModel, useTalk } from '../../ui/talk.ts';
import { openSettings } from '../settings/nav.ts';
import { ActionRow } from '../core/index.tsx';
import { Head } from './panes.tsx';

const NONE: ServiceEntry[] = [];

function useEntries(id: string) {
  const online = useAtlas((s) => s.connection === 'online');
  const entries = useAtlas((s) => s.serviceEntries[id]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!online) return;
    let off = false;
    act<ServiceEntry[]>('gateway.talk', { id }).then((list) => {
      useAtlas.setState((s) => ({ serviceEntries: { ...s.serviceEntries, [id]: mergeById(list, s.serviceEntries[id] ?? NONE) } }));
      if (!off) { setLoaded(true); setError(null); }
    }).catch((e) => { if (!off) setError(message(e)); });
    return () => { off = true; };
  }, [id, online]);
  return { entries: entries ?? NONE, error, loaded };
}

/** A tool the service runs itself; what it returned is in the text. */
function ToolRow({ e, name }: { e: ServiceEntry; name: string }) {
  const [open, setOpen] = useState(false);
  const params = e.action?.params === undefined ? '' : typeof e.action.params === 'string' ? e.action.params : JSON.stringify(e.action.params);
  return (
    <div className="flex w-full max-w-[94%] flex-col gap-1 self-start">
      <div className="msg act" style={{ maxWidth: '100%' }} title={`${name} runs this tool itself. ${params}`}>
        <span className="ic">→</span>
        <span className="tx"><b>{name} › {e.action?.name}</b>{params === '{}' ? '' : params}</span>
        {e.done === false ? <span className="text-muted">no result yet</span> : <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'hide result' : 'result'}</button>}
      </div>
      {open && <pre className="m-0 max-h-72 overflow-auto rounded-[10px] border border-line bg-ground px-3 py-2 font-mono text-[11.5px] leading-snug break-words whitespace-pre-wrap text-text-2">{e.text || '(empty)'}</pre>}
    </div>
  );
}

const asAction = (e: ServiceEntry): CoreMessage => ({ id: e.id, role: 'action', text: e.text, ts: e.ts, done: e.done !== false, action: e.action });

export function ServiceView({ id }: { id: string }) {
  const t = useAtlas((s) => s.serviceTalks[id]);
  const { entries, error, loaded } = useEntries(id);
  const [remove, setRemove] = useState(false);
  const { end, away, jump } = useStickToEnd(entries);
  if (!t) return <><Head title="Service" /><div className="convscroll"><div className="convcol"><Empty>This conversation is not kept (any more).</Empty></div></div></>;
  const core = t.model === 'core';
  const who = core ? 'Atlas' : PROVIDER_NAMES[t.model ?? ''] ?? t.model ?? 'The model';
  const mark = core ? <CoreMark /> : t.via === 'mcp' ? undefined : <ProviderMark provider={t.model ?? 'local'} />;
  const last = entries.at(-1);
  return (
    <>
      <Head
        mark={mark} title={t.title}
        meta={<>
          {t.name} {t.via === 'mcp' ? 'used actions with a model of its own' : `asked ${who}`}
          {t.level && <> · rights: <button type="button" className="ilnk" onClick={() => openSettings('connections', null, 'connections.keys')} title="Change what this service may do">{LEVEL_NAMES[t.level]}</button></>}
        </>}
        actions={<>
          {t.running && <><Kind tone="teal">answering</Kind><Btn onClick={() => void call('gateway.stop', { id })}>Stop</Btn></>}
          <button type="button" className="ib" onClick={() => setRemove(!remove)} aria-label="Delete conversation" title="Delete conversation"><Icon size={15} d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /></button>
        </>}
      />
      <div className="convscroll">
        <div className="convcol">
          {remove && <Confirm text="Delete this conversation? The service is not told, and may go on with it." label="Delete" onCancel={() => setRemove(false)} onGo={async () => { await call('gateway.forget', { id }, 'Conversation deleted'); useTalk.getState().show(null); }} />}
          <div className="msgs" aria-live="polite">
            {!entries.length && (error ? <div className="empty bad">{error}</div> : <Empty>{loaded ? 'Nothing is kept of it.' : 'Loading the conversation…'}</Empty>)}
            {entries.map((e) => {
              if (e.role === 'service') return <div key={e.id} className="turn"><div className="msg me bycore" title={`${t.name}, ${new Date(e.ts).toLocaleString()}`}>{e.text}</div></div>;
              if (e.role === 'action') return <ActionRow key={e.id} m={asAction(e)} />;
              if (e.role === 'tool') return <ToolRow key={e.id} e={e} name={t.name} />;
              if (e.role === 'error') return <div key={e.id} className="msg failed" role="alert"><div>{e.text}</div></div>;
              return (
                <Answer key={e.id} name={who} avatar={mark} text={e.text} reasoning={e.reasoning} since={e.ts} done={e.done !== false}
                  foot={e.done !== false && e.text ? <div className="macts">{e.model && <span className="via">{shortModel(e.model)}</span>}<CopyAction text={e.text} /></div> : null} />
              );
            })}
            {t.running && last && last.role !== 'answer' && last.done !== false && <div className="msg core"><span className="av">{mark}</span><Typing label={`${who} is working`} since={last.ts} /></div>}
            <div ref={end} />
          </div>
          <div className="runbar">
            {away && <JumpToEnd onClick={jump} writing={!!t.running} />}
            <div className="chint">Between {t.name} and {who}, for you to read. {core ? 'Atlas does not know about it when it talks to you.' : ''}</div>
          </div>
        </div>
      </div>
    </>
  );
}
