// What the desktop and the phone shell share: measuring, layers, small windows at a button, mounting panels, the context
// of the selection.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Layer } from '../map/api.ts';
import { LINE_TYPES, OPEN_DASH, STYLE, WHEN } from '../map/links-rules.ts';
import type { LineType } from '../map/links-rules.ts';
import type { PanelDef } from '../panels.ts';
import { smallScreen, usePrefs } from '../prefs.ts';
import { useAtlas } from '../state.ts';
import { Btn, CloseIcon, cx, Icon, SlotContext } from '../ui/index.tsx';
import type { Slot } from '../ui/index.tsx';
import { Guard } from '../ui/Guard.tsx';
import { mapHome, mapZoom, setInsets, setLayers, useMapView } from './mapview.ts';
import { closeSide, escape } from './nav.ts';
import { byId, contextFor } from './registry.ts';
import { useTalk } from '../ui/talk.ts';

/** Beside what says that the map goes along with an agent: whether it keeps the agent's subagents in view too. */
export function SubagentsToggle() {
  const on = usePrefs((s) => s.followSubagents), set = usePrefs((s) => s.setPref);
  return <Btn className={cx(on && 'on')} aria-pressed={on} title={on ? 'The map keeps the subagents in view. Click: only the agent' : 'The map keeps to the agent. Click: its subagents too'} onClick={() => set('followSubagents', !on)}>Subagents</Btn>;
}

// ── layout helpers ──

export function useMedia(q: string) {
  const [hit, setHit] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const on = () => setHit(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [q]);
  return hit;
}

export function usePhoneLayout() {
  return useMedia('(max-width: 760px)') || smallScreen();
}
/** a phone held sideways: the sheet stands beside the map. The width tells it from an upright one with its keyboard up. */
export const SIDEWAYS = '(min-width: 561px) and (max-height: 500px) and (orientation: landscape)';

/** Tell the map how much of the screen the panels cover: every element marked data-inset counts. */
export function useInsets(root: React.RefObject<HTMLDivElement | null>, deps: unknown[]) {
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const W = innerWidth, H = innerHeight;
      const out = { top: 0, right: 0, bottom: 0, left: 0 };
      for (const n of el.querySelectorAll<HTMLElement>('[data-inset]')) {
        const r = n.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const side = n.dataset.inset as keyof typeof out;
        if (side === 'top') out.top = Math.max(out.top, r.bottom);
        if (side === 'bottom') out.bottom = Math.max(out.bottom, H - r.top);
        if (side === 'left') out.left = Math.max(out.left, r.right);
        if (side === 'right') out.right = Math.max(out.right, W - r.left);
      }
      // the agent the camera goes along with stands above what is written, not under it
      const talk = useMapView.getState().following && el.querySelector('.coredock > .coredrop')?.getBoundingClientRect();
      if (talk) out.bottom = Math.max(out.bottom, Math.min(H - talk.top, Math.round(H * .48)));
      setInsets({ top: Math.round(out.top), right: Math.round(out.right), bottom: Math.round(out.bottom), left: Math.round(out.left) });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const ro = new ResizeObserver(schedule);
    const watch = () => { for (const n of el.querySelectorAll<HTMLElement>('[data-inset]')) ro.observe(n); };
    watch();
    // parts that come and go on their own (the agents at work, Atlas's field)
    const mo = new MutationObserver(() => { watch(); schedule(); });
    mo.observe(el, { childList: true });
    addEventListener('resize', schedule);
    schedule();
    const late = setTimeout(schedule, 400); // after width transitions
    return () => { ro.disconnect(); mo.disconnect(); removeEventListener('resize', schedule); cancelAnimationFrame(frame); clearTimeout(late); };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * iOS lays the keyboard over the page instead of making the page shorter (Android does, see index.html). Tell the CSS
 * what is still visible: --vvt from the top, --vvh tall, --kb covered below; `data-kb` while the keyboard is up.
 */
export function useVisualViewport(root: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const vv = window.visualViewport;
    const el = root.current;
    if (!vv || !el) return;
    const on = () => {
      const zoomed = vv.scale > 1.01; // pinched: what is visible is not what is left
      const top = zoomed ? 0 : Math.max(0, Math.round(vv.offsetTop));
      const h = zoomed ? innerHeight : Math.round(vv.height);
      const kb = Math.max(0, innerHeight - h - top);
      el.style.setProperty('--vvt', `${top}px`);
      el.style.setProperty('--vvh', `${h}px`);
      el.style.setProperty('--kb', `${kb}px`);
      if (kb > 0) el.dataset.kb = '';
      else {
        delete el.dataset.kb;
        if (scrollY) scrollTo(0, 0); // iOS may leave the page pushed up after the keyboard went down
      }
    };
    on();
    vv.addEventListener('resize', on);
    vv.addEventListener('scroll', on);
    return () => { vv.removeEventListener('resize', on); vv.removeEventListener('scroll', on); };
  }, [root]);
}

