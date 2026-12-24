// Dispatch an agent: project, provider (with why one cannot start), the task, and an optional mandate
// (scope, duration, budget). Used by the project context, the Agents panel and the Files panel.
import { useEffect, useMemo, useState } from 'react';
import type { MandateGrant } from '@atlas/protocol';
import { isFree } from '@atlas/protocol';
import { act, useAtlas } from '../state.ts';
import { usePrefs } from '../prefs.ts';
import { Btn, call, cx, fmtAgo, message, sessionName } from './index.tsx';
import { FreeOfferText, useFreeOffer } from './freehand.tsx';
import { ModelField } from './models.tsx';
import { lastAsked, openRun, startingHere, useTalk } from './talk.ts';
import { AttachButton, DraftFiles, DropZone, filesReady, pasteFiles, takeFiles, useDraftFiles } from './attachments.tsx';
import { notify } from '../shell/Toasts.tsx';
import './ask.css';

interface Provider { id: string; name: string; ok: boolean; reason?: string; options?: { effort?: string[]; think?: boolean; plan?: boolean; compact?: boolean } }

let providersCache: Promise<Provider[]> | null = null;
export function useProviders() {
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

// The task is kept outside the form, per project, until the agent was started: menus, sheets and panels close easily.
const draftOf = (project?: string) => `dispatch:${project ?? ''}`;
const lead = (context: string) => `Context: \`${context}\``;
/** what the owner wrote, without a draft that only names the file the form was opened for */
const written = (draft: string) => (/^(\s*Context: `[^`]*`)*\s*$/.test(draft) ? '' : draft);
/** Whether a task for this project is written but not sent. */
export const hasTask = (project?: string) => !!written(useTalk.getState().drafts[draftOf(project)] ?? '');

export function DispatchForm({ project, compact, context, onDone }: { project?: string; compact?: boolean; context?: string; onDone?: () => void }) {
  const [open, setOpen] = useState(!compact);
  const things = useAtlas((s) => s.things);
  const sessions = useAtlas((s) => s.sessions);
  // the project last worked in comes first: by its newest run, file or commit
  const projects = useMemo(() => {
    const at = new Map<string, number>();
    for (const t of Object.values(things)) if (t.kind === 'project') at.set(t.id, Number(t.attrs.lastActivity) || 0);
    for (const s of Object.values(sessions)) if (s.project && at.has(s.project)) at.set(s.project, Math.max(at.get(s.project)!, s.updatedAt));
    return [...at.keys()].map((id) => things[id]).sort((a, b) => at.get(b.id)! - at.get(a.id)! || a.name.localeCompare(b.name));
  }, [things, sessions]);
  const [proj, setProj] = useState(project ?? '');
  const [provider, setProvider] = useState('auto');
  const draft = draftOf(project);
  const task = useTalk((s) => s.drafts[draft] ?? '');
  const setTask = (text: string) => useTalk.getState().setDraft(draft, text);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [think, setThink] = useState<boolean | null>(null);
  /** how far the agent goes on its own */
  const [how, setHow] = useState<'steps' | 'free' | 'mandate'>('free');
  const mandate = how === 'mandate';
  const [branch, setBranch] = useState('');
  const [milestone, setMilestone] = useState('');
  const [minutes, setMinutes] = useState(60);
  const [budget, setBudget] = useState<MandateGrant['budget']['kind']>('turns');
  const [amount, setAmount] = useState(40);
  const [plan, setPlan] = useState(false);
  /** limits of this run alone, as typed; empty: the settings hold. null: not shown */
  const [limits, setLimits] = useState<Record<string, string> | null>(null);
  const { list, error } = useProviders();
  const files = useDraftFiles(draft);

  const target = proj || project;
  /** agents there that have nothing to do; one of them can take the task instead of a new one */
  const idle = useMemo(() => (target ? Object.values(sessions).filter((s) => s.project === target && isFree(s)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8) : []), [sessions, target]);
  const [who, setWho] = useState('');
  const old = idle.find((s) => s.id === who);
  const { offer, error: offerError } = useFreeOffer(open && how === 'free' && target ? { project: target, provider, ...(model.trim() ? { model: model.trim() } : {}) } : null);

  useEffect(() => { if (project) setProj(project); }, [project]);
  useEffect(() => {
    const own = written(useTalk.getState().drafts[draft] ?? '');
    setTask(context && !own.includes(lead(context)) ? `${lead(context)}\n\n${own}` : own);
  }, [context, draft]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (provider === 'local') setBudget('local-only'); }, [provider]);

  if (!open) {
    return <Btn kind="pri" onClick={() => setOpen(true)}>Dispatch work</Btn>;
  }
  const ready = !!target && (!!task.trim() || files.length > 0) && filesReady(files) && (!!old || how !== 'free' || !!offer?.ok);
  const options = list?.find((p) => p.id === provider)?.options;
  /** who works out the plan: the chosen provider, or with Auto the one that can */
  const planner = old ? list?.find((p) => p.id === old.provider && p.options?.plan) : mandate ? undefined : list?.find((p) => p.ok && p.options?.plan && (provider === 'auto' || provider === p.id));
  const planning = plan && !!planner;
  const own = Object.fromEntries(Object.entries(limits ?? {}).filter(([, v]) => v.trim() !== '' && Number(v) >= 0).map(([k, v]) => [k, Number(v)]));
  const pick = (id: string) => { setProvider(id); setModel(''); setEffort(''); setThink(null); };
  const submit = async () => {
    if (!ready) return;
    if (old) {
      const files = takeFiles(draft);
      await call('agent.send', { session: old.id, text: task.trim(), ...(files.ids.length ? { attachments: files.ids } : {}), ...(planning ? { plan: true } : {}) }, `${old.title} goes on`).catch((e) => { files.keep(); throw e; });
      files.drop();
      if (useTalk.getState().drafts[draft] === task) setTask('');
      setWho('');
      setPlan(false);
      if (compact) setOpen(false);
      onDone?.();
      if (usePrefs.getState().followNewAgents) openRun(old.id);
      return;
    }
    const grant: MandateGrant | undefined = mandate
      ? { scope: { project: target, ...(branch ? { branch } : {}), ...(milestone ? { milestone } : {}) }, minutes, budget: budget === 'local-only' ? { kind: budget } : { kind: budget, amount } }
      : undefined;
    const taken = takeFiles(draft);
    const params = {
      project: target, provider: planning ? planner!.id : provider, task: task.trim(), ...(planning ? { plan: true } : {}), ...(!mandate && Object.keys(own).length ? { limits: own } : {}), ...(model.trim() ? { model: model.trim() } : {}), ...(effort ? { effort } : {}),
      ...(think !== null ? { think } : {}), ...(grant ? { mandate: grant } : {}), ...(how === 'free' ? { free: true } : {}),
      ...(taken.ids.length ? { attachments: taken.ids } : {}),
    };
    const started = call<{ session: string } | null>('agent.dispatch', params);
    startingHere(started.then((x) => x?.session ?? null, () => null));
    const r = await started.catch((e) => { taken.keep(); throw e; });
    taken.drop();
    // the form may be gone by now, or the next task begun in it
    if (useTalk.getState().drafts[draft] === task) setTask('');
    setHow('free');
    setPlan(false);
    setLimits(null);
    if (compact) setOpen(false);
    onDone?.();
    if (r?.session) {
      const s = useAtlas.getState().sessions[r.session];
      if (usePrefs.getState().followNewAgents) openRun(r.session);
      else notify({ t1: 'Agent started', t2: s ? [s.title || sessionName(s), s.task].filter(Boolean).join(': ') : undefined, tone: 'ok', ttl: 15_000, action: { label: 'Watch', run: () => openRun(r.session) } });
    }
  };

  return (
    <DropZone draft={draft} className="disp">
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
      {idle.length > 0 && (
        <label className="field">
          <span className="cap">Agent</span>
          <select className="inp" value={old ? who : ''} onChange={(e) => setWho(e.target.value)}>
            <option value="">A new one</option>
            {idle.map((s) => <option key={s.id} value={s.id}>{[s.title, fmtAgo(s.updatedAt, Date.now()), lastAsked(s)].filter(Boolean).join(' · ')}</option>)}
          </select>
          <span className="why">{old ? `${old.title} still knows its work here and goes on with the same model${old.free ? ', in its Autonomous Loop' : ''}.` : `${idle.length === 1 ? 'One agent is' : `${idle.length} agents are`} free here. For more of the same work, choose one: it knows the files already.`}</span>
        </label>
      )}
      {!old && <div className="field">
        <span className="cap">Provider</span>
        <div className="seg" role="radiogroup">
          <button type="button" className={cx(provider === 'auto' && 'on')} onClick={() => pick('auto')} title="Atlas picks by task size, limits and what is loaded">Auto</button>
          {(list ?? []).map((p) => (
            <button type="button" key={p.id} className={cx(provider === p.id && 'on')} disabled={!p.ok} onClick={() => pick(p.id)} title={p.ok ? p.name : p.reason}>{p.name}</button>
          ))}
        </div>
        {error && <span className="why bad">{error}</span>}
        {(list ?? []).filter((p) => !p.ok && p.reason).map((p) => <span key={p.id} className="why">{p.name}: {p.reason}</span>)}
      </div>}
      {!old && provider !== 'auto' && <ModelField provider={provider} value={model} onChange={setModel} />}
      {!old && !!options?.effort?.length && (
        <div className="field">
          <span className="cap">Effort</span>
          <div className="seg" role="radiogroup">
            {['', ...options.effort].map((e) => <button type="button" key={e} className={cx(effort === e && 'on')} onClick={() => setEffort(e)}>{e || 'Default'}</button>)}
          </div>
        </div>
      )}
      {!old && options?.think && (
        <div className="field">
          <span className="cap">Reasoning before each step</span>
          <div className="seg" role="radiogroup">
            {([[null, 'Default'], [true, 'On'], [false, 'Off']] as const).map(([v, name]) => <button type="button" key={name} className={cx(think === v && 'on')} onClick={() => setThink(v)}>{name}</button>)}
          </div>
        </div>
      )}
      <label className="field">
        <span className="cap">Task</span>
        <textarea className="inp" rows={3} value={task} onChange={(e) => setTask(e.target.value)} placeholder="What should the agent do? Full sentences help." onPaste={(e) => pasteFiles(draft, e)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit().catch(() => undefined); }} />
      </label>
      <DraftFiles draft={draft} />
      {!old && <div className="field">
        <span className="cap">On its own</span>
        <div className="seg" role="radiogroup" aria-label="How far the agent goes on its own">
          {([['steps', 'Ask each step'], ['free', 'Autonomous Loop'], ['mandate', 'Mandate']] as const).map(([v, name]) => (
            <button type="button" key={v} role="radio" aria-checked={how === v} className={cx(how === v && 'on')} onClick={() => setHow(v)}>{name}</button>
          ))}
        </div>
        {how === 'steps' && <span className="why">It asks before it changes files or runs commands that change something.</span>}
        {how === 'free' && (target ? <FreeOfferText offer={offer} error={offerError} /> : <span className="why">Choose a project first.</span>)}
        {how === 'mandate' && <span className="why">It works without asking in a copy on its own branch, for a limited time.</span>}
      </div>}
      {planner && (
        <label className="dcheck">
          <input type="checkbox" checked={plan} onChange={(e) => setPlan(e.target.checked)} />
          <span><b>First a plan</b><span className="why">{plan ? `${planner.name} reads and thinks, changes nothing, and shows you its plan. It starts when you approve it.` : 'It shows you what it means to do before it changes anything.'}</span></span>
        </label>
      )}
      {!old && !mandate && (limits === null
        ? <button type="button" className="lnk" onClick={() => setLimits({})}>Limits for this run…</button>
        : (
          <div className="field">
            <span className="cap">Limits for this run</span>
            <div className="row2">
              {([['steps', 'Steps'], ['minutes', 'Minutes'], ...(provider === 'codex' || provider === 'local' ? [] : [['costUsd', 'Cost in $']]), ...(provider === 'claude' ? [] : [['tokens', 'Tokens']])] as [string, string][]).map(([k, name]) => (
                <label key={k} className="field"><span className="cap">{name}</span><input className="inp" type="number" min={0} value={limits[k] ?? ''} onChange={(e) => setLimits({ ...limits, [k]: e.target.value })} placeholder="as set" /></label>
              ))}
            </div>
            <span className="why">There the run pauses and asks you whether it goes on. Empty: as under Settings → Agents & chats. 0: no limit.</span>
          </div>
        ))}
      {!old && mandate && (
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
        <Btn kind="pri" onClick={() => submit().catch(() => undefined)} disabled={!ready}>{old ? `Give it to ${old.title}` : 'Dispatch'}</Btn>
        <AttachButton draft={draft} />
      </div>
    </DropZone>
  );
}
