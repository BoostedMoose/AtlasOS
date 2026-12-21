// Decision renderer: options with consequences, effort and refs; the agent's recommendation marked.
// The owner chooses one (optionally with a note); the choice goes out with sheet.decide.
import { useState } from 'react';
import type { Sheet } from '@atlas/protocol';
import { useAtlas } from '../state.ts';
import { RefChip } from './RefLink.tsx';
import { errorText, isMissingAction, useSheetSource } from './source.ts';
import { ago } from './templates.ts';
import type { DecisionContent } from './types.ts';

export function Decision({ c, sheet }: { c: DecisionContent; sheet: Sheet }) {
  const source = useSheetSource();
  const [picking, setPicking] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [local, setLocal] = useState<Sheet['decision'] | null>(null);
  const decided = sheet.decision ?? local ?? null;
  const by = sheet.author ?? 'The agent';

  const send = async (option: string) => {
    setBusy(true);
    setError(null);
    try {
      await source.decide(sheet.id, option, note.trim() || undefined);
      setLocal({ option, at: Date.now(), by: 'owner', ...(note.trim() ? { note: note.trim() } : {}) });
      setPicking(null);
      useAtlas.getState().toast(`Decision sent: ${option}`, 'ok');
    } catch (e) {
      setError(isMissingAction(e) ? 'Decisions cannot be sent yet: this server has no sheet.decide action.' : errorText(e));
    } finally { setBusy(false); }
  };

  return (
    <div className="sh-dec">
      {c.question && c.question !== sheet.title && <div className="q">{c.question}</div>}
      {c.context && <p className="ctx">{c.context}</p>}
      <div className="opts">
        {c.options.map((o) => {
          const rec = c.recommend === o.id;
          const chosen = decided?.option === o.id;
          return (
            <div key={o.id} className={`opt ${rec ? 'rec' : ''} ${chosen ? 'chosen' : ''} ${decided && !chosen ? 'dim' : ''} ${picking === o.id ? 'picking' : ''}`}>
              <div className="oh">
                <span className="ol">{o.id}</span>
                <b>{o.title}</b>
              </div>
              {rec && <span className="sh-kind teal">Recommended</span>}
              {(o.pros.length > 0 || o.cons.length > 0) && (
                <ul>
                  {o.pros.map((p, i) => <li key={`p${i}`} className="pl"><i>+</i>{p}</li>)}
                  {o.cons.map((p, i) => <li key={`m${i}`} className="mi"><i>−</i>{p}</li>)}
                </ul>
              )}
              {o.effort && <div className="ef"><span className="sh-cap">Effort</span> <span className="mono">{o.effort}</span></div>}
              {o.refs.length > 0 && <div className="sh-chips">{o.refs.map((r) => <RefChip key={r} refId={r} />)}</div>}
              {decided ? (chosen && <div className="ch">Chosen by {decided.by ?? 'owner'} · {ago(decided.at)}</div>)
                : picking === o.id ? (
                  <div className="confirm">
                    <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder={`Note for ${by} (optional)`} rows={2} aria-label="Note with the choice" />
                    <div className="row">
                      <button type="button" className="sh-btn pri" disabled={busy} onClick={() => send(o.id)}>{busy ? 'Sending…' : `Send ${o.id}`}</button>
                      <button type="button" className="sh-btn ghost" disabled={busy} onClick={() => { setPicking(null); setError(null); }}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className={`sh-btn ${rec ? 'pri' : ''} choose`} onClick={() => { setPicking(o.id); setError(null); }}>Choose {o.id}</button>
                )}
            </div>
          );
        })}
      </div>
      {error && <div className="sh-quiet bad">{error}</div>}
      {(c.recommend || c.why) && (
        <div className="sh-rec">
          <span className="sh-cap">{by} recommends {c.recommend ?? ''}</span>
          {c.why && <p>{c.why}</p>}
        </div>
      )}
      {decided && (
        <div className="sh-rec done">
          <span className="sh-cap">Decided · {decided.option}{decided.at ? ` · ${new Date(decided.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}</span>
          <p>{decided.note ? `“${decided.note}”` : `${by} was told and continues with ${decided.option}.`}</p>
        </div>
      )}
    </div>
  );
}
