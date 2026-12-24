// Git and GitHub for the phone: what changed, the commit, branches, push and pull requests, and what a run changed.
import { useEffect, useMemo, useRef } from 'react';
import type { GitStatus } from '@atlas/protocol';
import { definePanel } from '../../panels.ts';
import { useAtlas } from '../../state.ts';
import { attr, Btn, Chevron, cx, Empty, Icon, useKind } from '../../ui/index.tsx';
import { onLeaveTranscript } from '../../ui/talk.ts';
import { Branches } from './branches.tsx';
import { Changes, WorkingDiff } from './changes.tsx';
import { GithubTab, NewPull, PullView } from './github.tsx';
import { CommitView, History } from './history.tsx';
import { agentsAt, careful, count, privateName, run, toast, Waiting } from './parts.tsx';
import { PushView } from './push.tsx';
import { RunChangesView } from './runview.tsx';
import { ask, back, choose, show, toTab, useAsked, useGitUi } from './store.ts';
import type { Tab, View } from './store.ts';
import './git.css';

const TABS: [Tab, string][] = [['changes', 'Changes'], ['history', 'History'], ['branches', 'Branches'], ['github', 'GitHub']];
const TITLE: Record<View['kind'], string> = { run: 'Changes of a run', file: 'Changes', all: 'Changes', commit: 'Commit', push: 'What goes out', pull: 'Pull request', 'new-pull': 'Pull request' };

function pull(s: GitStatus) {
  const go = async (merge: boolean, confirm: boolean) => {
    const r = await run<{ merged: boolean; upToDate?: boolean; note: string }>('git.pull', { project: s.project, ...(merge ? { ffOnly: false } : {}), ...(confirm ? { confirm: true } : {}) });
    if (r) toast(r.merged && !r.upToDate ? 'Pulled.' : r.note, r.merged ? 'ok' : 'warn');
  };
  // both sides have something new: only a merge brings them together
  if (s.ahead && s.behind) return ask({ text: `Pull and merge? Here ${s.ahead === 1 ? 'is' : 'are'} ${count(s.ahead, 'new commit')}, on the remote ${s.behind}.`, points: [...agentsAt(s), ...privateName(s)], label: 'Pull and merge', go: () => go(true, agentsAt(s).length + privateName(s).length > 0) });
  return careful(agentsAt(s), { text: 'Pull now?', label: 'Pull', go: (confirm) => go(false, confirm) });
}

/** The branch, how far it is from the remote, and the three ways to change that. */
function Sync({ s, busy, reload }: { s: GitStatus; busy: boolean; reload: () => unknown }) {
  const remote = s.remotes.length > 0;
  return (
    <div className="gsync">
      <button type="button" className="gbranch" onClick={() => toTab('branches')} title={s.upstream ? `follows ${s.upstream}` : undefined}>
        <Icon size={14} d="M6 4v12M6 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM18 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM18 8c0 5-8 3-12 8" /><b>{s.branch ?? 'no branch'}</b>
        <span className="mono">{s.ahead > 0 && `↑${s.ahead}`}{s.behind > 0 && ` ↓${s.behind}`}</span>
      </button>
      {remote && s.writable && <>
        <Btn sm kind="ghost" onClick={() => run('git.fetch', { project: s.project }, 'Fetched.')}>Fetch</Btn>
        {s.upstream && !s.upstreamGone && <Btn sm kind={s.behind ? 'plain' : 'ghost'} onClick={() => pull(s)}>Pull</Btn>}
        {s.branch && s.head && <Btn sm kind={s.ahead || !s.upstream ? 'pri' : 'ghost'} onClick={() => show({ kind: 'push' })}>Push</Btn>}
      </>}
      <button type="button" className={cx('ib', busy && 'busy')} onClick={() => void reload()} aria-label="Look again" title="Look again"><Icon size={14} d="M20 11a8 8 0 1 0-2 6M20 5v6h-6" /></button>
    </div>
  );
}

