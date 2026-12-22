// One sheet: header (template, title, author, age, where it is attached), the template's renderer,
// and the raw content on request. Content that does not fit its template shows a readable error and
// the raw content; a renderer that throws is caught the same way. Never blank, never a crash.
import { Component, useMemo, useState, type ReactNode } from 'react';
import type { Sheet } from '@atlas/protocol';
import { useAtlas } from '../state.ts';
import { ChartSheet } from './Chart.tsx';
import { Decision } from './Decision.tsx';
import { BlockDiagram, Flowchart } from './Diagrams.tsx';
import { normalise, templateOf } from './normalise.ts';
import { Notes, Structure, Table, Timeline } from './Others.tsx';
import { projectOf } from './refs.ts';
import { RefChip, SheetContext, type SheetCtx } from './RefLink.tsx';
import { errorText, isMissingAction, useSheetSource } from './source.ts';
import { ago, templateInfo } from './templates.ts';
import type { ContentByTemplate } from './types.ts';
import './sheets.css';

export interface SheetViewProps {
  sheet: Sheet;
  onClose?: () => void;
  /** called after a ref was followed to the map */
  onNavigate?: () => void;
  /** extra buttons in the header (the viewer's "wide" toggle) */
  tools?: ReactNode;
}

export function SheetView({ sheet, onClose, onNavigate, tools }: SheetViewProps) {
  const [showRaw, setShowRaw] = useState(false);
  const template = templateOf(sheet.template);
  const result = useMemo(() => (template ? normalise(template, sheet.content) : null), [template, sheet.content]);
  const info = templateInfo(template ?? String(sheet.template));
  const pending = template === 'decision' && !sheet.decision && result?.ok;
  const ctx: SheetCtx = useMemo(() => ({ thing: sheet.thing, onNavigate }), [sheet.thing, onNavigate]);
  const warnings = result?.warnings ?? [];
  const error = !template
    ? `AtlasOS has no template called "${String(sheet.template)}". Templates: notes, table, timeline, flowchart, block, structure, chart, decision.`
    : result && !result.ok ? result.error : null;

  return (
    <SheetContext.Provider value={ctx}>
      <article className="sh-view" aria-label={sheet.title}>
        <header className="sh-head">
          <span className={`sh-type ${pending ? 'warn' : ''}`}><span className="sh-glyph">{info.glyph}</span>{info.name}{pending ? ' · needs you' : ''}</span>
          <h2 className="sh-title">{sheet.title || 'Untitled sheet'}</h2>
          <div className="sh-meta">
            {sheet.author && <b>{sheet.author}</b>}
            {sheet.author && <span>·</span>}
            <span title={sheet.updatedAt ? new Date(sheet.updatedAt).toLocaleString() : undefined}>{ago(sheet.updatedAt) || 'no date'}</span>
            {sheet.thing && <><span>· on</span><RefChip refId={sheet.thing} /></>}
          </div>
          <div className="sh-acts">
            <AskUpdate sheet={sheet} />
            <button type="button" className="sh-btn ghost sm" onClick={() => setShowRaw((v) => !v)} aria-pressed={showRaw}>{showRaw ? 'Hide' : 'View'} content</button>
            {tools}
          </div>
          {onClose && (
            <button type="button" className="sh-x" onClick={onClose} aria-label="Close sheet">
              <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.4" /></svg>
            </button>
          )}
        </header>
        <div className="sh-body">
          {error
            ? <SheetError message={error} sheet={sheet} />
            : result?.ok && template && (
              <Guard sheet={sheet}>
                <Body template={template} value={result.value} sheet={sheet} />
              </Guard>
            )}
          {showRaw && (
            <div className="sh-raw">
              {warnings.length > 0 && <div className="sh-quiet">AtlasOS adjusted {warnings.length === 1 ? 'one thing' : `${warnings.length} things`} to draw this: {warnings.join('; ')}.</div>}
              <pre>{rawText(sheet)}</pre>
            </div>
          )}
          <div className="sh-foot">Rendered by AtlasOS from template <span className="mono">{template ?? String(sheet.template)}</span>{sheet.author ? `; ${sheet.author} supplied only the content.` : '.'}</div>
        </div>
      </article>
    </SheetContext.Provider>
  );
}

function Body({ template, value, sheet }: { template: keyof ContentByTemplate; value: unknown; sheet: Sheet }) {
  switch (template) {
    case 'notes': return <Notes c={value as ContentByTemplate['notes']} />;
    case 'table': return <Table c={value as ContentByTemplate['table']} />;
    case 'timeline': return <Timeline c={value as ContentByTemplate['timeline']} />;
    case 'flowchart': return <Flowchart c={value as ContentByTemplate['flowchart']} />;
    case 'block': return <BlockDiagram c={value as ContentByTemplate['block']} />;
    case 'structure': return <Structure c={value as ContentByTemplate['structure']} />;
    case 'chart': return <ChartSheet c={value as ContentByTemplate['chart']} />;
    case 'decision': return <Decision c={value as ContentByTemplate['decision']} sheet={sheet} />;
  }
}

function rawText(sheet: Sheet) {
  const { template, title, thing, author, content } = sheet;
  try { return JSON.stringify({ template, title, thing, author, content }, null, 2); } catch { return String(content); }
}

export function SheetError({ message, sheet }: { message: string; sheet: Sheet }) {
  return (
    <div className="sh-error" role="alert">
      <b>This sheet could not be drawn.</b>
      <p>{message}</p>
      <p className="mu">The agent that wrote it can fix it: the format is in harness/sheets/README.md. What it wrote:</p>
      <pre>{rawText(sheet)}</pre>
    </div>
  );
}

class Guard extends Component<{ sheet: Sheet; children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: unknown) { return { error: errorText(e) }; }
  componentDidUpdate(prev: { sheet: Sheet }) {
    if (prev.sheet !== this.props.sheet && this.state.error) this.setState({ error: null });
  }
  render() {
    if (this.state.error) return <SheetError message={`Drawing it failed: ${this.state.error}`} sheet={this.props.sheet} />;
    return this.props.children;
  }
}

/** Ask an agent in the sheet's project to bring the sheet up to date. */
function AskUpdate({ sheet }: { sheet: Sheet }) {
  const source = useSheetSource();
  const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle');
  const project = projectOf(sheet.thing, useAtlas.getState().things) ?? (sheet.thing?.startsWith('project:') ? sheet.thing : undefined);
  if (!project) return null;
  const ask = async () => {
    setState('busy');
    try {
      await source.dispatch(project, `Update the AtlasOS sheet "${sheet.title}" (.atlas/sheets/${sheet.id}.json, template ${sheet.template}) so it matches the project as it is now. Keep its id and template; change only the content. Format: harness/sheets/README.md.`);
      setState('sent');
      useAtlas.getState().toast(`Asked an agent to update “${sheet.title}”`, 'ok');
    } catch (e) {
      setState('idle');
      useAtlas.getState().toast(isMissingAction(e) ? 'No agent can be asked from here yet.' : errorText(e), 'warn');
    }
  };
  return (
    <button type="button" className="sh-btn sm" disabled={state !== 'idle'} onClick={ask}>
      {state === 'busy' ? 'Asking…' : state === 'sent' ? 'Agent asked' : 'Ask agent to update'}
    </button>
  );
}
