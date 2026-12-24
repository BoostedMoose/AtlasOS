// Proposals: ideas for improving AtlasOS itself. Add one, let the local model suggest some, build one on a
// branch with an agent, read the review (changed files, the server's own checks, the agent's summary), then
// accept (merge) or dismiss it. Nothing goes live without the accept here.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { definePanel } from '../../panels.ts';
import { act, onEvent, useAtlas } from '../../state.ts';
import { Btn, call, Chevron, Confirm, cx, Dot, Empty, Facts, fmtAgo, fmtDate, Kind, Md, message, Sec, useNow } from '../../ui/index.tsx';
import { openRun as showRun } from '../../ui/talk.ts';
import type { Tone } from '../../ui/index.tsx';
import './proposals.css';

type Status = 'suggested' | 'building' | 'ready' | 'accepted' | 'dismissed' | 'failed';

interface Check { name: string; command: string; level: 'ok' | 'warn' | 'fail' | 'skip'; summary: string; output?: string; seconds: number }
interface Review {
  at: number; branch: string; base: string; head: string; commits: string[];
  files: { file: string; status: string; added: number; deleted: number }[];
  checks: Check[]; passed: boolean; agent: { session: string; state: string; summary: string }; sheet?: string; note?: string;
}
interface Row {
  id: string; title: string; status: Status; statusLabel: string; kind: string; size: string; source: string; updated: number;
  branch: string | null; session: string | null; sessionState: string | null; passed: boolean | null; files: number | null;
}
interface Full extends Row {
  created: number; why: string; change: string; notes: string | null; provider: string | null; mandate: string | null; worktree: string | null;
  base: string | null; attempt: number; merged: string | null; outcome: string | null; review: Review | null;
  history: { ts: number; status: Status; by: string; note?: string }[]; sessionStep: string | null;
}
interface Provider { id: string; name: string; ok: boolean; reason?: string }

const GROUPS: { label: string; statuses: Status[] }[] = [
  { label: 'Ready for review', statuses: ['ready'] },
  { label: 'Building', statuses: ['building'] },
  { label: 'Failed', statuses: ['failed'] },
  { label: 'Suggested', statuses: ['suggested'] },
];

const toneOf = (s: Status, passed?: boolean | null): Tone =>
  s === 'ready' ? (passed === false ? 'warn' : 'ok') : s === 'building' ? 'teal' : s === 'failed' ? 'bad' : 'idle';

/** refetch whenever something about proposals, agents or mandates happens */
function useRefresh(fn: () => void) {
  useEffect(() => {
    fn();
    return onEvent((e) => { if (/^(proposal\.|agent\.finished|mandate\.)/.test(e.type)) fn(); });
  }, [fn]);
}

function useList() {
  const [list, setList] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    act<Row[]>('proposal.list').then((l) => { setList(Array.isArray(l) ? l : []); setError(null); }).catch((e) => setError(message(e)));
  }, []);
  useRefresh(load);
  return { list, error, reload: load };
}

const openRun = (session: string | null | undefined) => { if (session) showRun(session); };

// ───────── list ─────────

function AddForm({ onDone }: { onDone: (id?: string) => void }) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [why, setWhy] = useState('');
  const [kind, setKind] = useState('');
  const [size, setSize] = useState('small');
  const submit = async () => {
    if (!title.trim()) return;
    const r = await call<{ id: string }>('proposal.add', { title: title.trim(), text: text.trim(), why: why.trim(), size, ...(kind ? { kind } : {}) }, 'Proposal added');
    onDone(r?.id);
  };
  return (
    <div className="box">
      <div className="hd"><span className="cap">New proposal</span><span className="r"><button className="lnk" onClick={() => onDone()}>cancel</button></span></div>
      <label className="field"><span className="cap">Title</span><input className="inp" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a panel that shows …" autoFocus /></label>
      <label className="field"><span className="cap">What it changes</span><textarea className="inp" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="What it does, which actions or views. A few sentences." /></label>
      <label className="field"><span className="cap">Why</span><input className="inp" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="optional" /></label>
      <div className="field">
        <span className="cap">Kind and size</span>
        <div className="acts">
          <div className="seg">{[['', 'guess'], ['module', 'module'], ['panel', 'panel'], ['improvement', 'improvement']].map(([v, l]) => <button key={v} type="button" className={cx(kind === v && 'on')} onClick={() => setKind(v)}>{l}</button>)}</div>
          <div className="seg">{['small', 'medium', 'large'].map((s) => <button key={s} type="button" className={cx(size === s && 'on')} onClick={() => setSize(s)}>{s}</button>)}</div>
        </div>
      </div>
      <div className="acts" style={{ marginTop: 10 }}><Btn kind="pri" disabled={!title.trim()} onClick={() => submit().catch(() => undefined)}>Add proposal</Btn></div>
    </div>
  );
}

