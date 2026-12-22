// The shell: the map full-screen, glass panels over it. Desktop: rail on the left, side area on the right, layer bar,
// toasts, overlays. Phone: the same panels as tabs of a bottom sheet, reachable with one thumb.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Layer } from '../atlas/api.ts';
import type { PanelDef } from '../panels.ts';
import { needsYou, rankAttention } from '@atlas/protocol';
import { smallScreen } from '../prefs.ts';
import { useAtlas } from '../state.ts';
import { Badge, Chevron, CloseIcon, cx, Dot, go, Icon, openPanel, sessionName, SlotContext } from '../ui/index.tsx';
import type { Slot } from '../ui/index.tsx';
import { Guard } from '../ui/Guard.tsx';
import { AtlasMap } from './AtlasMap.tsx';
import { setInsets, setLayers } from './mapview.ts';
import { byId, contextFor, dockPanels, overlayPanels, railPanels } from './registry.ts';
import { MapTrail } from './MapTrail.tsx';
import { useThing } from './overlay.ts';
import { BackButton, Brand, Clock, goOut, TopBar, useVitals } from './TopBar.tsx';
import { useUncovered } from '../ui/approval.tsx';
import { Toasts } from './Toasts.tsx';
import { ArtifactTile } from '../artifact/Tile.tsx';
import { useTile } from '../artifact/store.ts';
import { useFollow } from './follow.ts';
import { useTalk } from '../ui/talk.ts';
import { useDropGuard } from '../ui/attachments.tsx';
import './shell.css';

// ── layout helpers ──

