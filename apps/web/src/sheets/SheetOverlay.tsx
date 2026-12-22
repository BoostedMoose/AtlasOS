// The sheet viewer over the map (beside it on a desktop, full screen on a phone) and the "New sheet"
// gallery. Opens through openSheet(id) / openGallery(project) from any panel; Escape closes it.
import { useCallback, useEffect, useState } from 'react';
import type { SheetTemplate, Sheet } from '@atlas/protocol';
import { useAtlas } from '../state.ts';
import { openArtifact } from '../artifact/store.ts';
import { SheetView } from './SheetView.tsx';
import { errorText, isMissingAction, useSheetSource } from './source.ts';
import { closeSheet, openSheet, useSheetViewer } from './store.ts';
import { ago, GALLERY_ORDER, TEMPLATE_INFO, templateInfo } from './templates.ts';
import './sheets.css';

export function SheetOverlay() {
  const { id, sheet: given, gallery } = useSheetViewer();
  const source = useSheetSource();
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (sid: string) => {
    try {
      const s = await source.get(sid);
      if (useSheetViewer.getState().id === sid) { setSheet(s); setError(null); }
    } catch (e) {
      if (useSheetViewer.getState().id !== sid) return;
      setError(isMissingAction(e) ? 'Sheets cannot be loaded yet: this server has no sheet.get action.' : errorText(e));
    }
  }, [source]);

  useEffect(() => {
    setError(null);
    if (!id) { setSheet(null); return; }
    if (given && given.id === id) setSheet(given);
    else { setSheet(null); load(id); }
  }, [id, given, load]);

  useEffect(() => {
    if (!id) return;
    return source.subscribe((e) => {
      if ((e.type === 'sheet.published' || e.type === 'sheet.decided') && (e.data?.id === id || e.data?.sheet === id || e.thing === id)) load(id);
    });
  }, [id, source, load]);

  useEffect(() => {
    if (!id && !gallery) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as HTMLElement)?.closest?.('textarea,input')) closeSheet(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [id, gallery]);

  const phone = typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches;
  if (gallery) return <div className="sh-overlay" role="dialog" aria-label="New sheet"><Gallery project={gallery} /></div>;
  if (!id) return null;
  return (
    <div className="sh-overlay" role="dialog" aria-label="Sheet">
      {sheet ? (
        <SheetView
          sheet={sheet}
          onClose={closeSheet}
          onNavigate={phone ? closeSheet : undefined}
          tools={<button type="button" className="sh-btn ghost sm sh-wide-btn" onClick={() => { closeSheet(); openArtifact({ kind: 'sheet', sheet }); }}>Open large</button>}
        />
      ) : (
        <div className="sh-view">
          <header className="sh-head">
            <span className="sh-type">Sheet</span>
            <h2 className="sh-title">{error ? 'Not available' : 'Loading…'}</h2>
            <button type="button" className="sh-x" onClick={closeSheet} aria-label="Close sheet">
              <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.4" /></svg>
            </button>
          </header>
          <div className="sh-body">{error ? <div className="sh-quiet">{error}</div> : <div className="sh-loading">Loading the sheet…</div>}</div>
        </div>
      )}
    </div>
  );
}

/** One line per sheet: glyph, title, template and where it hangs, author and age. */
export function SheetRow({ sheet, active }: { sheet: Sheet; active?: boolean }) {
  const things = useAtlas((s) => s.things);
  const info = templateInfo(sheet.template);
  const pending = sheet.template === 'decision' && !sheet.decision;
  const on = things[sheet.thing]?.name ?? sheet.thing?.replace(/^[a-z]+:/, '');
  return (
    <button type="button" className={`sh-row ${active ? 'on' : ''}`} onClick={() => openSheet(sheet)}>
      <span className={`sh-glyph ${pending ? 'warn' : ''}`}>{info.glyph}</span>
      <span className="nm">{sheet.title}<small>{info.name}{on ? ` · on ${on}` : ''}{pending ? <> · <b>needs you</b></> : null}</small></span>
      <span className="e">{sheet.author ?? ''}<br />{ago(sheet.updatedAt)}</span>
    </button>
  );
}