function ProposalRow({ p, now, onOpen }: { p: Row; now: number; onOpen: () => void }) {
  const detail = p.status === 'building' ? `agent ${p.sessionState ?? 'starting'}${p.branch ? ` · ${p.branch}` : ''}`
    : p.status === 'ready' ? `${p.passed ? 'checks passed' : 'checks failed'}${p.files != null ? ` · ${p.files} file${p.files === 1 ? '' : 's'}` : ''}`
    : `${p.kind} · ${p.size === 'unknown' ? 'size not estimated' : p.size} · from ${p.source}`;
  return (
    <button className="row" onClick={onOpen}>
      <Dot tone={toneOf(p.status, p.passed)} />
      <span style={{ minWidth: 0 }}>
        <div className="n">{p.title}</div>
        <div className={cx('d', p.status === 'ready' && p.passed === false && 'warn')}>{detail}</div>
      </span>
      <span className="e">{fmtAgo(p.updated, now)}</span>
    </button>
  );
}

function List({ onOpen }: { onOpen: (id: string) => void }) {
  const { list, error, reload } = useList();
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const now = useNow(30_000);
  const finished = useMemo(() => (list ?? []).filter((p) => p.status === 'accepted' || p.status === 'dismissed'), [list]);
  const suggest = async () => {
    setNote(null);
    const r = await call<{ message: string }>('proposal.suggest');
    setNote(r?.message ?? null);
    reload();
  };
  return (
    <div className="cx">
      <div className="acts">
        <Btn kind="pri" onClick={() => setAdding(true)} disabled={adding}>New proposal</Btn>
        <Btn kind="ghost" onClick={() => suggest().catch(() => undefined)} title="The local model looks at the modules, recent failures and open todos">Suggest ideas</Btn>
      </div>
      {note && <div className="pp-note">{note}</div>}
      {adding && <AddForm onDone={(id) => { setAdding(false); reload(); if (id) onOpen(id); }} />}
      {error && <div className="pp-note bad">{error}</div>}
      {list && !list.length && !adding && (
        <div style={{ marginTop: 12 }}><Empty>No proposals yet. Write down an idea for a module or panel, or let the local model suggest a few. Nothing is built until you press Build, and nothing goes live until you accept it.</Empty></div>
      )}
      {GROUPS.map((g) => {
        const items = (list ?? []).filter((p) => g.statuses.includes(p.status));
        if (!items.length) return null;
        return (
          <div key={g.label}>
            <Sec label={g.label} right={items.length} />
            {items.map((p) => <ProposalRow key={p.id} p={p} now={now} onOpen={() => onOpen(p.id)} />)}
          </div>
        );
      })}
      {finished.length > 0 && (
        <>
          <Sec label="Accepted and dismissed" right={<button className="lnk" onClick={() => setDone(!done)}>{done ? 'hide' : `show ${finished.length}`}</button>} />
          {done && finished.map((p) => <ProposalRow key={p.id} p={p} now={now} onOpen={() => onOpen(p.id)} />)}
        </>
      )}
    </div>
  );
}

// ───────── one proposal ─────────

function useProviders() {
  const [list, setList] = useState<Provider[]>([]);
  useEffect(() => { act<Provider[]>('agent.providers').then((l) => setList(Array.isArray(l) ? l : [])).catch(() => setList([])); }, []);
  return list;
}

