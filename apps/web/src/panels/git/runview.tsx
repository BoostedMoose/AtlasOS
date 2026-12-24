// What one run changed: its commits, its open files, what cannot be told apart, and taking it back.
import type { GitDiff, RunChanges, RunFile, RunReverted } from '@atlas/protocol';
import { useAtlas } from '../../state.ts';
import { Btn, Empty, Sec, sessionName, useNow } from '../../ui/index.tsx';
import { openRun } from '../../ui/talk.ts';
import { Counts, DiffView } from '../../ui/diff.tsx';
import { count, Note, run, toast, Waiting } from './parts.tsx';
import { CommitLine } from './history.tsx';
import { ask, useAsked } from './store.ts';

export function RunChangesView({ session }: { session: string }) {
  const s = useAtlas((st) => st.sessions[session]);
  const now = useNow(30_000);
  const { data: c, error, reload } = useAsked<RunChanges>('git.run.changes', { session });
  const doubt = (f: RunFile) => f.doubt && <div className="dv-m warn">{f.doubt}</div>;
  const more = (part: 'committed' | 'uncommitted') => async (path: string) => (await run<Record<typeof part, GitDiff>>('git.run.changes', { session, path }))?.[part].files.find((f) => f.path === path);
  const revert = () => c && ask({
    text: 'Take back what this run changed?', label: 'Revert this run',
    points: [
      ...(c.revert.commits ? [`${count(c.commits.length, 'commit')} undone by new commits: ${c.commits.slice(0, 6).map((x) => `"${x.subject}"`).join(', ')}${c.commits.length > 6 ? ' …' : ''}`] : []),
      ...(c.revert.files.length ? [`Changes discarded in ${c.revert.files.slice(0, 8).join(', ')}${c.revert.files.length > 8 ? ` and ${c.revert.files.length - 8} more` : ''}. These cannot be brought back; new files go to the recycle bin.`] : []),
      ...(c.revert.why ? [c.revert.why] : []),
    ],
    go: async () => {
      const r = await run<RunReverted>('git.run.revert', { session, commits: c.revert.commits, files: c.revert.files.length > 0, confirm: true });
      if (!r) return;
      const done = [r.reverted.length && count(r.reverted.length, 'commit'), r.discarded.length && count(r.discarded.length, 'file')].filter(Boolean).join(' and ');
      toast([done ? `Taken back: ${done}.` : 'Nothing was taken back.', r.problem, r.kept.length ? `Left as ${r.kept.length === 1 ? 'it is' : 'they are'}: ${r.kept.map((k) => `${k.path} (${k.why})`).join(', ')}` : ''].filter(Boolean).join(' '), r.problem || r.kept.length || !done ? 'warn' : 'ok');
      void reload();
    },
  });
  if (!c) return <Waiting error={error} again={reload} />;
  const nothing = !c.commits.length && !c.committed.files.length && !c.uncommitted.files.length;
  const can = c.revert.commits || c.revert.files.length > 0;
  const added = c.committed.added + c.uncommitted.added, deleted = c.committed.deleted + c.uncommitted.deleted;
  return (
    <>
      <div className="ttl gttl">{s ? s.task ?? sessionName(s) : 'Run'}</div>
      <div className="sub">
        {c.place === 'folder' ? `In the project's folder${c.branch ? `, on "${c.branch}"` : ''}` : c.place === 'worktree' ? `In a working copy of its own, on "${c.branch}"` : `On the branch "${c.branch}"`}
        {c.base && <> · since <span className="mono">{c.base.short}</span></>} <Counts added={added} deleted={deleted} />
      </div>
      <div className="acts gmore">
        <Btn sm kind="ghost" onClick={() => openRun(session)}>To the run</Btn>
        {can && <Btn sm kind="danger" onClick={revert}>Revert this run</Btn>}
      </div>
      {c.notes.map((n) => <Note key={n}>{n}</Note>)}
      {!can && !nothing && c.revert.why && <Note>{c.revert.why}</Note>}
      {nothing && <Empty>This run changed nothing that is still there.</Empty>}
      {c.uncommitted.files.length > 0 && <><Sec label="Not committed" /><DiffView files={c.uncommitted.files} more={more('uncommitted')} note={doubt} /></>}
      {c.commits.length > 0 && <><Sec label={count(c.commits.length, 'commit')} />{c.commits.map((x) => <CommitLine key={x.hash} c={x} now={now} />)}</>}
      {c.committed.files.length > 0 && <><Sec label="In these commits together" /><DiffView files={c.committed.files} more={more('committed')} note={doubt} /></>}
      {(c.others.commits.length > 0 || c.others.files.length > 0) && (
        <>
          <Sec label="Also changed since, not surely by this run" />
          {c.others.commits.map((x) => <CommitLine key={x.hash} c={x} now={now} />)}
          {c.others.files.map((f) => <div key={f} className="gpath"><span>{f}</span></div>)}
        </>
      )}
    </>
  );
}
