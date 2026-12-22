// Context panel for a project (or an area of one): its sheets as a list that opens the viewer, and its
// briefing sections as notes with author and age, each editable in place by the owner. Live: reloads
// when briefing.updated, sheet.published or sheet.decided arrives for this project.
import { useCallback, useEffect, useRef, useState } from 'react';
import { BRIEFING_SECTIONS, type BriefingSection, type Sheet } from '@atlas/protocol';
import { useAtlas } from '../../state.ts';
import { Markdown } from '../../sheets/Others.tsx';
import { projectOf } from '../../sheets/refs.ts';
import { SheetContext } from '../../sheets/RefLink.tsx';
import { SheetRow } from '../../sheets/SheetOverlay.tsx';
import { concerns, errorText, isMissingAction, useSheetSource, type Briefing } from '../../sheets/source.ts';
import { openGallery, useSheetViewer } from '../../sheets/store.ts';
import { ago } from '../../sheets/templates.ts';
import '../../sheets/sheets.css';
import './briefing.css';

type Stratum = 'sky' | 'surface' | 'bed';
const SECTIONS: Record<BriefingSection, { title: string; stratum: Stratum; empty: string; ask: string }> = {
  ideas: { title: 'Ideas & proposals', stratum: 'sky', empty: 'No ideas written down yet. Ask an agent to put its proposals into AtlasOS.', ask: 'collect the ideas and proposals for this project' },
  state: { title: 'Current state', stratum: 'surface', empty: 'Nobody has described the state yet. Ask an agent to write the current state into AtlasOS.', ask: 'describe the current state of this project' },
  todos: { title: 'Open todos', stratum: 'surface', empty: 'No todos here yet. Ask an agent to put the open todos into AtlasOS.', ask: 'list the open todos as a task list' },
  changes: { title: 'Recent changes', stratum: 'surface', empty: 'No changes recorded. Ask an agent to summarise the recent commits into AtlasOS.', ask: 'summarise the recent changes from git' },
  requirements: { title: 'Requirements', stratum: 'bed', empty: 'No requirements yet. Ask an agent to put the requirements into AtlasOS.', ask: 'write down the requirements' },
  decisions: { title: 'Decisions', stratum: 'bed', empty: 'No decisions recorded. Choices you make on decision sheets land here; an agent can record earlier ones.', ask: 'record the decisions taken so far, each with its reason' },
};
const STRATA: { id: Stratum; label: string }[] = [
  { id: 'surface', label: 'Surface · now' }, { id: 'sky', label: 'Sky · ideas' }, { id: 'bed', label: 'Bedrock · rules' },
];

type Load<T> = { state: 'loading' } | { state: 'ok'; data: T } | { state: 'missing' } | { state: 'error'; message: string };

