// Dispatch an agent: project, provider (with why one cannot start), the task, and an optional mandate
// (scope, duration, budget). Used by the project context, the Agents panel and the Files panel.
import { useEffect, useMemo, useState } from 'react';
import type { MandateGrant } from '@atlas/protocol';
import { act, useAtlas } from '../state.ts';
import { Btn, call, cx, go, message } from './index.tsx';

interface Provider { id: string; name: string; ok: boolean; reason?: string }

let providersCache: Promise<Provider[]> | null = null;
function useProviders() {
  const [list, setList] = useState<Provider[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let off = false;
    providersCache ??= act<Provider[]>('agent.providers');
    providersCache.then((l) => { if (!off) setList(Array.isArray(l) ? l : []); }).catch((e) => {
      providersCache = null;
      if (!off) setError(message(e));
    });
    return () => { off = true; };
  }, []);
  return { list, error };
}

export function DispatchForm({ project, compact, context, onDone }: { project?: string; compact?: boolean; context?: string; onDone?: () => void }) {
  const [open, setOpen] = useState(!compact);
  const things = useAtlas((s) => s.things);
  const projects = useMemo(() => Object.values(things).filter((t) => t.kind === 'project').sort((a, b) => a.name.localeCompare(b.name)), [things]);
  const [proj, setProj] = useState(project ?? '');
  const [provider, setProvider] = useState('auto');
  const [task, setTask] = useState(context ? `Context: \`${context}\`\n\n` : '');
  const [mandate, setMandate] = useState(false);
  const [branch, setBranch] = useState('');
  const [milestone, setMilestone] = useState('');
  const [minutes, setMinutes] = useState(60);
  const [budget, setBudget] = useState<MandateGrant['budget']['kind']>('turns');
  const [amount, setAmount] = useState(40);
  const { list, error } = useProviders();

  useEffect(() => { if (project) setProj(project); }, [project]);
  useEffect(() => { if (context) setTask((t) => (t.includes(context) ? t : `Context: \`${context}\`\n\n${t}`)); }, [context]);
  useEffect(() => { if (provider === 'local') setBudget('local-only'); }, [provider]);

  if (!open) {
    return <Btn kind="pri" onClick={() => setOpen(true)}>Dispatch work</Btn>;
  }
  const target = proj || project;
  const submit = async () => {
    if (!target || !task.trim()) return;
    const grant: MandateGrant | undefined = mandate
      ? { scope: { project: target, ...(branch ? { branch } : {}), ...(milestone ? { milestone } : {}) }, minutes, budget: budget === 'local-only' ? { kind: budget } : { kind: budget, amount } }
      : undefined;
    const r = await call<{ session: string }>('agent.dispatch', { project: target, provider, task: task.trim(), ...(grant ? { mandate: grant } : {}) }, 'Agent dispatched');
    setTask('');
    setMandate(false);
    if (compact) setOpen(false);
    onDone?.();
    if (r?.session) {
      useAtlas.getState().watch(r.session);
      if (useAtlas.getState().things[`agent:${r.session}`]) go(`agent:${r.session}`);
    }
  };

  return (
    <div className="disp">
      <div className="hd">
        <span className="cap">Dispatch an agent</span>
        {compact && <span className="r"><button className="lnk" onClick={() => setOpen(false)}>cancel</button></span>}
      </div>
      {!project && (
        <label className="field">
          <span className="cap">Project</span>
          <select className="inp" value={proj} onChange={(e) => setProj(e.target.value)}>
            <option value="">Choose a project…</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      <div className="field">
        <span className="cap">Provider</span>
        <div className="seg" role="radiogroup">
          <button type="button" className={cx(provider === 'auto' && 'on')} onClick={() => setProvider('auto')} title="Core picks by task size, limits and what is loaded">Auto</button>
          {(list ?? []).map((p) => (
            <button type="button" key={p.id} className={cx(provider === p.id && 'on')} disabled={!p.ok} onClick={() => setProvider(p.id)} title={p.ok ? p.name : p.reason}>{p.name}</button>
          ))}
        </div>
        {error && <span className="why bad">{error}</span>}
        {(list ?? []).filter((p) => !p.ok && p.reason).map((p) => <span key={p.id} className="why">{p.name}: {p.reason}</span>)}
      </div>
      <label className="field">
        <span className="cap">Task</span>
        <textarea className="inp" rows={3} value={task} onChange={(e) => setTask(e.target.value)} placeholder="What should the agent do? Full sentences help."
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit().catch(() => undefined); }} />
      </label>
      <label className="check" style={{ marginTop: 6 }}>
        <input type="checkbox" checked={mandate} onChange={(e) => setMandate(e.target.checked)} />
        Grant a mandate: work without asking inside the project
      </label>
      {mandate && (
        <>
          <div className="row2">
            <label className="field"><span className="cap">Branch</span><input className="inp" value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="own worktree" /></label>
            <label className="field"><span className="cap">Milestone</span><input className="inp" value={milestone} onChange={(e) => setMilestone(e.target.value)} placeholder="optional" /></label>
            <label className="field"><span className="cap">Minutes</span><input className="inp" type="number" min={5} max={24 * 60} value={minutes} onChange={(e) => setMinutes(Math.max(5, Number(e.target.value) || 60))} /></label>
          </div>
          <div className="field">
            <span className="cap">Budget</span>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <div className="seg">
                {(['turns', 'tokens', 'local-only'] as const).map((k) => <button type="button" key={k} className={cx(budget === k && 'on')} onClick={() => setBudget(k)}>{k}</button>)}
              </div>
              {budget !== 'local-only' && <input className="inp" style={{ width: 110 }} type="number" min={1} value={amount} onChange={(e) => setAmount(Math.max(1, Number(e.target.value) || 1))} aria-label={`Budget in ${budget}`} />}
            </div>
          </div>
          <div className="why">Never included: push, delete, work outside the project. It ends with a review sheet.</div>
        </>
      )}
      <div className="acts" style={{ marginTop: 10 }}>
        <Btn kind="pri" onClick={() => submit().catch(() => undefined)} disabled={!target || !task.trim()}>Dispatch</Btn>
      </div>
    </div>
  );
}