export function TemplatePreview({ template }: { template: SheetTemplate }) {
  const art: Record<SheetTemplate, React.JSX.Element> = {
    flowchart: <><rect x="44" y="6" width="32" height="12" rx="6" /><path d="M60 18v8" /><path d="M60 26l12 8-12 8-12-8z" /><path d="M48 34H24v10M72 34h24v10" /><rect x="8" y="44" width="32" height="14" rx="3" className="hi" /><rect x="80" y="44" width="32" height="14" rx="3" /></>,
    decision: <><rect x="8" y="8" width="104" height="10" rx="2" /><rect x="8" y="24" width="32" height="34" rx="3" className="hi" /><rect x="44" y="24" width="32" height="34" rx="3" /><rect x="80" y="24" width="32" height="34" rx="3" /></>,
    block: <><rect x="6" y="10" width="28" height="16" rx="3" /><rect x="46" y="10" width="28" height="16" rx="3" className="hi" /><rect x="86" y="10" width="28" height="16" rx="3" /><rect x="46" y="40" width="28" height="16" rx="3" /><path d="M34 18h12M74 18h12M60 26v14" /></>,
    structure: <><path d="M12 8v44M12 20h10M12 36h10M12 52h10M28 28v8h8" /><rect x="24" y="16" width="40" height="8" rx="2" /><rect x="24" y="32" width="56" height="8" rx="2" className="hi" /><rect x="24" y="48" width="32" height="8" rx="2" /></>,
    chart: <><path d="M8 56H112M8 8v48" /><path d="M12 48L32 40L52 42L72 26L92 22L110 12" className="ln" /><path d="M12 52L32 50L52 46L72 44L92 38L110 36" className="ln2" /></>,
    notes: <><rect x="8" y="8" width="60" height="6" rx="2" /><rect x="8" y="20" width="100" height="4" rx="2" /><rect x="8" y="28" width="84" height="4" rx="2" /><rect x="8" y="38" width="6" height="6" rx="1" className="hi" /><rect x="18" y="39" width="60" height="4" rx="2" /><rect x="8" y="48" width="104" height="10" rx="3" /></>,
    timeline: <><path d="M10 32H110" /><circle cx="16" cy="32" r="5" className="hi" /><circle cx="44" cy="32" r="5" className="hi" /><circle cx="72" cy="32" r="6" className="ring" /><circle cx="102" cy="32" r="5" /><rect x="6" y="12" width="22" height="5" rx="2" /><rect x="60" y="12" width="24" height="5" rx="2" /><rect x="32" y="46" width="24" height="5" rx="2" /></>,
    table: <><rect x="8" y="8" width="104" height="10" rx="2" className="hi" /><path d="M8 26H112M8 38H112M8 50H112M40 8v48M84 8v48" /></>,
  };
  return <svg viewBox="0 0 120 64" className="sh-prev" aria-hidden="true">{art[template]}</svg>;
}

/** Template cards; picking one asks an agent in the project to draw that sheet. */
function Gallery({ project }: { project: string }) {
  const source = useSheetSource();
  const name = useAtlas((s) => s.things[project]?.name) ?? project.replace(/^project:/, '');
  const [pick, setPick] = useState<SheetTemplate | null>(null);
  const [what, setWhat] = useState('');
  const [busy, setBusy] = useState(false);
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => { source.list(project).then(setSheets, () => setSheets([])); }, [project, source]);

  const ask = async () => {
    if (!pick) return;
    setBusy(true);
    setNote(null);
    const t = TEMPLATE_INFO[pick].name.toLowerCase();
    try {
      await source.dispatch(project, `Publish a ${t} sheet into AtlasOS${what.trim() ? `: ${what.trim()}` : ` about ${name}`}. Write only the content as .atlas/sheets/<id>.json with template "${pick}"; the format is in harness/sheets/README.md.`);
      useAtlas.getState().toast(`Asked an agent for a ${t}`, 'ok');
      setPick(null);
      setWhat('');
    } catch (e) {
      setNote(isMissingAction(e) ? 'Agents cannot be asked from here yet. Ask Atlas, or tell an agent in a session: "publish a sheet into AtlasOS".' : errorText(e));
    } finally { setBusy(false); }
  };

  return (
    <div className="sh-gallery">
      <header className="sh-head">
        <span className="sh-type">New sheet</span>
        <h2 className="sh-title">What should an agent draw for {name}?</h2>
        <div className="sh-meta">An agent supplies the content; AtlasOS renders it from a template, so every sheet looks the same way.</div>
        <button type="button" className="sh-x" onClick={closeSheet} aria-label="Close">
          <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.4" /></svg>
        </button>
      </header>
      <div className="sh-body">
        <div className="sh-gal">
          {GALLERY_ORDER.map((t) => (
            <button key={t} type="button" className={`sh-gcard ${pick === t ? 'on' : ''}`} onClick={() => setPick(t)} aria-pressed={pick === t}>
              <TemplatePreview template={t} />
              <b><span className="sh-glyph">{TEMPLATE_INFO[t].glyph}</span>{TEMPLATE_INFO[t].name}</b>
              <small>{TEMPLATE_INFO[t].about}</small>
            </button>
          ))}
        </div>
        {pick ? (
          <form className="sh-ask" onSubmit={(e) => { e.preventDefault(); ask(); }}>
            <input value={what} onChange={(e) => setWhat(e.target.value)} placeholder={`What should the ${TEMPLATE_INFO[pick].name.toLowerCase()} show?`} aria-label="What the sheet should show" autoFocus />
            <button type="submit" className="sh-btn pri" disabled={busy}>{busy ? 'Asking…' : 'Ask an agent'}</button>
          </form>
        ) : (
          <div className="sh-quiet">Pick a template, or ask Atlas: “explain {name}’s structure as a block diagram”.</div>
        )}
        {note && <div className="sh-quiet">{note}</div>}
        {sheets && sheets.length > 0 && (
          <>
            <div className="sh-sec"><span className="sh-cap">Already on {name}</span><span className="r">{sheets.length} sheet{sheets.length === 1 ? '' : 's'}</span></div>
            {sheets.map((s) => <SheetRow key={s.id} sheet={s} />)}
          </>
        )}
      </div>
    </div>
  );
}