export function BriefingPanel({ thing }: { thing?: string }) {
  const source = useSheetSource();
  const things = useAtlas((s) => s.things);
  const t = thing ? things[thing] : undefined;
  const project = projectOf(thing, things) ?? (thing?.startsWith('project:') ? thing : undefined);
  const isArea = !!t && t.kind !== 'project' && !!project && project !== thing;
  const projectName = (project && things[project]?.name) ?? project?.replace(/^project:/, '') ?? '';
  const openId = useSheetViewer((s) => s.id);

  const [briefing, setBriefing] = useState<Load<Briefing>>({ state: 'loading' });
  const [sheets, setSheets] = useState<Load<Sheet[]>>({ state: 'loading' });
  const seen = useRef<Record<string, number>>({});
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  const loadBriefing = useCallback(async () => {
    if (!project) return;
    try {
      const data = await source.briefing(project);
      const f = new Set<string>();
      for (const [k, v] of Object.entries(data)) {
        const prev = seen.current[k];
        if (prev !== undefined && v.updatedAt && v.updatedAt > prev) f.add(k);
        seen.current[k] = v.updatedAt ?? 0;
      }
      setFresh(f);
      setBriefing({ state: 'ok', data });
    } catch (e) {
      setBriefing(isMissingAction(e) ? { state: 'missing' } : { state: 'error', message: errorText(e) });
    }
  }, [project, source]);

  const loadSheets = useCallback(async () => {
    if (!thing) return;
    try {
      const list = await source.list(isArea ? thing : project ?? thing);
      setSheets({ state: 'ok', data: [...list].sort((a, b) => pendingFirst(a, b) || b.updatedAt - a.updatedAt) });
    } catch (e) {
      setSheets(isMissingAction(e) ? { state: 'missing' } : { state: 'error', message: errorText(e) });
    }
  }, [thing, project, isArea, source]);

  useEffect(() => {
    seen.current = {};
    setBriefing({ state: 'loading' });
    setSheets({ state: 'loading' });
    loadBriefing();
    loadSheets();
  }, [loadBriefing, loadSheets]);

  useEffect(() => {
    if (!project) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ids = [project, ...(thing ? [thing] : [])];
    const off = source.subscribe((e) => {
      const ours = concerns(e, ids) || (e.thing && projectOf(e.thing, useAtlas.getState().things) === project);
      if (!ours) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (e.type === 'briefing.updated') loadBriefing();
        else loadSheets();
      }, 200);
    });
    return () => { off(); clearTimeout(timer); };
  }, [project, thing, source, loadBriefing, loadSheets]);

  if (!project) return <div className="bf-panel"><div className="sh-quiet">This thing belongs to no project, so it has no briefing.</div></div>;

  return (
    <SheetContext.Provider value={{ thing: project }}>
      <div className="bf-panel">
        <div className="sh-sec">
          <span className="sh-cap">Sheets{isArea && t ? ` on ${t.name}` : ''}</span>
          <span className="r"><button type="button" className="bf-link" onClick={() => openGallery(project)}>+ New sheet</button></span>
        </div>
        {sheets.state === 'loading' && <div className="sh-quiet">Loading sheets…</div>}
        {sheets.state === 'missing' && <div className="sh-quiet">This AtlasOS does not serve sheets yet.</div>}
        {sheets.state === 'error' && <div className="sh-quiet">Sheets could not be loaded: {sheets.message}</div>}
        {sheets.state === 'ok' && (sheets.data.length
          ? sheets.data.map((s) => <SheetRow key={s.id} sheet={s} active={openId === s.id} />)
          : <div className="sh-quiet">No sheets yet. Agents draw flowcharts, decisions and diagrams here: ask one to “show {projectName}’s structure as a block diagram”.</div>)}

        <section className="bf-sheet" aria-label="Briefing">
          <div className="bf-bh">
            <span className="sh-cap bf-teal">Briefing{isArea ? ` · ${projectName}` : ''}</span>
            <span className="r">agent-authored · {briefingAge(briefing)}</span>
          </div>
          {briefing.state === 'loading' && <div className="bf-pad sh-quiet">Loading the briefing…</div>}
          {briefing.state === 'missing' && <div className="bf-pad sh-quiet">This AtlasOS does not serve briefings yet. Agents write them to {projectName}/.atlas/briefing/.</div>}
          {briefing.state === 'error' && <div className="bf-pad sh-quiet">The briefing could not be loaded: {briefing.message}</div>}
          {briefing.state === 'ok' && (
            <>
              {Object.keys(briefing.data).length === 0 && (
                <div className="bf-pad bf-intro">
                  No briefing yet. Everything else here is detected from the folder; a briefing is what agents add on top: state, todos, ideas, requirements, decisions, changes.
                  Ask an agent to “put the requirements into AtlasOS”, or write a section yourself.
                </div>
              )}
              {STRATA.map((st) => (
                <div key={st.id} className={`bf-stratum ${st.id}`}>
                  <div className="bf-sl"><span>{st.label}</span></div>
                  {BRIEFING_SECTIONS.filter((k) => SECTIONS[k].stratum === st.id).map((k) => (
                    <Section key={k} project={project} section={k} entry={briefing.data[k]} fresh={fresh.has(k)} onSaved={loadBriefing} />
                  ))}
                </div>
              ))}
            </>
          )}
        </section>
      </div>
    </SheetContext.Provider>
  );
}

