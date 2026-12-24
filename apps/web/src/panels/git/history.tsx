// The commits of a branch, and one commit with its lines.
import { useEffect, useState } from 'react';
import type { GitCommit, GitCommitDetail, GitStatus } from '@atlas/protocol';
import { Btn, Empty, fmtAgo, fmtDate, Kind, useNow } from '../../ui/index.tsx';
import { DiffView } from '../../ui/diff.tsx';
import { count, moreOf, run, Waiting } from './parts.tsx';
import { show, useAsked } from './store.ts';

const PAGE = 40;
interface Log { commits: GitCommit[]; more: boolean }

export function CommitLine({ c, now }: { c: GitCommit; now: number }) {
  return (
    <button type="button" className="gline" onClick={() => show({ kind: 'commit', commit: c.hash })}>
      <div className="gt">
        <b>{c.subject}</b>
        <small>{c.short} · {c.author} · {fmtAgo(c.at, now)}{c.unpushed && <span className="warn"> · not pushed</span>}</small>
      </div>
      {c.refs.length > 0 && <span className="grefs">{c.refs.slice(0, 3).map((r) => <Kind key={r} tone="teal">{r}</Kind>)}</span>}
    </button>
  );
}

export function History({ s }: { s: GitStatus }) {
  const now = useNow(30_000);
  const { data, error, reload } = useAsked<Log>('git.log', { project: s.project, limit: PAGE });
  const [older, setOlder] = useState<Log | null>(null);
  // a new commit moves everything down: begin again
  const first = data?.commits[0]?.hash;
  useEffect(() => setOlder(null), [first, s.project]);
  if (!data) return s.head ? <Waiting error={error} again={reload} /> : <Empty>There is no commit yet.</Empty>;
  const all = [...data.commits, ...(older?.commits ?? [])];
  return (
    <>
      {all.map((c) => <CommitLine key={c.hash} c={c} now={now} />)}
      {!all.length && <Empty>There is no commit yet.</Empty>}
      {(older ?? data).more && <div className="acts gend"><Btn sm kind="ghost" onClick={async () => { const r = await run<Log>('git.log', { project: s.project, limit: PAGE, skip: all.length }); if (r) setOlder({ commits: [...(older?.commits ?? []), ...r.commits], more: r.more }); }}>Show older ones</Btn></div>}
    </>
  );
}

export function CommitView({ project, commit }: { project: string; commit: string }) {
  const { data: c, error, reload } = useAsked<GitCommitDetail>('git.show', { project, commit });
  if (!c) return <Waiting error={error} again={reload} />;
  return (
    <>
      <div className="ttl gttl">{c.subject}</div>
      <div className="sub">{c.author} · {fmtDate(c.at)} · <span className="mono">{c.short}</span>{c.parents > 1 && ' · a merge'}{c.unpushed && <span className="warn"> · not pushed</span>}</div>
      {c.body && <pre className="gbody-text">{c.body}</pre>}
      {c.diff.files.length ? <DiffView files={c.diff.files} left={c.diff.more} more={moreOf({ project, commit: c.hash })} /> : <Empty>{c.parents > 1 ? 'The merge itself changed no lines.' : `${count(0, 'file')} changed.`}</Empty>}
    </>
  );
}