function BuildBox({ p, again }: { p: Full; again?: boolean }) {
  const providers = useProviders();
  const [provider, setProvider] = useState('local');
  const [minutes, setMinutes] = useState(90);
  const chosen = providers.find((x) => x.id === provider);
  return (
    <div className="box">
      <div className="hd"><span className="cap">{again ? 'Build again' : 'Build'}</span></div>
      <div className="pp-why">An agent builds this on its own branch in a separate worktree of AtlasOS, under a mandate: no push, nothing live. When it is done, AtlasOS type-checks and tests the branch and asks you to review it.</div>
      <div className="field">
        <span className="cap">Agent</span>
        <div className="seg" role="radiogroup">
          {(providers.length ? providers : [{ id: 'local', name: 'Local agent', ok: true }]).map((x) => (
            <button key={x.id} type="button" className={cx(provider === x.id && 'on')} disabled={!x.ok} title={x.ok ? x.name : x.reason} onClick={() => setProvider(x.id)}>{x.name}</button>
          ))}
        </div>
        {chosen && !chosen.ok && <span className="pp-why bad">{chosen.name}: {chosen.reason}</span>}
        {provider !== 'local' && <span className="pp-why">Claude and Codex use your subscription limit.</span>}
      </div>
      <label className="field" style={{ maxWidth: 160 }}><span className="cap">Time limit (minutes)</span><input className="inp" type="number" min={5} max={480} value={minutes} onChange={(e) => setMinutes(Math.max(5, Math.min(480, Number(e.target.value) || 90)))} /></label>
      <div className="acts" style={{ marginTop: 10 }}>
        <Btn kind="pri" disabled={!!chosen && !chosen.ok} onClick={() => call('proposal.build', { id: p.id, provider, minutes }, 'Build started').catch(() => undefined)}>{again ? 'Build again' : 'Build'}</Btn>
      </div>
    </div>
  );
}

function CheckRow({ c }: { c: Check }) {
  const [open, setOpen] = useState(c.level === 'fail');
  const tone = c.level === 'ok' ? 'ok' : c.level === 'fail' ? 'bad' : c.level === 'warn' ? 'warn' : undefined;
  return (
    <div className="pp-check">
      <Kind tone={tone}>{c.level}</Kind>
      <div style={{ minWidth: 0 }}>
        <div className="pp-cn">{c.name}<small>{c.seconds ? `${c.seconds} s` : ''}</small></div>
        <div className="pp-cs">{c.summary}</div>
        {c.output && <button className="lnk" onClick={() => setOpen(!open)}>{open ? 'hide output' : 'show output'}</button>}
        {open && c.output && <pre className="pp-out">{c.output}</pre>}
      </div>
    </div>
  );
}

