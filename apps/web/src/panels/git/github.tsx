// Pull requests, their checks, and the workflow runs. Everything here asks GitHub with the owner's token.
import { useEffect, useMemo, useState } from 'react';
import type { GitCommit, GitDiff, GithubChecks, GithubPull, GithubPullDetail, GithubRun, GithubStatus, GitStatus } from '@atlas/protocol';
import { Btn, Empty, fmtAgo, Kind, Md, Sec, useNow } from '../../ui/index.tsx';
import { Counts, DiffView } from '../../ui/diff.tsx';
import { Check, checkWord, count, moreOf, Note, run, toast, Waiting } from './parts.tsx';
import { ask, back, show, useAsked } from './store.ts';

function Token({ status, reload }: { status: GithubStatus; reload: () => void }) {
  const [open, setOpen] = useState(!status.works);
  const [token, setToken] = useState('');
  const store = async (value: string) => { if (await run('github.token', { token: value }, value ? 'Token stored.' : 'Token removed.')) { setToken(''); reload(); } };
  if (!open) return <div className="acts gend"><Btn sm kind="ghost" onClick={() => setOpen(true)}>Change the token</Btn></div>;
  return (
    <form className="gtoken" onSubmit={(e) => { e.preventDefault(); if (token.trim()) void store(token.trim()); }}>
      <p>Pull requests and checks need a token. On GitHub, open Settings → Developer settings → <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">Fine-grained tokens</a>, choose only the repositories you want here, and give it:</p>
      <ul><li>Pull requests: read and write</li><li>Contents: read and write (for merging)</li><li>Actions and Commit statuses: read</li></ul>
      <input className="inp" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_…" aria-label="GitHub token" />
      <div className="acts"><Btn kind="pri" disabled={!token.trim()} onClick={() => store(token.trim())}>Store the token</Btn>
        {status.hasToken && <Btn kind="ghost" onClick={() => ask({ text: 'Remove the stored token? It stays valid on GitHub until you delete it there.', label: 'Remove', go: () => store('') })}>Remove the stored one</Btn>}</div>
      <p className="mu">It is kept in the vault on this computer and never shown again. Pushing does not use it; that is git’s own sign-in.</p>
    </form>
  );
}

const PullLine = ({ p, now }: { p: GithubPull; now: number }) => (
  <button type="button" className="gline" onClick={() => show({ kind: 'pull', number: p.number })}>
    <div className="gt"><b>{p.title}</b><small>#{p.number} · {p.head} → {p.base} · {p.author} · {fmtAgo(p.updatedAt, now)}</small></div>
    <span className="grefs">{p.draft && <Kind>draft</Kind>}{p.state !== 'open' && <Kind tone={p.state === 'merged' ? 'teal' : undefined}>{p.state}</Kind>}</span>
  </button>
);