function pendingFirst(a: Sheet, b: Sheet) {
  const p = (s: Sheet) => (s.template === 'decision' && !s.decision ? 0 : 1);
  return p(a) - p(b);
}

function briefingAge(b: Load<Briefing>) {
  if (b.state !== 'ok') return '';
  const newest = Math.max(0, ...Object.values(b.data).map((e) => e.updatedAt ?? 0));
  return newest ? `updated ${ago(newest)}` : 'empty';
}

function Section({ project, section, entry, fresh, onSaved }: { project: string; section: BriefingSection; entry?: Briefing[string]; fresh: boolean; onSaved: () => void }) {
  const source = useSheetSource();
  const meta = SECTIONS[section];
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const has = !!entry?.text?.trim();

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(480, el.scrollHeight + 2)}px`;
  }, [text, editing]);

  const edit = () => { setText(entry?.text ?? ''); setEditing(true); setNote(null); };
  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      await source.setBriefing(project, section, text);
      setEditing(false);
      onSaved();
    } catch (e) {
      setNote(isMissingAction(e) ? 'Saving is not possible yet: this server has no briefing.set action.' : errorText(e));
    } finally { setBusy(false); }
  };
  const ask = async () => {
    setAsked(true);
    try {
      await source.dispatch(project, `Update the "${section}" section of the AtlasOS briefing (.atlas/briefing/${section}.md): ${meta.ask}. Keep it short; Markdown with the usual header.`);
      useAtlas.getState().toast(`Asked an agent to update ${meta.title.toLowerCase()}`, 'ok');
    } catch (e) {
      setAsked(false);
      useAtlas.getState().toast(isMissingAction(e) ? 'No agent can be asked from here yet.' : errorText(e), 'warn');
    }
  };

  return (
    <div className={`bf-sec ${fresh ? 'fresh' : ''} ${has ? '' : 'empty'}`}>
      <div className="bf-sh">
        <h3>{meta.title}</h3>
        {!editing && (
          <>
            <button type="button" className="bf-upd" onClick={ask} disabled={asked} title="Ask an agent to update this section">
              <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M10 6a4 4 0 1 1-1.2-2.8M10 1.5V4H7.5" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>
              {asked ? 'Agent asked' : 'Ask agent to update'}
            </button>
            <button type="button" className="bf-upd icon" onClick={edit} aria-label={`Edit ${meta.title}`} title="Edit">
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 10l.5-2.5L8 2l2 2-5.5 5.5zM7 3l2 2" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>
            </button>
          </>
        )}
        {has && entry && (
          <span className="by">
            <i className={`dot ${entry.author === 'owner' ? 'owner' : ''}`} />
            <b>{entry.author ?? 'unknown'}</b>{entry.updatedAt ? <> · <span title={new Date(entry.updatedAt).toLocaleString()}>{ago(entry.updatedAt)}</span></> : null}
          </span>
        )}
      </div>
      {editing ? (
        <div className="bf-edit">
          <textarea
            ref={area}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); if (e.key === 'Escape') setEditing(false); }}
            aria-label={`${meta.title}, Markdown`}
            placeholder={section === 'todos' ? '- [ ] Make the timeout configurable · `src/bus`' : 'Markdown'}
            autoFocus
          />
          <div className="row">
            <button type="button" className="sh-btn pri sm" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
            <button type="button" className="sh-btn ghost sm" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
            <span className="hint">Markdown · Ctrl+Enter saves</span>
          </div>
        </div>
      ) : has ? (
        <Markdown text={entry!.text} className="bf-body" />
      ) : (
        <div className="bf-empty">{meta.empty}</div>
      )}
      {note && <div className="sh-quiet bad">{note}</div>}
    </div>
  );
}
