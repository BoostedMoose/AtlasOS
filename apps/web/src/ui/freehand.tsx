// Autonomous Loop ("free" in the code) for one agent run: what it covers, and giving or taking it back. The rules are under Settings → Rules.
import { useEffect, useState } from 'react';
import { FREE_ACTIONS, RUN_ACTIONS, type Session } from '@atlas/protocol';
import { act, useAtlas } from '../state.ts';
import { Btn, message } from './index.tsx';

export interface FreeOffer { ok: boolean; reason?: string; copy: boolean; allow: string[]; ask: string[]; never: string[] }

/** What a free hand would cover for a run or for a start; null while asking the server. */
export function useFreeOffer(want: { session: string } | { project: string; provider: string; model?: string } | null): { offer: FreeOffer | null; error: string | null } {
  const [state, setState] = useState<{ offer: FreeOffer | null; error: string | null }>({ offer: null, error: null });
  const key = want ? JSON.stringify(want) : '';
  useEffect(() => {
    setState({ offer: null, error: null });
    if (!key) return;
    let off = false;
    // typing a model name asks once at the end, not for every letter
    const timer = setTimeout(() => {
      act<FreeOffer>('agent.freeHand', JSON.parse(key)).then((offer) => { if (!off) setState({ offer, error: null }); }, (e) => { if (!off) setState({ offer: null, error: message(e) }); });
    }, 250);
    return () => { off = true; clearTimeout(timer); };
  }, [key]);
  return state;
}

/** Labels in one sentence: "Change files, commit and branch". Rules for single commands ("git push") stay as they are. */
const words = (list: string[]) => list.map((x, i) => (i && /^[A-Z][a-z]/.test(x) ? x[0].toLowerCase() + x.slice(1) : x)).join(', ');

export function FreeOfferText({ offer, error }: { offer: FreeOffer | null; error?: string | null }) {
  if (error) return <div className="why bad">{error}</div>;
  if (!offer) return <div className="why">Checking the rules…</div>;
  if (!offer.ok) return <div className="why">No Autonomous Loop here: {offer.reason}</div>;
  return (
    <div className="freetext">
      <div><b>Without asking:</b> {words(offer.allow) || 'nothing'}.</div>
      <div><b>Still asks for:</b> {offer.ask.length ? `${words(offer.ask)}, and everything outside the project` : 'everything outside the project'}.</div>
      {offer.never.length > 0 && <div><b>Not at all:</b> {words(offer.never)}.</div>}
      {offer.copy && <div>This is AtlasOS itself: the agent works in a copy, does not stop to ask, never pushes, and the result comes to you under Proposals.</div>}
    </div>
  );
}

/** In a run: whether it has a free hand, with the way to give it or take it back. */
export function FreeHandRow({ s }: { s: Session }) {
  const has = useAtlas((st) => st.actions.some((a) => a.name === 'agent.free'));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const { offer, error } = useFreeOffer(open ? { session: s.id } : null);
  useEffect(() => { setOpen(false); setFailed(null); }, [s.id]);
  if (!has || !s.controllable || s.mandate) return null;
  const set = async (on: boolean) => {
    setBusy(true);
    setFailed(null);
    try { await act('agent.free', { session: s.id, on }); setOpen(false); } catch (e) { setFailed(message(e)); } finally { setBusy(false); }
  };
  const more = Object.entries(s.free?.rules ?? {}).filter(([, v]) => v === 'allow').map(([id]) => [...FREE_ACTIONS, ...RUN_ACTIONS].find((a) => a.id === id)?.label ?? id);
  return (
    <div className="freerow">
      <div className="fr">
        <span>{s.free ? <><b>Autonomous Loop:</b> works in the project without asking for each step{more.length ? `; also allowed: ${words(more)}` : ''}</> : 'Asks before each change'}</span>
        <button type="button" className="lnk" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'close' : s.free ? 'what it covers' : 'start Autonomous Loop'}</button>
        {s.free && <Btn sm kind="plain" disabled={busy} onClick={() => void set(false)}>Take back</Btn>}
      </div>
      {open && (
        <>
          <FreeOfferText offer={offer} error={error} />
          {!s.free && offer?.ok && (offer.copy
            ? <div className="why">A run cannot move into a copy. Start the task again as an Autonomous Loop.</div>
            : <div className="acts"><Btn sm kind="pri" disabled={busy} onClick={() => void set(true)}>Start Autonomous Loop</Btn></div>)}
        </>
      )}
      {failed && <div className="why bad">{failed}</div>}
    </div>
  );
}