function Page({ s, view, tab }: { s: GitStatus; view?: View; tab: Tab }) {
  switch (view?.kind) {
    case 'file': return <WorkingDiff s={s} path={view.path} staged={view.staged} />;
    case 'all': return <WorkingDiff s={s} staged={view.staged} />;
    case 'commit': return <CommitView project={s.project} commit={view.commit} />;
    case 'push': return <PushView s={s} branch={view.branch} />;
    case 'pull': return <PullView s={s} number={view.number} />;
    case 'new-pull': return <NewPull s={s} />;
  }
  if (tab === 'history') return <History s={s} />;
  if (tab === 'branches') return <Branches s={s} />;
  if (tab === 'github') return <GithubTab s={s} />;
  return <Changes s={s} />;
}

function Asking() {
  const q = useGitUi((u) => u.asking);
  if (!q) return null;
  return (
    <div className="gask" role="alertdialog" aria-label={q.text}>
      <div>{q.text}</div>
      {!!q.points?.length && <ul>{q.points.map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="acts"><Btn kind="ghost" onClick={() => ask(null)}>Cancel</Btn><Btn kind="warn" onClick={async () => { await q.go(); if (useGitUi.getState().asking === q) ask(null); }}>{q.label}</Btn></div>
    </div>
  );
}

function Git({ thing }: { thing?: string }) {
  const { project, tab, views } = useGitUi();
  const known = useKind('project');
  const projects = useMemo(() => known.filter((p) => attr(p, 'path') && attr<boolean>(p, 'git') !== false), [known]);
  const picked = useAtlas((s) => (thing && s.things[thing]?.kind === 'project' ? thing : undefined));
  // what is selected on the map when the panel opens, else the last one, else where something happened last
  useEffect(() => { if (picked && !useGitUi.getState().views.length) choose(picked); }, [picked]);
  useEffect(() => {
    if (project || picked || !projects.length) return;
    choose([...projects].sort((a, b) => Number(attr(b, 'lastActivity') ?? 0) - Number(attr(a, 'lastActivity') ?? 0))[0].id);
  }, [project, picked, projects]);
  const { data: s, error, busy, reload } = useAsked<GitStatus>('git.status', project ? { project } : null);
  const view = views[views.length - 1];
  // the phone's back gesture leads out of a view before it closes the panel
  useEffect(() => (view ? onLeaveTranscript(back) : undefined), [view]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollTo(0, 0); }, [view, tab, project]);
  if (!projects.length && !project) return <div className="pb"><Empty>None of the projects AtlasOS knows is a git repository.</Empty></div>;
  const name = known.find((p) => p.id === project)?.name;
  return (
    <div className="git">
      {view ? (
        <div className="ghead"><button type="button" className="gback" onClick={back}><Chevron dir="left" />Back</button><b>{TITLE[view.kind]}</b><span className="mu">{name}</span></div>
      ) : (
        <>
          <div className="ghead">
            <select className="inp" value={project ?? ''} onChange={(e) => choose(e.target.value)} aria-label="Project">
              {project && !projects.some((p) => p.id === project) && <option value={project}>{name ?? project}</option>}
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          {s && <Sync s={s} busy={busy} reload={reload} />}
          <div className="gtabs" role="tablist" aria-label="Git">
            {TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={cx(tab === id && 'on')} onClick={() => toTab(id)}>{label}</button>)}
          </div>
        </>
      )}
      <div className="gpage scroll" ref={box}>
        {view?.kind === 'run' ? <RunChangesView key={view.session} session={view.session} /> : s ? <Page key={`${s.project}${view ? JSON.stringify(view) : tab}`} s={s} view={view} tab={tab} /> : <Waiting error={error} again={reload} />}
      </div>
      <Asking />
    </div>
  );
}

export default definePanel({ id: 'git', title: 'Git', slot: 'dock', order: 34, wide: true, icon: 'M6 4v12M6 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM18 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM18 8c0 5-8 3-12 8', component: Git });