function useMedia(q: string) {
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
const SIDEWAYS = '(min-width: 561px) and (max-height: 500px) and (orientation: landscape)';

/** Tell the map how much of the screen the panels cover: every element marked data-inset counts. */
function useInsets(root: React.RefObject<HTMLDivElement | null>, deps: unknown[]) {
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
      setInsets({ top: Math.round(out.top), right: Math.round(out.right), bottom: Math.round(out.bottom), left: Math.round(out.left) });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const ro = new ResizeObserver(schedule);
    for (const n of el.querySelectorAll<HTMLElement>('[data-inset]')) ro.observe(n);
    addEventListener('resize', schedule);
    schedule();
    const late = setTimeout(schedule, 400); // after width transitions
    return () => { ro.disconnect(); removeEventListener('resize', schedule); cancelAnimationFrame(frame); clearTimeout(late); };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * iOS lays the keyboard over the page instead of making the page shorter (Android does, see index.html). Tell the CSS
 * what is still visible: --vvt from the top, --vvh tall, --kb covered below; `data-kb` while the keyboard is up.
 */
function useVisualViewport(root: React.RefObject<HTMLDivElement | null>) {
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

const LAYERS: [Layer | 'all', string, string][] = [['all', 'All', ''], ['projects', 'Projects', '1'], ['agents', 'Agents', '2'], ['apps', 'Apps', '3'], ['memory', 'Memory', '4'], ['links', 'Links', '5']];
const ALL: Layer[] = ['projects', 'agents', 'apps', 'memory', 'links', 'files'];

function useLayer() {
  const [layer, setLayer] = useState<Layer | 'all'>('all');
  useEffect(() => {
    setLayers(Object.fromEntries(ALL.map((l) => [l, layer === 'all' || l === layer || (layer === 'projects' && l === 'files')])));
  }, [layer]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
      const hit = LAYERS.find(([, , k]) => k && k === e.key);
      if (hit) setLayer((cur) => (cur === hit[0] ? 'all' : hit[0]));
      if (e.key === 'Escape') goOut();
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
  return [layer, setLayer] as const;
}

function LayersBar({ layer, setLayer, className }: { layer: string; setLayer: (l: Layer | 'all') => void; className?: string }) {
  return (
    <nav className={cx('layers', className)} aria-label="Map layers" data-inset="top">
      {LAYERS.map(([id, name, k]) => (
        <button key={id} className={cx(layer === id && 'on')} aria-pressed={layer === id} onClick={() => setLayer(id === layer && id !== 'all' ? 'all' : id)}>
          {k && <kbd>{k}</kbd>}{name}
        </button>
      ))}
    </nav>
  );
}

function Mount({ panel, slot, thing }: { panel: PanelDef; slot: Slot; thing?: string }) {
  const C = panel.component;
  return (
    <SlotContext.Provider value={slot}>
      <Guard name={panel.title}><C thing={thing} /></Guard>
    </SlotContext.Provider>
  );
}

/** context panels of the selected thing, with tabs when more than one module describes its kind */
function useContextTabs() {
  const selected = useAtlas((s) => s.selected);
  const kind = useAtlas((s) => (s.selected ? s.things[s.selected]?.kind : undefined));
  const list = useMemo(() => contextFor(kind), [kind]);
  const [tab, setTab] = useState<string | null>(null);
  useEffect(() => setTab(null), [kind]);
  const current = list.find((p) => p.id === tab) ?? list[0];
  return { selected, list, current, setTab };
}

function SideArea({ wide }: { wide: boolean }) {
  const panelId = useAtlas((s) => s.panel);
  const selected = useAtlas((s) => s.selected);
  const dock = byId(panelId);
  const ctx = useContextTabs();
  if (dock && dock.slot === 'dock') {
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
          <button className="ib x" onClick={() => openPanel(null)} aria-label="Close"><CloseIcon /></button>
        </div>
        <div className={cx('pbody', dock.wide && 'fill')}><Mount key={dock.id} panel={dock} slot="side" thing={selected ?? undefined} /></div>
      </section>
    );
  }
  if (!ctx.current) return null;
  return (
    <section className="panel" aria-label="Context">
      {ctx.list.length > 1 && (
        <div className="ctxtabs" role="tablist">
          {ctx.list.map((p) => <button key={p.id} role="tab" aria-selected={p === ctx.current} className={cx(p === ctx.current && 'on')} onClick={() => ctx.setTab(p.id)}>{p.title}</button>)}
        </div>
      )}
      <div className="pbody" key={`${ctx.current.id}:${selected}`}><Mount panel={ctx.current} slot="side" thing={selected ?? undefined} /></div>
    </section>
  );
}

function Legend() {
  return (
    <div className="legend" aria-label="Legend">
      <span className="cap lgh">Legend</span>
      <span className="cap">Heights</span>
      <div><svg width="22" height="8"><path d="M1 6h20" stroke="var(--color-text-2)" strokeDasharray="1.5 2.5" /><circle cx="11" cy="3" r="2.5" fill="var(--color-text)" /></svg>sky · sessions, agents, handoffs</div>
      <div><svg width="22" height="8"><rect x="1" y="1" width="20" height="6" rx="1" fill="var(--color-teal-soft)" stroke="var(--color-teal)" /></svg>surface · places, plots, detected areas</div>
      <div><svg width="22" height="8"><path d="M1 4h20" stroke="var(--color-muted)" strokeDasharray="3 3" /></svg>bedrock · memory, shared memory</div>
      <div><svg width="22" height="10"><path d="M11 9V2" stroke="var(--color-text-2)" /><rect x="8" y="0" width="6" height="4" fill="var(--color-teal)" /></svg>hosted app landmark</div>
      <span className="cap" style={{ marginTop: 4 }}>Relations by origin</span>
      <div className="og4"><span><svg width="18" height="6"><path d="M1 3h16" stroke="var(--color-teal)" /></svg>found</span><span><svg width="18" height="6"><path d="M1 3h16" stroke="var(--color-teal)" strokeDasharray="1.5 3.5" /></svg>observed</span></div>
      <div className="og4"><span><svg width="18" height="6"><path d="M1 3h16" stroke="var(--color-warn)" strokeDasharray="7 5" /></svg>suggested</span><span><svg width="18" height="6"><path d="M1 3h16" stroke="var(--color-teal)" strokeWidth="2" /></svg>declared</span></div>
      <div><svg width="22" height="8"><circle cx="4" cy="4" r="2.6" fill="var(--color-text)" /><path d="M11 1l3 3-3 3-3-3z" fill="var(--color-text)" /><rect x="16" y="1.5" width="5" height="5" fill="var(--color-text)" /></svg>agent · claude, codex, local model</div>
    </div>
  );
}

// ── desktop ──

function Desktop() {
  const root = useRef<HTMLDivElement>(null);
  const [layer, setLayer] = useLayer();
  const selected = useAtlas((s) => s.selected);
  const panel = useAtlas((s) => s.panel);
  const estate = !selected && !(byId(panel)?.slot === 'dock');
  const large = useTalk((s) => s.wide);
  const wide = large && !!byId(panel)?.wide;
  const tile = useTile((s) => !!s.current);
  useInsets(root, [estate, selected, panel, wide]);
  return (
    <div ref={root} className={cx('atlas-root', estate && 'estate', wide && 'wide', tile && 'tiled')}>
      <AtlasMap />
      <TopBar />
      <LayersBar layer={layer} setLayer={setLayer} />
      <aside className="col rail" data-inset="left">
        {railPanels().map((p) => <div key={p.id} className={`slot slot-${p.id}`}><Mount panel={p} slot="rail" /></div>)}
      </aside>
      {/* over the whole map there is nothing left to frame: the map keeps its place behind the workspace */}
      <aside className="col side" data-inset={wide ? undefined : 'right'}><SideArea wide={wide} /></aside>
      <ArtifactTile />
      <Legend />
      <Toasts />
      {overlayPanels().map((p) => <Mount key={p.id} panel={p} slot="overlay" />)}
    </div>
  );
}

// ── phone ──

const TAB_NAMES: Record<string, string> = { core: 'Atlas', context: 'Context', attention: 'Needs you', apps: 'Apps', status: 'Limits' };

/** What needs the owner, the most urgent item first. Suggestions and notes wait in the list and show no bar. */
function AttnBar() {
  // an approval above the text field is on the screen already
  const attention = useUncovered();
  const urgent = rankAttention(attention);
  const first = urgent[0];
  const count = urgent.length;
  const c5 = useAtlas((s) => s.limits.find((l) => l.provider === 'claude' && l.window === '5h')?.usedPct);
  const session = useAtlas((s) => (first?.session ? s.sessions[first.session] : undefined));
  if (!first) return null;
  const command = typeof first.data?.command === 'string' ? first.data.command.split(/\s+/).slice(0, 2).join(' ') : null;
  return (
    <button className="attnbar" onClick={() => openPanel('attention')} aria-label="Open what needs you">
      <Dot tone="warn" />
      <span className="t">
        {first.kind === 'permission' ? <><b className="warn" style={{ fontWeight: 600 }}>Approve?</b> </> : null}
        {first.kind === 'permission' && first.session && command
          ? <span className="mono">{session ? sessionName(session) : first.session} · {command}</span>
          : first.title.replace(/`/g, '')}
      </span>
      {c5 != null && <span className="lm">C5h {Math.round(c5)}%</span>}
      <Badge n={count} warn />
    </button>
  );
}

function MachineSwitch({ bottom }: { bottom: number }) {
  const things = useAtlas((s) => s.things);
  const selected = useAtlas((s) => s.selected);
  const machines = useMemo(() => Object.values(things).filter((t) => t.kind === 'machine').sort((a, b) => Number(!!b.attrs.local) - Number(!!a.attrs.local)), [things]);
  const current = useMemo(() => {
    let t = selected ? things[selected] : undefined;
    for (let i = 0; t && i < 10; i++) { if (t.kind === 'machine') return t.id; t = t.parent ? things[t.parent] : undefined; }
    return null;
  }, [selected, things]);
  // the switcher appears once the machines are known: have the map measure its insets again
  useEffect(() => { dispatchEvent(new Event('resize')); }, [machines.length, bottom]);
  if (machines.length < 2) return null;
  return (
    <div className="machsw" data-inset="bottom" role="group" aria-label="Machine" style={{ bottom: bottom + 10 }}>
      {machines.map((m) => <button key={m.id} className={cx(current === m.id && 'on')} onClick={() => go(m.id)}>{m.name}</button>)}
    </div>
  );
}

function Phone() {
  const root = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLElement>(null);
  const [layer, setLayer] = useLayer();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('context');
  const [sheetH, setSheetH] = useState(140);
  const selected = useAtlas((s) => s.selected);
  const panel = useAtlas((s) => s.panel);
  const attention = useAtlas((s) => s.attention.filter((a) => needsYou(a)).length);
  // the list of what needs the owner is open: no bar and no pop-up say the same again
  const needs = open && tab === 'attention';
  const bar = useUncovered().length > 0 && !needs;
  const thing = useThing(selected);
  // deeper than a place the other machine is not what the owner is after; the map can use the room
  const sideways = useMedia(SIDEWAYS);
  const machines = (!open || sideways) && (!thing || ['machine', 'drive', 'place'].includes(thing.kind));
  const v = useVitals();
  const ctx = useContextTabs();

  const core = byId('core');
  const rail = railPanels();
  const dock = dockPanels().filter((p) => !rail.includes(p));
  const tabs: { id: string; name: string; panel?: PanelDef }[] = [
    ...(core ? [{ id: 'core', name: 'Atlas', panel: core }] : []),
    ...dock.filter((p) => p.main).map((p) => ({ id: p.id, name: p.title, panel: p })),
    { id: 'context', name: 'Context' },
    ...rail.map((p) => ({ id: p.id, name: (TAB_NAMES[p.id] ?? p.title) + (p.id === 'attention' && attention ? ` · ${attention}` : ''), panel: p })),
    ...dock.filter((p) => !p.main).map((p) => ({ id: p.id, name: p.title, panel: p })),
  ];

  // Atlas moving the map does not close the workspace
  useEffect(() => { if (selected && !byId(useAtlas.getState().panel)?.wide) setTab('context'); }, [selected]);
  useEffect(() => {
    if (panel && tabs.some((t) => t.id === panel)) { setTab(panel); setOpen(true); }
  }, [panel]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = sheet.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSheetH(el.getBoundingClientRect().height));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const full = open && !!byId(tab)?.wide;
  const conversation = useTalk((s) => s.open);
  // the workspace has a text field of its own in every conversation but Atlas's
  const ownField = full && !!conversation && conversation.kind !== 'core';
  const tile = useTile((s) => s.current);
  useInsets(root, [open, full, bar, machines, !!tile, sideways]);
  useVisualViewport(root);

  /** open or close the sheet; the panel in the store follows, so that asking for the same panel again opens it again */
  const reveal = (on: boolean) => {
    setOpen(on);
    openPanel(on && byId(tab)?.slot === 'dock' ? tab : null);
  };

  const pick = (id: string) => {
    setTab(id);
    setOpen(true);
    const p = byId(id);
    openPanel(p && p.slot === 'dock' ? id : null);
  };

  // one-finger drag on the handle opens and closes the sheet
  const y0 = useRef<number | null>(null);
  const current = tabs.find((t) => t.id === tab) ?? tabs[0];
  // what is opened large is to be seen: the details fold away under it
  useEffect(() => { if (tile) setOpen(false); }, [tile]);

  return (
    <div ref={root} className={cx('atlas-root phone', tile && 'tiled', needs && 'at-needs', sideways && 'sideways')} style={{ '--sheet': `${Math.round(sheetH)}px` } as React.CSSProperties}>
      <AtlasMap />
      <header className="top" data-inset="top">
        {/* out of an open panel: its sheet closes */}
        {(selected || panel || tile) && <BackButton onClick={() => (panel && open && !tile ? reveal(false) : goOut())} />}
        {selected ? <MapTrail /> : <><Brand /><Clock /></>}
      </header>
      {bar && <AttnBar />}
      {/* with the details open what is left of the screen belongs to the map */}
      {!open && !sideways && <LayersBar layer={layer} setLayer={setLayer} className={cx(!bar && 'noattn')} />}
      {machines && !tile && <MachineSwitch bottom={sideways ? 0 : sheetH} />}
      <ArtifactTile />
      <Toasts events={false} />
      {overlayPanels().filter((p) => p.id !== 'core').map((p) => <Mount key={p.id} panel={p} slot="overlay" />)}
      <section ref={sheet} className={cx('bsheet', open && 'open', full && 'full')} style={{ height: full || sideways ? undefined : open ? 'min(62dvh, calc(var(--vvh, 100dvh) - var(--top) - env(safe-area-inset-top)))' : undefined }} aria-label="Details" data-inset={full ? undefined : sideways ? 'right' : 'bottom'}>
        <button
          className="grab"
          aria-label={open ? 'Close details' : 'Open details'}
          onPointerDown={(e) => { y0.current = e.clientY; }}
          onPointerUp={(e) => {
            if (y0.current === null) return;
            const d = e.clientY - y0.current;
            y0.current = null;
            reveal(d < -30 ? true : d > 30 ? false : !open);
          }}
        ><i /></button>
        {!full && <button className="shh" onClick={() => reveal(!open)}>
          <div style={{ minWidth: 0 }}>
            <div className="tl">{thing?.name ?? 'Map'}</div>
            <div className="sb">{thing ? thing.summary ?? thing.kind : `${v.live} agents · ${v.attention} need you · ${v.up}/${v.apps} apps up`}</div>
          </div>
          <span className="chev"><Chevron dir="up" /></span>
        </button>}
        {open && (
          <>
            {!(full && conversation) && <div className="tabs" role="tablist">
              {tabs.map((t) => <button key={t.id} role="tab" aria-selected={t.id === current.id} className={cx(t.id === current.id && 'on')} onClick={() => pick(t.id)}>{t.name}</button>)}
            </div>}
            <div className={cx('sheetbody', full && 'fill')}>
              {current.id === 'context' ? (
                ctx.current && (
                  <div className="card1" key={`${ctx.current.id}:${selected}`}>
                    {ctx.list.length > 1 && (
                      <div className="ctxtabs" role="tablist">
                        {ctx.list.map((p) => <button key={p.id} className={cx(p === ctx.current && 'on')} onClick={() => ctx.setTab(p.id)}>{p.title}</button>)}
                      </div>
                    )}
                    <Mount panel={ctx.current} slot="sheet" thing={selected ?? undefined} />
                  </div>
                )
              ) : current.panel ? (
                <div className="card1" key={current.id}><Mount panel={current.panel} slot="sheet" thing={selected ?? undefined} /></div>
              ) : null}
            </div>
          </>
        )}
        {core && !ownField && <div className="sheetin"><Mount panel={core} slot="sheet-input" /></div>}
      </section>
    </div>
  );
}

export function Shell() {
  useFollow();
  useDropGuard();
  return usePhoneLayout() ? <Phone /> : <Desktop />;
}