function ReviewBox({ p, r }: { p: Full; r: Review }) {
  const [confirm, setConfirm] = useState<'accept' | 'dismiss' | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [restart, setRestart] = useState(false);
  /** the server refused because agents are working */
  const [refused, setRefused] = useState(false);
  const going = useAtlas((s) => s.goingDown === 'restart');
  const added = r.files.reduce((s, f) => s + f.added, 0);
  const deleted = r.files.reduce((s, f) => s + f.deleted, 0);
  const failed = r.checks.filter((c) => c.level === 'fail');
  const accept = async () => {
    const res = await call<{ message: string; restart?: boolean }>('proposal.accept', { id: p.id, force: !r.passed }, 'Merged');
    setResult(res?.message ?? null);
    if (res?.restart) setRestart(true);
    setConfirm(null);
  };
  return (
    <>
      <Sec label="Review" right={`checked ${fmtDate(r.at)}`} />
      <div className={cx('pp-verdict', r.passed ? 'ok' : 'bad')}>
        {r.passed ? 'All checks passed.' : `${failed.length} check${failed.length === 1 ? '' : 's'} failed: ${failed.map((c) => c.name).join(', ')}.`}
        {' '}{r.files.length} file{r.files.length === 1 ? '' : 's'}, +{added} −{deleted}, {r.commits.length} commit{r.commits.length === 1 ? '' : 's'} on <code>{r.branch}</code>.
      </div>
      {r.note && <div className="pp-note">{r.note}</div>}
      <div className="pp-checks">{r.checks.map((c) => <CheckRow key={c.name} c={c} />)}</div>
      <Sec label="Changed files" right={r.files.length} />
      <div className="pp-files">
        {r.files.map((f) => (
          <div key={f.file} className="pp-file">
            <span className={cx('pp-st', f.status === 'A' ? 'ok' : f.status === 'D' ? 'bad' : '')}>{f.status}</span>
            <span className="pp-fn" title={f.file}>{f.file}</span>
            <span className="pp-num"><span className="ok">+{f.added}</span> <span className="bad">−{f.deleted}</span></span>
          </div>
        ))}
      </div>
      {r.commits.length > 0 && (
        <>
          <Sec label="Commits" right={r.commits.length} />
          <div className="pp-commits">{r.commits.map((c) => <div key={c} className="mono">{c}</div>)}</div>
        </>
      )}
      <Sec label="The agent's summary" right={r.agent.state} />
      {r.agent.summary ? <Md text={r.agent.summary} className="pp-summary" /> : <Empty>The agent left no summary.</Empty>}
      <div className="acts" style={{ marginTop: 8 }}>
        {p.session && <Btn sm kind="ghost" onClick={() => openRun(p.session)}>Open the agent's run</Btn>}
        <Btn sm kind="ghost" onClick={() => call('proposal.check', { id: p.id }, 'Checks done').catch(() => undefined)}>Run the checks again</Btn>
      </div>
      {result ? (
        <>
          <div className="pp-note">{result}</div>
          {restart && (
            <div className="acts" style={{ marginTop: 8 }}>
              <Btn kind={refused ? 'danger' : 'pri'} disabled={going} onClick={() => call('server.restart', refused ? { force: true } : {}).catch(() => setRefused(true))}>
                {going ? 'Restarting…' : refused ? 'Restart anyway' : 'Restart AtlasOS now'}
              </Btn>
            </div>
          )}
        </>
      ) : (
        <div className="danger">
          <div className="acts">
            <Btn kind={r.passed ? 'pri' : 'warn'} onClick={() => setConfirm('accept')}>{r.passed ? 'Accept' : 'Accept anyway'}</Btn>
            <Btn kind="danger" onClick={() => setConfirm('dismiss')}>Dismiss</Btn>
          </div>
          {confirm === 'accept' && (
            <Confirm label={r.passed ? 'Merge' : 'Merge anyway'} onCancel={() => setConfirm(null)} onGo={() => accept().catch(() => undefined)}
              text={<>Merge <code>{r.branch}</code> into the current branch of AtlasOS? {r.files.some((f) => f.file.startsWith('apps/web/')) ? 'The web app is rebuilt right after. ' : ''}Server code goes live with a restart, which you can start from here.</>}>
              {!r.passed && <div className="pp-note bad">The checks failed ({failed.map((c) => c.name).join(', ')}). The merged code may not start or may break other parts.</div>}
            </Confirm>
          )}
          {confirm === 'dismiss' && <DismissConfirm p={p} onCancel={() => setConfirm(null)} />}
        </div>
      )}
    </>
  );
}

function DismissConfirm({ p, onCancel }: { p: Full; onCancel: () => void }) {
  const text = p.status === 'building' ? 'Stop the agent and dismiss this proposal? Its worktree is removed; commits stay on the branch.'
    : p.branch ? 'Dismiss this proposal? Its worktree is removed; a branch with commits is kept for you to delete, an empty one is deleted.'
    : 'Dismiss this proposal?';
  return <Confirm label="Dismiss" onCancel={onCancel} onGo={() => call('proposal.dismiss', { id: p.id }, 'Dismissed').then(onCancel).catch(() => undefined)} text={text} />;
}

function Detail({ id, onBack }: { id: string; onBack: () => void }) {
  const [p, setP] = useState<Full | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dismiss, setDismiss] = useState(false);
  const load = useCallback(() => {
    act<Full>('proposal.get', { id }).then((x) => { setP(x); setError(null); }).catch((e) => setError(message(e)));
  }, [id]);
  useRefresh(load);
  const session = useAtlas((s) => (p?.session ? s.sessions[p.session] : undefined));
  const back = <div style={{ padding: '8px 16px 0' }}><Btn sm kind="ghost" onClick={onBack}><Chevron dir="left" />All proposals</Btn></div>;
  if (error) return <div>{back}<div className="cx"><Empty>{error}</Empty></div></div>;
  if (!p) return <div>{back}</div>;
  return (
    <div>
      {back}
      <div className="cx">
        <div className="ttl">{p.title}</div>
        <div className="sub">{p.statusLabel} · {p.kind} · {p.size === 'unknown' ? 'size not estimated' : p.size} · from {p.source} · {fmtDate(p.created)}</div>
        <Facts rows={[
          ['Branch', p.branch ? <code>{p.branch}</code> : ''],
          ['Agent', p.provider ? `${p.provider}${p.attempt > 1 ? ` · attempt ${p.attempt}` : ''}` : ''],
          ['Merged as', p.merged ? p.merged.slice(0, 10) : ''],
        ]} />
        <Sec label="Why" />
        {p.why ? <Md text={p.why} /> : <div className="mu">Not given.</div>}
        <Sec label="What it changes" />
        {p.change ? <Md text={p.change} /> : <div className="mu">Not given.</div>}
        {p.notes && <Md text={p.notes} />}

        {p.outcome && p.status !== 'ready' && <div className={cx('pp-note', p.status === 'failed' && 'bad')}>{p.outcome}</div>}

        {p.status === 'suggested' && <BuildBox p={p} />}
        {p.status === 'building' && (
          <div className="box">
            <div className="hd"><Dot tone="teal" /><span className="cap">Building</span><span className="r mono">{p.branch}</span></div>
            <div className="pp-why">
              {session ? `The agent is ${session.state}${session.step ? `: ${session.step}` : ''}.` : 'The agent is starting.'} When it finishes, AtlasOS checks the branch and shows the review here.
            </div>
            <div className="acts" style={{ marginTop: 8 }}>
              {p.session && <Btn sm kind="ghost" onClick={() => openRun(p.session)}>Open the agent's run</Btn>}
              <Btn sm kind="danger" onClick={() => setDismiss(true)}>Stop and dismiss</Btn>
            </div>
            {dismiss && <DismissConfirm p={p} onCancel={() => setDismiss(false)} />}
          </div>
        )}
        {p.status === 'ready' && p.review && <ReviewBox p={p} r={p.review} />}
        {p.status === 'failed' && (
          <>
            {p.review?.agent.summary && <><Sec label="The agent's summary" right={p.review.agent.state} /><Md text={p.review.agent.summary} className="pp-summary" /></>}
            {p.session && <div className="acts" style={{ marginTop: 8 }}><Btn sm kind="ghost" onClick={() => openRun(p.session)}>Open the agent's run</Btn></div>}
            <BuildBox p={p} again />
          </>
        )}
        {(p.status === 'suggested' || p.status === 'failed') && (
          <div className="danger">
            <div className="acts"><Btn kind="danger" sm onClick={() => setDismiss(true)}>Dismiss</Btn></div>
            {dismiss && <DismissConfirm p={p} onCancel={() => setDismiss(false)} />}
          </div>
        )}

        <Sec label="History" />
        <div className="pp-hist">
          {p.history.map((h, i) => <div key={i}><span className="mono mu">{fmtDate(h.ts)}</span> {h.status} <span className="mu">({h.by})</span>{h.note ? ` · ${h.note}` : ''}</div>)}
        </div>
      </div>
    </div>
  );
}

function Proposals() {
  const [open, setOpen] = useState<string | null>(null);
  return <div className="pp">{open ? <Detail id={open} onBack={() => setOpen(null)} /> : <List onOpen={setOpen} />}</div>;
}

export default definePanel({
  id: 'proposals',
  title: 'Proposals',
  slot: 'dock',
  order: 70,
  icon: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.8 10.6c.7.6 1.3 1.4 1.3 2.4h5c0-1 .6-1.8 1.3-2.4A6 6 0 0 0 12 3z',
  badge: () => useAtlas.getState().attention.filter((a) => a.kind === 'proposal' && !a.data?.batch).length,
  component: Proposals,
});
