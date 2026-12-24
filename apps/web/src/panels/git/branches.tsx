// Branches here and on the remotes, and the working copies in which agents with a mandate work.
import { useState } from 'react';
import type { GitBranch, GitStatus, GitWorktree, Sheet } from '@atlas/protocol';
import { Btn, cx, Empty, fmtAgo, Kind, Sec, useNow } from '../../ui/index.tsx';
import { openRun } from '../../ui/talk.ts';
import { openSheet } from '../briefing/index.tsx';
import { agentsAt, careful, count, privateName, run, toast, Waiting } from './parts.tsx';
import { ask, show, showRunChanges, useAsked } from './store.ts';

interface Merged { merged: boolean; note: string }

export function mergeInto(s: GitStatus, branch: string) {
  const why = [...agentsAt(s), ...privateName(s)];
  ask({
    text: `Merge "${branch}" into "${s.branch}"?`, points: why, label: 'Merge',
    go: async () => { const r = await run<Merged>('git.merge', { project: s.project, branch, ...(why.length ? { confirm: true } : {}) }); if (r) toast(r.merged ? `"${branch}": ${r.note}` : r.note, r.merged ? 'ok' : 'warn'); },
  });
}

function Actions({ s, b }: { s: GitStatus; b: GitBranch }) {
  const project = s.project;
  /** a branch of the remote gets one here with its name */
  const local = b.remote ? b.name.slice(b.name.indexOf('/') + 1) : b.name;
  return (
    <div className="acts gsub">
      {!b.current && !b.worktree && <Btn sm onClick={() => careful(agentsAt(s), { text: `Switch the folder to "${local}"?`, label: 'Switch', go: (confirm) => run('git.switch', { project, branch: local, ...(confirm ? { confirm } : {}) }, `Now on "${local}".`) })}>Switch to it</Btn>}
      {!b.current && !b.merged && s.branch && <Btn sm onClick={() => mergeInto(s, b.name)}>Merge into {s.branch}</Btn>}
      {!b.remote && !b.gone && <Btn sm onClick={() => show({ kind: 'push', branch: b.name })}>Push…</Btn>}
      {!b.remote && !b.current && !b.worktree && <Btn sm kind="ghost" onClick={() => ask({
        text: `Delete the branch "${b.name}" here?`, points: b.merged ? ['Everything in it is in the current branch.'] : ['It has commits that are not in the current branch. They are hard to find again afterwards.'], label: b.merged ? 'Delete' : 'Delete anyway',
        go: () => run('git.branch.delete', { project, name: b.name, ...(b.merged ? {} : { force: true }) }, `"${b.name}" deleted. It ended at ${b.short}.`),
      })}>Delete</Btn>}
      {b.worktree && <span className="mu">In use in another working copy.</span>}
    </div>
  );
}

function NewBranch({ s, done }: { s: GitStatus; done: () => void }) {
  const [name, setName] = useState('');
  const create = async () => { if (name.trim() && await run('git.branch.create', { project: s.project, name: name.trim() }, `Now on the new branch "${name.trim()}".`)) done(); };
  return (
    <form className="gnew" onSubmit={(e) => { e.preventDefault(); void create(); }}>
      <input className="inp" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name of the new branch" aria-label="Name of the new branch" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus />
      <Btn kind="pri" disabled={!name.trim()} onClick={create}>Create</Btn>
    </form>
  );
}

async function openReview(project: string, mandate: string) {
  const list = await run<Sheet[]>('sheet.list', { thing: project });
  const sheet = list?.find((x) => x.id.endsWith(`review-${mandate}`));
  if (sheet) openSheet(sheet.id); else if (list) toast('There is no review of this one (yet).', 'warn');
}

const nameOf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop();

function Copy({ s, t }: { s: GitStatus; t: GitWorktree }) {
  const m = t.mandate, active = m?.state === 'active';
  return (
    <div className="gcopy">
      <div className="gt"><b>{m?.title ?? t.branch ?? nameOf(t.path)}</b><small>{[t.branch ?? t.short, active ? 'at work' : m ? m.endReason ?? 'ended' : 'not of an agent', t.missing && 'its folder is gone', m?.parked ? count(m.parked, 'open question') : ''].filter(Boolean).join(' · ')}</small></div>
      <div className="acts">
        {m?.session && <Btn sm onClick={() => showRunChanges(m.session!)}>Changes</Btn>}
        {m && <Btn sm onClick={() => openReview(s.project, m.id)}>Review</Btn>}
        {m?.session && <Btn sm kind="ghost" onClick={() => openRun(m.session!)}>Run</Btn>}
        {t.branch && !active && s.branch && <Btn sm onClick={() => mergeInto(s, t.branch!)}>Merge into {s.branch}</Btn>}
        {m && !active && <Btn sm kind="ghost" onClick={() => ask({ text: 'Remove this working copy? Its branch and commits stay; what is not committed there is lost.', label: 'Remove', go: () => run('mandate.cleanup', { id: m.id }, 'Working copy removed.') })}>Remove</Btn>}
      </div>
    </div>
  );
}

export function Branches({ s }: { s: GitStatus }) {
  const now = useNow(30_000);
  const { data, error, reload } = useAsked<{ branches: GitBranch[] }>('git.branches', { project: s.project });
  const trees = useAsked<{ worktrees: GitWorktree[] }>('git.worktrees', { project: s.project });
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  if (!data) return <Waiting error={error} again={reload} />;
  const here = data.branches.filter((b) => !b.remote);
  // the ones that are here too say nothing new
  const there = data.branches.filter((b) => b.remote && !here.some((h) => h.upstream === b.name));
  const others = trees.data?.worktrees.filter((t) => !t.main) ?? [];
  const line = (b: GitBranch) => (
    <div key={`${b.remote ? 'r' : 'l'}${b.name}`} className={cx('gbr', open === b.name && 'open')}>
      <button type="button" className="gline" aria-expanded={open === b.name} onClick={() => setOpen(open === b.name ? null : b.name)}>
        <div className="gt">
          <b>{b.name}</b>
          <small>{b.subject} · {fmtAgo(b.at, now)}</small>
        </div>
        <span className="grefs">
          {b.current && <Kind tone="teal">current</Kind>}{!b.current && !b.remote && b.merged && <Kind>merged</Kind>}{b.gone && <Kind tone="warn">gone there</Kind>}
          {(!!b.ahead || !!b.behind) && <span className="mono">{b.ahead ? `↑${b.ahead}` : ''}{b.behind ? ` ↓${b.behind}` : ''}</span>}
        </span>
      </button>
      {open === b.name && s.writable && <Actions s={s} b={b} />}
    </div>
  );
  return (
    <>
      <Sec first label="Here" right={s.writable && <Btn sm kind="ghost" onClick={() => setAdding(!adding)}>{adding ? 'Cancel' : 'New branch'}</Btn>} />
      {adding && <NewBranch s={s} done={() => setAdding(false)} />}
      {here.length ? here.map(line) : <Empty>There is no branch yet; the first commit makes one.</Empty>}
      {others.length > 0 && <><Sec label="Working copies" />{others.map((t) => <Copy key={t.path} s={s} t={t} />)}</>}
      {there.length > 0 && <><Sec label="Only on the remote" />{there.map(line)}</>}
    </>
  );
}
