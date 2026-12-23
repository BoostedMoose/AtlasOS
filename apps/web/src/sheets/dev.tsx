// Development page for sheets and the briefing panel, with canned data and no server:
// http://localhost:<ATLAS_WEB_PORT>/src/sheets/dev.html
//   ?only=<sheet id>      one sheet
//   ?open=<sheet id>      the viewer over a stand-in map
//   ?gallery              the "New sheet" gallery
//   ?panel                only the briefing panel (phone screenshots)
//   ?missing              the server has none of the actions yet
//   ?phone=<query>&h=844  the page with <query> in a 390 px wide frame (headless browsers clamp small windows)
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../tokens.css';
import { useAtlas } from '../state.ts';
import { BriefingPanel } from '../panels/briefing/BriefingPanel.tsx';
import { cannedSource, devSheets, devThings } from './dev-data.ts';
import { SheetOverlay } from './SheetOverlay.tsx';
import { SheetView } from './SheetView.tsx';
import { setSheetSource } from './source.ts';
import { openGallery, openSheet, useSheetViewer } from './store.ts';

const q = new URLSearchParams(location.search);
const source = cannedSource({ missing: q.has('missing') });
setSheetSource(source);
useAtlas.setState({ connection: 'online', things: Object.fromEntries(devThings.map((t) => [t.id, t])) });

function Dev() {
  const selected = useAtlas((s) => s.selected);
  const toasts = useAtlas((s) => s.toasts);
  const hover = useSheetViewer((s) => s.hover);
  const [thing, setThing] = useState('project:robot-arm');

  useEffect(() => {
    if (q.get('open')) openSheet(q.get('open')!);
    if (q.has('gallery')) openGallery('project:robot-arm');
  }, []);

  const publish = () => {
    const i = source.sheets.findIndex((x) => x.id === 'road-to-04');
    const s = source.sheets[i];
    const c = JSON.parse(JSON.stringify(s.content)) as { milestones: { status?: string }[] };
    c.milestones[2].status = 'done';
    c.milestones[3].status = 'now';
    source.sheets[i] = { ...s, updatedAt: Date.now(), content: c };
    source.emit({ type: 'sheet.published', thing: s.thing, data: { id: s.id } });
  };
  const agentEdit = () => source.setBriefing('project:robot-arm', 'todos', '- [x] Make the acknowledge timeout configurable (default 1000 ms) · `src/bus` · arm-motion\n- [ ] 0x27 seed/key with AES-CMAC, lockout after 3 failures · `src/lock` · lock-tests\n- [ ] Wear levelling for the position ring buffer · `src/store`');

  if (q.has('phone')) {
    const h = Number(q.get('h') ?? 844);
    return <iframe title="phone" src={`dev.html?${q.get('phone')}`} style={{ width: 390, height: h, border: 0, display: 'block' }} />;
  }
  if (q.has('panel')) {
    return (
      <div className="dev-phone">
        <BriefingPanel thing={thing} />
        <SheetOverlay />
      </div>
    );
  }
  const only = q.get('only');
  const list = only ? devSheets.filter((s) => s.id === only) : devSheets;
  return (
    <div className="dev">
      <header className="dev-bar">
        <span className="label">Sheets · development page</span>
        <span className="dev-mu">map selection: <b>{selected ?? 'none'}</b>{hover ? <> · pointing at <b>{hover.ref}</b></> : null}</span>
        <span className="dev-acts">
          <select value={thing} onChange={(e) => setThing(e.target.value)} aria-label="Context thing">
            {devThings.filter((t) => t.kind === 'project' || t.kind === 'area').map((t) => <option key={t.id} value={t.id}>{t.id}</option>)}
          </select>
          <button type="button" onClick={publish}>Agent publishes a sheet</button>
          <button type="button" onClick={agentEdit}>Agent edits todos</button>
        </span>
      </header>
      <main className="dev-main">
        <section className="dev-sheets">
          {list.map((s) => <div key={s.id} className="dev-card"><SheetView sheet={s} /></div>)}
        </section>
        {!only && (
          <aside className="dev-side">
            <div className="label" style={{ marginBottom: 8 }}>Context panel · {thing}</div>
            <BriefingPanel thing={thing} />
          </aside>
        )}
      </main>
      {q.get('open') && <div className="dev-map" aria-hidden="true" />}
      <SheetOverlay />
      <div className="dev-toasts">{toasts.map((t) => <div key={t.id} className={`dev-toast ${t.level}`}>{t.text}</div>)}</div>
    </div>
  );
}

const css = `
.dev { min-height: 100%; }
.dev-bar { position: sticky; top: 0; z-index: 5; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 10px 16px; border-bottom: 1px solid var(--color-line); background: var(--color-glass); backdrop-filter: blur(12px); }
.dev-mu { font: 11px var(--font-mono); color: var(--color-muted); }
.dev-mu b { color: var(--color-teal); font-weight: 600; }
.dev-acts { margin-left: auto; display: flex; gap: 6px; flex-wrap: wrap; }
.dev-acts button, .dev-acts select { min-height: 30px; padding: 0 10px; border: 1px solid var(--color-line-2); border-radius: 8px; background: var(--color-card-2); color: var(--color-text-2); font-size: 12px; }
.dev-main { display: flex; gap: 20px; padding: 16px; align-items: flex-start; }
.dev-sheets { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 16px; max-width: 760px; }
.dev-card { border: 1px solid var(--color-line-2); border-radius: 14px; background: rgba(19,19,22,.95); overflow: hidden; }
.dev-side { width: 400px; flex: none; position: sticky; top: 64px; max-height: calc(100vh - 80px); overflow-y: auto; padding: 12px 14px; border: 1px solid var(--color-line); border-radius: 14px; background: var(--color-card); }
.dev-phone { padding: 12px; }
.dev-map { position: fixed; inset: 0; background: radial-gradient(circle at 70% 55%, rgba(16,148,130,.18), transparent 40%), repeating-linear-gradient(90deg, rgba(255,255,255,.025) 0 1px, transparent 1px 48px), repeating-linear-gradient(0deg, rgba(255,255,255,.025) 0 1px, transparent 1px 48px), var(--color-ground); z-index: 30; }
.dev-toasts { position: fixed; right: 16px; bottom: 16px; z-index: 60; display: flex; flex-direction: column; gap: 6px; }
.dev-toast { padding: 8px 12px; border-radius: 10px; border: 1px solid var(--color-line-2); background: var(--color-glass); font-size: 12.5px; }
.dev-toast.warn { border-color: var(--color-warn); }
@media (max-width: 900px) { .dev-main { flex-direction: column; padding: 10px; } .dev-side { width: auto; position: static; max-height: none; align-self: stretch; } .dev-sheets { max-width: none; align-self: stretch; } }
`;
const style = document.createElement('style');
style.textContent = css;
document.head.appendChild(style);

createRoot(document.getElementById('root')!).render(<StrictMode><Dev /></StrictMode>);