export function GithubTab({ s }: { s: GitStatus }) {
  const now = useNow(30_000);
  const [state, setState] = useState<'open' | 'all'>('open');
  const status = useAsked<GithubStatus>('github.status', { project: s.project });
  const works = !!status.data?.works;
  const pulls = useAsked<GithubPull[]>('github.pulls', works ? { project: s.project, state } : null);
  const runs = useAsked<GithubRun[]>('github.runs', works ? { project: s.project } : null, 60_000);
  const g = status.data;
  if (!g) return <Waiting error={status.error} again={status.reload} />;
  if (!g.repo) return <Empty>{g.reason ?? 'The remote of this project is not on github.com.'}</Empty>;
  return (
    <>
      <div className="sub gsubhead"><a className="tt" href={`https://github.com/${g.repo}`} target="_blank" rel="noreferrer">{g.repo}</a>{g.visibility && ` · ${g.visibility}`}</div>
      {g.reason && <Note tone={g.hasToken ? 'warn' : undefined}>{g.reason}</Note>}
      {works && (
        <>
          <Sec label="Pull requests" right={s.writable && <Btn sm onClick={() => show({ kind: 'new-pull' })}>New</Btn>} />
          {pulls.data ? pulls.data.length ? pulls.data.map((p) => <PullLine key={p.number} p={p} now={now} />) : <Empty>{state === 'open' ? 'No pull request is open.' : 'There is no pull request yet.'}</Empty> : <Waiting error={pulls.error} again={pulls.reload} />}
          <button type="button" className="lnk" onClick={() => setState(state === 'open' ? 'all' : 'open')}>{state === 'open' ? 'Show closed ones too' : 'Only open ones'}</button>
          <Sec label="Workflow runs" />
          {runs.data ? runs.data.length ? runs.data.slice(0, 15).map((r) => (
            <a key={r.id} className="gline" href={r.url} target="_blank" rel="noreferrer"><Check state={r.state} /><div className="gt"><b>{r.title}</b><small>{r.name} · {r.branch} · {checkWord(r.state)} · {fmtAgo(r.at, now)}</small></div></a>
          )) : <Empty>No workflow has run yet.</Empty> : <Waiting error={runs.error} again={runs.reload} />}
        </>
      )}
      <Token key={String(works)} status={g} reload={() => void status.reload()} />
    </>
  );
}

function Checks({ c }: { c: GithubChecks }) {
  return (
    <>
      <Sec label="Checks" right={<Check state={c.state} word />} />
      {c.checks.map((x, i) => {
        const inner = <><Check state={x.state} /><div className="gt"><b>{x.name}</b><small>{x.detail ?? checkWord(x.state)}</small></div></>;
        return x.url ? <a key={i} className="gline" href={x.url} target="_blank" rel="noreferrer">{inner}</a> : <div key={i} className="gline">{inner}</div>;
      })}
      {!c.checks.length && <Note>No checks ran for its last commit.</Note>}
      {c.note && <Note>{c.note}</Note>}
    </>
  );
}

const HOW = { merge: 'Merge commit', squash: 'Squash into one', rebase: 'Rebase' } as const;

function Files({ s, base, head }: { s: GitStatus; base: string; head: string }) {
  const project = s.project, remote = s.remotes.includes('origin') ? 'origin' : s.remotes[0];
  const params = useMemo(() => ({ project, from: `${remote}/${base}`, to: head, parted: true }), [project, remote, base, head]);
  const { data, error, reload } = useAsked<GitDiff>('git.diff', params);
  if (data) return <DiffView files={data.files} left={data.more} more={moreOf(params)} />;
  return error ? <Note>{error} <Btn sm kind="ghost" onClick={async () => { if (await run('git.fetch', { project })) await reload(); }}>Fetch</Btn></Note> : <Waiting />;
}

