// The working tree: what is staged, changed and new, the commit, and what was put aside.
import { useMemo } from 'react';
import type { GitDiff, GitStatus, StatusFile } from '@atlas/protocol';
import { call } from '../../ui/index.tsx';
import { Btn, Empty, fmtAgo, Icon, Sec, useNow } from '../../ui/index.tsx';
import { openRun } from '../../ui/talk.ts';
import { Counts, DiffView } from '../../ui/diff.tsx';
import { agentsAt, careful, count, moreOf, Note, run, toast, Waiting } from './parts.tsx';
import { ask, back, setMessage, show, useAsked, useGitUi } from './store.ts';

const WORD: Record<string, string> = { M: 'changed', A: 'new', D: 'deleted', R: 'renamed', C: 'copied', T: 'other type', U: 'conflict', '?': 'new' };

function FileLine({ project, f, staged }: { project: string; f: StatusFile; staged: boolean }) {
  const cut = f.path.replace(/\/$/, '').lastIndexOf('/') + 1;
  return (
    <div className="gfile">
      <button type="button" className="gfn" onClick={() => show({ kind: 'file', path: f.path, staged })} title={`${f.path}\n${WORD[f.letter] ?? f.letter}`}>
        <i className={`gl l-${f.letter === '?' ? 'A' : f.letter}`} aria-label={WORD[f.letter]}>{f.letter === '?' ? 'N' : f.letter}</i>
        <span className="dv-p"><b>{f.path.slice(cut)}</b>{(cut > 0 || f.oldPath) && <small>{f.oldPath ? `was ${f.oldPath}` : f.path.slice(0, cut - 1)}</small>}</span>
        <Counts added={f.added ?? 0} deleted={f.deleted ?? 0} />
      </button>
      {f.letter !== 'U' && <button type="button" className="ib" aria-label={`${staged ? 'Unstage' : 'Stage'} ${f.path}`} title={staged ? 'Take out of the commit' : 'Put into the commit'}
        onClick={() => void run(staged ? 'git.unstage' : 'git.stage', { project, paths: [...(f.oldPath && staged ? [f.oldPath] : []), f.path] })}><Icon d={staged ? 'M6 12h12' : 'M12 6v12M6 12h12'} /></button>}
    </div>
  );
}

function List({ s, label, files, staged = false }: { s: GitStatus; label: string; files: StatusFile[]; staged?: boolean }) {
  if (!files.length) return null;
  const all = () => run(staged ? 'git.unstage' : 'git.stage', { project: s.project, paths: files.flatMap((f) => (f.oldPath && staged ? [f.oldPath, f.path] : [f.path])) });
  return (
    <>
      <Sec label={`${label} · ${files.length}`} right={s.writable && files[0].letter !== 'U' && <Btn sm kind="ghost" onClick={all}>{staged ? 'Unstage all' : 'Stage all'}</Btn>} />
      {files.map((f) => <FileLine key={f.path} project={s.project} f={f} staged={staged} />)}
    </>
  );
}

interface Committed { committed: boolean; short?: string; subject?: string; branch?: string | null; warnings?: string[] }

function Commit({ s }: { s: GitStatus }) {
  const text = useGitUi((u) => u.drafts[s.project] ?? '');
  const some = s.staged.length > 0;
  const total = s.staged.length + s.unstaged.length + s.untracked.length;
  const go = async (confirm = false): Promise<void> => {
    const r = await run<Committed>('git.commit', { project: s.project, message: text, ...(some ? {} : { all: true }), ...(confirm ? { confirm: true } : {}) });
    if (!r) return;
    if (!r.committed) return ask({ text: 'Nothing was committed yet. Look at this first:', points: r.warnings, label: 'Commit anyway', go: () => go(true) });
    setMessage(s.project, '');
    toast(`Committed ${r.short}: ${r.subject}`);
  };
  return (
    <div className="gcommit">
      <textarea className="inp" rows={2} value={text} onChange={(e) => setMessage(s.project, e.target.value)} placeholder="What does this change?" aria-label="Commit message" />
      <div className="acts">
        <Btn kind="pri" disabled={!text.trim() || !total || s.conflicts.length > 0} onClick={() => go()}>{some ? `Commit ${count(s.staged.length, 'staged file')}` : `Commit ${total === 1 ? 'the change' : `all ${total} changes`}`}</Btn>
        <span className="mu">{s.conflicts.length ? 'Solve the conflicts first.' : s.identity.state === 'missing' ? 'Git does not know your name here yet.' : s.identity.name ? `as ${s.identity.name}` : ''}{s.identity.state === 'private' && <span className="warn"> · with a private address</span>}</span>
      </div>
    </div>
  );
}

const SOLVE = 'The repository is in the middle of a merge with conflicts. Solve the conflicts so that both sides keep what they meant, check that it builds and the tests pass, and commit the merge. Say in the report how each conflict was solved. Do not push.';

