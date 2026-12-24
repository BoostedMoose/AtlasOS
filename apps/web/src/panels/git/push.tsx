// What would go out, before it does: every commit, who it names, the files, and what looks private.
import { useEffect, useState } from 'react';
import type { GitOutgoing, GitStatus } from '@atlas/protocol';
import { act } from '../../state.ts';
import { Btn, cx, Empty, fmtAgo, message, Sec, useNow } from '../../ui/index.tsx';
import { Counts } from '../../ui/diff.tsx';
import { count, Note, run, toast, Waiting } from './parts.tsx';
import { back, show } from './store.ts';

interface Pushed { pushed: boolean; outgoing?: GitOutgoing; note: string }

export function PushView({ s, branch }: { s: GitStatus; branch?: string }) {
  const now = useNow(30_000);
  const [o, setO] = useState<GitOutgoing | null>(null);
  const [error, setError] = useState<string>();
  const [follow, setFollow] = useState(true);
  const [sure, setSure] = useState(false);
  const look = async () => {
    setError(undefined);
    try { const r = await act<Pushed>('git.push', { project: s.project, ...(branch ? { branch } : {}) }); setO(r.outgoing ?? null); setSure(false); } catch (e) { setError(message(e)); }
  };
  useEffect(() => { setO(null); void look(); }, [s.project, branch]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!o) return <Waiting error={error} again={look} />;
  const send = async () => {
    const r = await run<Pushed>('git.push', { project: s.project, branch: o.branch, seen: o.head, ...(!o.hasUpstream && follow ? { setUpstream: true } : {}), ...(sure ? { confirm: true } : {}) });
    if (!r) return;
    toast(r.note, r.pushed ? 'ok' : 'warn');
    if (r.pushed) back(); else if (r.outgoing) { setO(r.outgoing); setSure(false); }
  };
  const nothing = !o.total && !o.newBranch;
  return (
    <>
      <div className="ttl gttl">{o.branch} → {o.remote}/{o.target}</div>
      <div className="sub mono">{o.url}{o.newBranch && ' · a new branch there'}</div>
      {!o.fresh && <Note tone="warn">The remote did not answer, so this counts from the last time it did.</Note>}
      {o.blocked && <Note tone="warn">{o.blocked}</Note>}
      {o.warnings.length > 0 && (
        <Note tone="warn">
          <b>Look at this first</b>
          <ul>{o.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          {!o.blocked && <label className="check"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />It may go out as it is</label>}
        </Note>
      )}
      {nothing ? <Empty>Everything is on the remote already.</Empty> : (
        <>
          <Sec label={count(o.total, 'commit')} />
          {o.commits.map((c) => (
            <button key={c.hash} type="button" className="gline" onClick={() => show({ kind: 'commit', commit: c.hash })}>
              <div className="gt"><b>{c.subject}</b><small>{c.short} · {fmtAgo(c.at, now)}</small>
                {[c.author, ...(c.committer.name !== c.author.name || c.committer.email !== c.author.email ? [c.committer] : [])].map((p, i) => <small key={i} className={cx(!p.public && 'warn')}>{p.name}{p.email && ` <${p.email}>`}</small>)}
              </div>
            </button>
          ))}
          {o.total > o.commits.length && <Note>{count(o.total - o.commits.length, 'more commit')}.</Note>}
          {!o.total && <Note>No new commits: only the branch is new there.</Note>}
          {o.files.length > 0 && <><Sec label={count(o.files.length, 'file')} />{o.files.map((f, i) => <div key={i} className="gpath"><span>{f.path}</span><Counts added={f.added} deleted={f.deleted} /></div>)}</>}
        </>
      )}
      {!nothing && !o.blocked && (
        <div className="gsend">
          {!o.hasUpstream && <label className="check"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />Let the branch follow {o.remote}/{o.target}</label>}
          <Btn kind="pri" disabled={o.warnings.length > 0 && !sure} onClick={send}>{o.total ? `Push ${count(o.total, 'commit')}` : 'Push the branch'}</Btn>
        </div>
      )}
    </>
  );
}