export const LAYERS: [Layer | 'all', string, string][] = [['all', 'All', ''], ['projects', 'Projects', '1'], ['agents', 'Agents', '2'], ['apps', 'Apps', '3'], ['links', 'Links', '4']];
const ALL: Layer[] = ['projects', 'agents', 'apps', 'memory', 'links', 'files'];

export function useLayer() {
  const [layer, setLayer] = useState<Layer | 'all'>('all');
  useEffect(() => {
    // a line needs the agents it leads to
    setLayers(Object.fromEntries(ALL.map((l) => [l, layer === 'all' || l === layer || (layer === 'projects' && l === 'files') || (layer === 'apps' && l === 'memory') || (layer === 'links' && l === 'agents')])));
  }, [layer]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
      const hit = LAYERS.find(([, , k]) => k && k === e.key);
      if (hit) setLayer((cur) => (cur === hit[0] ? 'all' : hit[0]));
      else if (e.key === 'Escape') escape();
      else if (e.key === '+' || e.key === '=') mapZoom(1);
      else if (e.key === '-') mapZoom(-1);
      else if (e.key === '0') mapHome();
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
  return [layer, setLayer] as const;
}

// ── a small window at a button ──

/** Opens at its button, closes with Esc, a click elsewhere, or `close`. */
export function Pop({ button, label, title, className, up, children }: { button: (open: boolean) => ReactNode; label: string; title?: string; className?: string; up?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const at = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); at.current?.focus(); } };
    addEventListener('pointerdown', out, true);
    addEventListener('keydown', key, true);
    return () => { removeEventListener('pointerdown', out, true); removeEventListener('keydown', key, true); };
  }, [open]);
  return (
    <div ref={box} className={cx('pop', up && 'up', className)}>
      <button ref={at} type="button" className={cx('popb', open && 'on')} onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="dialog" aria-label={label} title={title ?? label}>{button(open)}</button>
      {open && <div className="popw" role="dialog" aria-label={label}>{children(() => setOpen(false))}</div>}
    </div>
  );
}

// ── layers and legend ──

const STACK = 'M12 3l9 5-9 5-9-5zM3 12.5l9 5 9-5M3 17l9 5 9-5';

/** Which layers the map shows, and what its shapes, colours and lines mean. */
export function LayersMenu({ layer, setLayer }: { layer: Layer | 'all'; setLayer: (l: Layer | 'all') => void }) {
  const on = LAYERS.find(([id]) => id === layer)!;
  return (
    <Pop up className="layerpop" label="Layers and legend" button={() => <><Icon d={STACK} size={16} />{layer !== 'all' && <span>{on[1]}</span>}</>}>
      {() => (
        <>
          <div className="laylist" role="radiogroup" aria-label="Map layers">
            {LAYERS.map(([id, name, k]) => (
              <button key={id} role="radio" aria-checked={layer === id} className={cx(layer === id && 'on')} onClick={() => setLayer(id === layer ? 'all' : id)}><span>{name}</span>{k && <kbd>{k}</kbd>}</button>
            ))}
          </div>
          <Legend />
        </>
      )}
    </Pop>
  );
}

/** how the legend draws each kind: widths and dashes are the map's own (map/links-rules.ts), the colours stand in for it */
const STROKE: Record<LineType, React.SVGProps<SVGPathElement>> = {
  agent: { stroke: 'var(--color-teal)' }, work: { stroke: 'var(--color-text)' }, data: {}, tie: {}, open: { strokeDasharray: OPEN_DASH.join(' ') },
};
const strokeOf = (id: LineType): React.SVGProps<SVGPathElement> => {
  const st = id === 'open' ? null : STYLE[id];
  return { strokeWidth: st?.width ?? 1.1, ...(st?.dash.length ? { strokeDasharray: st.dash.join(' ') } : {}), ...(st?.round ? { strokeLinecap: 'round' } : {}), ...STROKE[id] };
};