export function Changes({ s }: { s: GitStatus }) {
  const now = useNow(30_000);
  const none = !s.staged.length && !s.unstaged.length && !s.untracked.length && !s.conflicts.length;
  const project = s.project;
  return (
    <>
      {s.agents.length > 0 && <Note>{s.agents.length === 1 ? 'An agent is' : `${s.agents.length} agents are`} working here now: {s.agents.map((a, i) => <span key={a.session}>{i > 0 && ', '}<button type="button" className="ilnk" onClick={() => openRun(a.session)}>{a.title}</button></span>)}. This list changes with its work.</Note>}
      {s.inProgress && (
        <Note tone="warn">
          A {s.inProgress} is not finished{s.conflicts.length ? `: ${count(s.conflicts.length, 'file')} with conflicts` : ''}.
          <span className="acts">
            {s.conflicts.length > 0 && <Btn sm onClick={async () => { const r = await call<{ session?: string }>('agent.dispatch', { project, task: SOLVE }).catch(() => undefined); if (r?.session) openRun(r.session); }}>Let an agent solve them</Btn>}
            {s.inProgress === 'merge' && <Btn sm kind="ghost" onClick={() => ask({ text: 'Abort the merge? Everything is as before it; conflicts already solved are lost.', label: 'Abort the merge', go: () => run('git.merge.abort', { project }, 'Merge aborted.') })}>Abort the merge</Btn>}
          </span>
        </Note>
      )}
      {none ? <Empty>No changes: the files are as in the last commit.</Empty> : (
        <>
          <Commit s={s} />
          <div className="acts gmore">
            <Btn sm onClick={() => show({ kind: 'all', staged: false })} disabled={!s.unstaged.length && !s.untracked.length && !s.conflicts.length}>Read all</Btn>
            {s.staged.length > 0 && <Btn sm onClick={() => show({ kind: 'all', staged: true })}>Read staged</Btn>}
            {!s.inProgress && <Btn sm kind="ghost" onClick={() => careful(agentsAt(s), { text: 'Put all changes aside?', label: 'Put aside', go: (confirm) => run('git.stash', { project, ...(confirm ? { confirm } : {}) }, 'Put aside. It is listed below.') })}>Put aside</Btn>}
          </div>
          <List s={s} label="Conflicts" files={s.conflicts} />
          <List s={s} label="Staged for the commit" files={s.staged} staged />
          <List s={s} label="Changed" files={s.unstaged} />
          <List s={s} label="New" files={s.untracked} />
          {!!s.more && <Note>{count(s.more, 'more file')} changed; {s.more === 1 ? 'it is' : 'they are'} not listed.</Note>}
        </>
      )}
      {s.stashes.length > 0 && <>
        <Sec label="Put aside" />
        {s.stashes.map((x) => (
          <div key={x.ref} className="gline">
            <div className="gt"><b>{x.subject}</b><small>{fmtAgo(x.at, now)}</small></div>
            <Btn sm kind="ghost" onClick={() => careful(agentsAt(s), { text: `Bring back "${x.subject}"?`, label: 'Bring back', go: async (confirm) => { const r = await run<{ note: string; restored: boolean }>('git.stash.pop', { project, ref: x.ref, ...(confirm ? { confirm } : {}) }); if (r) toast(r.note, r.restored ? 'ok' : 'warn'); } })}>Bring back</Btn>
          </div>
        ))}
      </>}
    </>
  );
}

interface Discarded { discarded: string[]; recycled: string[]; kept: { path: string; why: string }[] }

function discard(project: string, path: string, isNew: boolean, done: () => void) {
  ask({
    text: isNew ? `Discard ${path}? A new file goes to the recycle bin.` : `Discard all changes to ${path}, staged ones too? They cannot be brought back.`, label: 'Discard',
    go: async () => {
      const r = await run<Discarded>('git.discard', { project, paths: [path], confirm: true });
      if (!r) return;
      if (r.kept.length) return toast(`Not discarded: ${r.kept[0].why}`, 'warn');
      toast(r.recycled.length ? 'Moved to the recycle bin.' : 'Discarded.');
      done();
    },
  });
}

/** The lines of the working tree: of one file, or of everything. */
export function WorkingDiff({ s, path, staged }: { s: GitStatus; path?: string; staged: boolean }) {
  const project = s.project;
  const params = useMemo(() => ({ project, ...(path ? { path } : {}), ...(staged ? { staged: true } : {}) }), [project, path, staged]);
  const { data, error, reload } = useAsked<GitDiff>('git.diff', params);
  if (!data) return <Waiting error={error} again={reload} />;
  if (!data.files.length) return <Empty action={<Btn sm kind="ghost" onClick={back}>Back</Btn>}>{staged ? 'Nothing is staged here (any more).' : 'Nothing is changed here (any more).'}</Empty>;
  return (
    <DiffView files={data.files} left={data.more} more={moreOf({ project, ...(staged ? { staged: true } : {}) })} tools={(f) => s.writable && f.state !== 'conflict' && (
      <>
        <Btn sm kind="ghost" onClick={async () => { if (await run(staged ? 'git.unstage' : 'git.stage', { project, paths: [f.path] }) !== undefined && path) back(); }}>{staged ? 'Unstage' : 'Stage'}</Btn>
        {!staged && <Btn sm kind="ghost" onClick={() => discard(project, f.path, !!f.untracked, () => { if (path) back(); })}>Discard</Btn>}
      </>
    )} />
  );
}