export function PullView({ s, number }: { s: GitStatus; number: number }) {
  const [how, setHow] = useState<keyof typeof HOW>('merge');
  const [diff, setDiff] = useState(false);
  // checks go on while one looks
  const { data: p, error, reload } = useAsked<GithubPullDetail>('github.pull', { project: s.project, number }, 20_000);
  if (!p) return <Waiting error={error} again={reload} />;
  const state = p.checks.state;
  const merge = () => ask({
    text: `Merge #${p.number} into "${p.base}" on GitHub?`, label: 'Merge',
    points: [HOW[how], ...(state === 'failed' ? ['Checks have failed.'] : state === 'running' ? ['Checks are still running.'] : [])],
    go: async () => { if (await run('github.pull.merge', { project: s.project, number, method: how, sha: p.headSha }, `#${p.number} is merged. Fetch or pull to have it here.`)) await reload(); },
  });
  return (
    <>
      <div className="ttl gttl">{p.title}</div>
      <div className="sub"><a className="tt" href={p.url} target="_blank" rel="noreferrer">#{p.number}</a> · {p.author} · {p.head} → {p.base} · {p.draft ? 'draft' : p.state}</div>
      <div className="sub">{count(p.commits, 'commit')} · {count(p.files, 'file')} <Counts added={p.added} deleted={p.deleted} /></div>
      {p.body.trim() && <div className="gmd"><Md text={p.body} /></div>}
      <Checks c={p.checks} />
      {p.state === 'open' && (
        <>
          <Sec label="Merge" />
          {p.draft ? <Note>It is a draft. Mark it as ready on GitHub first.</Note> : p.mergeable === false ? <Note tone="warn">It has conflicts with "{p.base}". Merge "{p.base}" into its branch first.</Note> : (
            <>
              {p.mergeable === null && <Note>GitHub is still working out whether it can be merged.</Note>}
              {p.mergeState === 'blocked' && <Note tone="warn">GitHub holds it back: a review or a check is missing.</Note>}
              <div className="acts"><div className="seg" role="radiogroup" aria-label="How to merge">{(Object.keys(HOW) as (keyof typeof HOW)[]).map((k) => <button key={k} type="button" role="radio" aria-checked={how === k} className={how === k ? 'on' : ''} onClick={() => setHow(k)}>{HOW[k]}</button>)}</div>
                <Btn kind="pri" onClick={merge}>Merge…</Btn></div>
            </>
          )}
        </>
      )}
      <Sec label="Changes" />
      {diff ? <Files s={s} base={p.base} head={p.headSha} /> : <Btn sm onClick={() => setDiff(true)}>Read the changes</Btn>}
    </>
  );
}

export function NewPull({ s }: { s: GitStatus }) {
  const status = useAsked<GithubStatus>('github.status', { project: s.project });
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [base, setBase] = useState('');
  const [draft, setDraft] = useState(false);
  const main = status.data?.defaultBranch;
  useEffect(() => { if (main) setBase((b) => b || main); }, [main]);
  useEffect(() => { void run<{ commits: GitCommit[] }>('git.log', { project: s.project, limit: 1 }).then((r) => { if (r?.commits[0]) setTitle((t) => t || r.commits[0].subject); }); }, [s.project]);
  if (!status.data) return <Waiting error={status.error} again={status.reload} />;
  if (!s.branch) return <Empty>No branch is checked out.</Empty>;
  if (s.branch === base) return <Empty>You are on "{base}" itself. Create a branch with the changes first (Branches → New branch).</Empty>;
  const create = async () => {
    const p = await run<GithubPull>('github.pull.create', { project: s.project, title: title.trim(), body, head: s.branch, base: base.trim(), draft });
    if (!p) return;
    toast(`Pull request #${p.number} is open.`);
    back();
    show({ kind: 'pull', number: p.number });
  };
  const there = !!s.upstream && !s.upstreamGone;
  return (
    <>
      <div className="ttl gttl">New pull request</div>
      <div className="sub">{s.branch} → {base || '…'} in {status.data.repo}</div>
      {(!there || s.ahead > 0) && <Note tone="warn">{there ? `${count(s.ahead, 'commit')} of this branch ${s.ahead === 1 ? 'is' : 'are'} not pushed yet.` : 'This branch is not on GitHub yet.'} <Btn sm onClick={() => show({ kind: 'push' })}>Push…</Btn></Note>}
      <label className="field"><span className="cap">Title</span><input className="inp" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="field"><span className="cap">Text</span><textarea className="inp" rows={6} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What changes and why (Markdown)" /></label>
      <label className="field"><span className="cap">Into the branch</span><input className="inp" value={base} onChange={(e) => setBase(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} /></label>
      <label className="check"><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />As a draft</label>
      <div className="acts gend"><Btn kind="pri" disabled={!title.trim() || !base.trim() || !there} onClick={create}>Open the pull request</Btn>{status.data.visibility === 'public' && <span className="mu">The repository is public: everybody can read it.</span>}</div>
    </>
  );
}