/** The kinds of lines: what each looks like, and a press switches it off or on. Kept in this browser. */
export function LineTypes({ short }: { short?: boolean }) {
  const lines = usePrefs((s) => s.lines), setPref = usePrefs((s) => s.setPref);
  return (
    <>
      {LINE_TYPES.map(({ id, name, short: brief }) => (
        <button key={id} type="button" className={cx('lgl', lines[id] && 'on')} aria-pressed={lines[id]} title={lines[id] ? 'Shown. Press to hide these lines' : 'Hidden. Press to show these lines'} onClick={() => setPref('lines', { ...lines, [id]: !lines[id] })}>
          <svg width="22" height="8" aria-hidden="true"><path d="M1 4h20" fill="none" stroke="var(--color-text-2)" {...strokeOf(id)} /></svg>{short ? brief : name}
        </button>
      ))}
    </>
  );
}

function Legend() {
  return (
    <div className="legend" aria-label="Legend">
      <span className="cap">Agents</span>
      <div><AgentMark provider="claude" />Claude</div>
      <div><AgentMark provider="codex" />Codex</div>
      <div><AgentMark provider="local" />Local model</div>
      <div className="lgs"><i className="warn" />waits for you<i className="bad" />failed</div>
      <span className="cap">Lines</span>
      <LineTypes />
      <p className="lgw">{WHEN} Point at a line to read why it is there; the details of a thing say why one is missing.</p>
    </div>
  );
}

/** The outline the map gives the agents of a provider, in the colour of the text around it. */
export function AgentMark({ provider, size = 14 }: { provider: string; size?: number }) {
  return (
    <svg className="amark" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      {provider === 'claude' ? <circle cx="8" cy="8" r="5.6" /> : provider === 'local' ? <rect x="2.9" y="2.9" width="10.2" height="10.2" rx="2.4" /> : <path d="M14.1 8 11 13.3H5L1.9 8 5 2.7h6z" strokeLinejoin="round" />}
    </svg>
  );
}

// ── panels ──

export function Mount({ panel, slot, thing }: { panel: PanelDef; slot: Slot; thing?: string }) {
  const C = panel.component;
  return (
    <SlotContext.Provider value={slot}>
      <Guard name={panel.title}><C thing={thing} /></Guard>
    </SlotContext.Provider>
  );
}

/** context panels of the selected thing, with tabs when more than one module describes its kind */
export function useContextTabs(id?: string | null) {
  const inStore = useAtlas((s) => s.selected);
  const selected = id === undefined ? inStore : id;
  const kind = useAtlas((s) => (selected ? s.things[selected]?.kind : undefined));
  const list = useMemo(() => contextFor(kind), [kind]);
  const [tab, setTab] = useState<string | null>(null);
  useEffect(() => setTab(null), [kind]);
  const current = list.find((p) => p.id === tab) ?? list[0];
  return { selected, list, current, setTab };
}

const Close = () => <button className="ib x" onClick={closeSide} aria-label="Close" title="Close (Esc)"><CloseIcon /></button>;

/** What the side area shows: an opened panel, the selected thing, or (panel "context") everything there is. */
export function SideArea({ panel: panelId, selected, wide }: { panel: string | null; selected: string | null; wide: boolean }) {
  const dock = byId(panelId);
  const ctx = useContextTabs(selected);
  if (dock?.slot === 'dock') {
    return (
      <section className="panel" aria-label={dock.title}>
        <div className="ph">
          <span className="cap">{dock.title}</span>
          <span className="r" />
          {dock.wide && (
            <button className="ib x" onClick={() => useTalk.getState().setWide(!wide)} aria-label={wide ? 'Make smaller' : 'Make larger'} title={wide ? 'Smaller: show the map beside it' : 'Larger: use the room of the map'}>
              <Icon size={14} d={wide ? 'M20 10h-6V4M4 14h6v6M14 10l7-7M10 14l-7 7' : 'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7'} />
            </button>
          )}
          <Close />
        </div>
        <div className={cx('pbody', dock.wide && 'fill')}><Mount key={dock.id} panel={dock} slot="side" thing={ctx.selected ?? undefined} /></div>
      </section>
    );
  }
  const all = panelId === 'context';
  const current = all ? byId('context') : ctx.current;
  if (!current) return null;
  return (
    <section className="panel ctx" aria-label={all ? 'Overview' : 'Context'}>
      {!all && ctx.list.length > 1 && (
        <div className="ctxtabs" role="tablist">
          {ctx.list.map((p) => <button key={p.id} role="tab" aria-selected={p === ctx.current} className={cx(p === ctx.current && 'on')} onClick={() => ctx.setTab(p.id)}>{p.title}</button>)}
        </div>
      )}
      <Close />
      <div className="pbody" key={`${current.id}:${all ? '' : ctx.selected}`}><Mount panel={current} slot="side" thing={all ? undefined : ctx.selected ?? undefined} /></div>
    </section>
  );
}
