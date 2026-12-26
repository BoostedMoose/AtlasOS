// The phone shell: the map fills the screen, everything else is within reach of one thumb. From the bottom up: the tabs,
// the text field to Atlas, an approval when there is one, the agents at work; and one sheet for whatever is opened
// (Sheet.tsx). At the top only one slim row: where the map is, how AtlasOS is doing, what the map shows.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { needsYou } from '@atlas/protocol';
import { useAtlas } from '../state.ts';
import { useTight, useUncovered } from '../ui/approval.tsx';
import { DispatchForm } from '../ui/dispatch.tsx';
import { Chevron, cx, go, Icon, openPanel } from '../ui/index.tsx';
import { ProviderMark } from '../ui/marks.tsx';
import { jumpToEnd } from '../ui/scroll.ts';
import { leaveTranscript, useTalk } from '../ui/talk.ts';
import { closeArtifact, useTile } from '../artifact/store.ts';
import { ArtifactTile } from '../artifact/Tile.tsx';
import { AtlasMap } from './AtlasMap.tsx';
import { AtlasTab } from './AtlasTab.tsx';
import { LAYERS, LineTypes, Mount, SIDEWAYS, useContextTabs, useLayer, useMedia, useVisualViewport } from './common.tsx';
import { WHEN } from '../map/links-rules.ts';
import { useCrew } from './crew.ts';
import type { Mate } from './crew.ts';
import { MapMenu } from './MapMenu.tsx';
import { MapPath, MapTrail } from './MapTrail.tsx';
import { follow, mapHome, setCovered, setInsets, useMapView } from './mapview.ts';
import { flyTo, goOut } from './nav.ts';
import { useThing } from './overlay.ts';
import { above, ThingCard } from './PhoneCard.tsx';
import { byId, dockPanels, overlayPanels, railPanels } from './registry.ts';
import { Sheet } from './Sheet.tsx';
import type { SheetView, Snap } from './Sheet.tsx';
import { Toasts } from './Toasts.tsx';
import { TABS } from './tabs.ts';
import { mainLimit, useVitals } from './TopBar.tsx';
import { GRID, usePress } from '../panels/apps/Launchpad.tsx';
import { showApp, useAppFrame } from '../ui/appframe.ts';
import { AppSymbol } from '../ui/things.tsx';

const TAB_ICONS = {
  map: 'M9 4L3 6.5v13.5l6-2.5 6 2.5 6-2.5V4l-6 2.5zM9 4v13.5M15 6.5V20',
  more: 'M5 10.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8M12 10.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8M19 10.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8',
};

/** The keyboard is up. iOS lays it over the page, Android makes the page shorter: the field has the focus and the room is gone. */
function useKeyboard(): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    const tallest = new Map<number, number>(); // by width: turning the phone is no keyboard
    const look = () => {
      if (vv && vv.scale > 1.01) return;
      const h = vv?.height ?? innerHeight;
      tallest.set(innerWidth, Math.max(tallest.get(innerWidth) ?? 0, innerHeight, h));
      const el = document.activeElement;
      const field = el instanceof HTMLElement && el.matches('textarea, input:not([type=checkbox], [type=radio], [type=range], [type=button]), [contenteditable=true]');
      setUp(field && tallest.get(innerWidth)! - h > 120);
    };
    const late = () => setTimeout(look, 60);
    look();
    vv?.addEventListener('resize', look);
    addEventListener('resize', look);
    addEventListener('focusin', look);
    addEventListener('focusout', late);
    return () => { vv?.removeEventListener('resize', look); removeEventListener('resize', look); removeEventListener('focusin', look); removeEventListener('focusout', late); };
  }, []);
  return up;
}

/** The back gesture closes what lies over the map, one step at a time; with nothing open it leaves the page as always. */
function useBack(open: boolean, back: () => void) {
  const fn = useRef(back);
  fn.current = back;
  const state = useRef({ open, pushed: false, own: 0 }).current;
  state.open = open;
  useEffect(() => {
    if (open && !state.pushed) { state.pushed = true; history.pushState({ ...history.state, over: true }, ''); }
    // closed by hand: its entry goes too, a moment later, since one thing often opens as another closes
    if (open) return;
    const t = setTimeout(() => { if (state.pushed) { state.pushed = false; state.own++; history.back(); } }, 250);
    return () => clearTimeout(t);
  }, [open, state]);
  useEffect(() => {
    const on = () => {
      if (state.own) { state.own--; return; }
      if (!state.pushed) return;
      state.pushed = false;
      if (!state.open) return;
      fn.current();
      // still something open: the next step back is ours again
      setTimeout(() => { if (state.open && !state.pushed) { state.pushed = true; history.pushState({ ...history.state, over: true }, ''); } }, 80);
    };
    addEventListener('popstate', on);
    return () => removeEventListener('popstate', on);
  }, [state]);
}

// ── the top row ──

function LayerMenu({ layer, setLayer, close }: { layer: string; setLayer: ReturnType<typeof useLayer>[1]; close: () => void }) {
  const things = useAtlas((s) => s.things);
  const places = useMemo(() => Object.values(things).filter((t) => t.kind === 'machine' || t.kind === 'pin')
    .sort((a, b) => Number(b.kind === 'machine') - Number(a.kind === 'machine') || Number(!!b.attrs.local) - Number(!!a.attrs.local) || a.name.localeCompare(b.name)), [things]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.querySelector<HTMLElement>('.on')?.focus({ preventScroll: true }); }, []);
  return (
    <>
      <div className="pscrim" onClick={close} />
      <div ref={box} className="plmenu" role="dialog" aria-label="What the map shows" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
        <span className="cap">Show</span>
        <div className="pl-opts" role="radiogroup" aria-label="Layers">
          {LAYERS.map(([id, name]) => <button key={id} type="button" role="radio" aria-checked={layer === id} className={cx(layer === id && 'on')} onClick={() => { setLayer(id); close(); }}>{name}</button>)}
        </div>
        <span className="cap">Lines</span>
        <div className="pl-opts"><LineTypes short /></div>
        <p className="lgw">{WHEN} Tap a line to read why it is there.</p>
        {places.length > 1 && <>
          <span className="cap">Go to</span>
          <div className="pl-opts">{places.map((p) => <button key={p.id} type="button" onClick={() => { close(); useAtlas.setState({ selected: null }); flyTo(p.id); }}>{p.name}</button>)}</div>
        </>}
      </div>
    </>
  );
}

/** How much of Claude's limit is used, as a ring; inside it whether AtlasOS is connected. */
function LimitRing({ pct, online }: { pct: number | null; online: boolean }) {
  const r = 8, round = 2 * Math.PI * r, part = Math.min(100, Math.max(0, pct ?? 0)) / 100;
  return (
    <svg className={cx('pring', pct != null && (pct >= 95 ? 'bad' : pct >= 80 && 'high'))} width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      {pct != null && <><circle className="of" cx="10" cy="10" r={r} /><circle className="is" cx="10" cy="10" r={r} strokeDasharray={`${part * round} ${round}`} transform="rotate(-90 10 10)" /></>}
      <circle className={cx('on', !online && 'off')} cx="10" cy="10" r="3" />
    </svg>
  );
}

/** The launchpad. While an app is put away it is that app's symbol: a tap goes back to it, a long press to the launchpad. */
function LaunchButton() {
  const { app: id, shown } = useAppFrame();
  const app = useAtlas((s) => (id && !shown ? s.things[id] : undefined));
  const all = () => openPanel('apps');
  const press = usePress(() => (app ? showApp(app.id) : all()), all);
  return <button type="button" className={cx('player', app && 'on')} aria-label={app ? `Back to ${app.name}. Hold for the launchpad` : 'Launchpad'} {...press}>{app ? <AppSymbol app={app} /> : <Icon d={GRID} size={20} />}</button>;
}

function Top({ working, menu, setMenu }: { working: number; /** what the map shows, being chosen */ menu: boolean; setMenu: (open: boolean) => void }) {
  const [layer, setLayer] = useLayer();
  const deep = useMapView((s) => !!s.trail?.length);
  const selected = useAtlas((s) => s.selected);
  const tile = useTile((s) => !!s.current);
  const online = useAtlas((s) => s.connection === 'online');
  const used = useAtlas((s) => mainLimit(s.limits, 'claude')?.usedPct ?? null);
  const away = deep || !!selected || tile;
  // the row gets narrower (a sheet beside it): the end of the trail stays in view
  const where = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = where.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { const t = el.querySelector('.maptrail'); if (t) t.scrollLeft = t.scrollWidth; });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <header className="ptop">
      <div ref={where} className={cx('pwhere', !away && 'home')}>
        {away ? <>
          <button type="button" className="pback" onClick={goOut} aria-label="One level out"><Chevron dir="left" /></button>
          <MapTrail />
        </> : <>
          <svg width="20" height="20" viewBox="0 0 22 22" aria-hidden="true">
            <rect x="2.5" y="6.5" width="17" height="9" rx="2" fill="none" stroke="var(--color-teal)" transform="skewX(-14) translate(2 0)" />
            <circle cx="11" cy="11" r="2" fill="var(--color-text)" />
            <path d="M11 2v4M11 16v4" stroke="var(--color-teal)" opacity=".6" />
          </svg>
          <b>AtlasOS</b><span className="mu">{working ? `${working} working` : 'all quiet'}</span>
        </>}
      </div>
      <button type="button" className="pstat" onClick={() => openPanel('status')} aria-label={`${online ? 'Connected' : 'Not connected'}${used != null ? `, Claude limit ${Math.round(used)}% used` : ''}. Open the usage`}>
        <LimitRing pct={used} online={online} />{!away && used != null && <span className="pused"><small>Claude</small>{Math.round(used)}%</span>}
      </button>
      <LaunchButton />
      <button type="button" className={cx('player', layer !== 'all' && 'on')} onClick={() => setMenu(!menu)} aria-expanded={menu} aria-label="What the map shows"><Icon d="M12 4l9 5-9 5-9-5zM3 14l9 5 9-5" size={20} /></button>
      {away && !tile && <MapPath />}
      {menu && <LayerMenu layer={layer} setLayer={setLayer} close={() => setMenu(false)} />}
    </header>
  );
}

// ── the bottom ──

/** The agents at work, those that wait for the owner first. A tap: the map goes along with the agent, its card shows. */
const Chip = ({ m, on }: { m: Mate; on: boolean }) => (
  <button type="button" className={cx('pchip', m.state === 'waiting' && 'waits', on && 'on')} style={{ '--c': m.rgb } as React.CSSProperties} aria-pressed={on}
    onClick={() => { go(m.id); follow(m.id); }}>
    <span className="pmk"><ProviderMark provider={m.provider} /></span>
    <span className="ptx"><b>{m.name}</b><small>{m.state === 'waiting' ? 'waits for you' : m.action || (m.state === 'starting' ? 'starting' : 'thinking')}</small></span>
  </button>
);

function More({ onStart, close }: { onStart: () => void; close: () => void }) {
  useAtlas((s) => s); // badges read the store
  const v = useVitals();
  const says: Record<string, string> = {
    apps: v.apps ? `${v.up} of ${v.apps} up` : '', status: v.claude != null ? `Claude ${Math.round(v.claude)}%` : 'limits, tokens', context: `${v.live} agents`,
  };
  const rail = railPanels();
  const seen = new Set(['chats', 'attention']);
  const list = [byId('context'), ...rail, ...dockPanels()].filter((p): p is NonNullable<typeof p> => !!p && !seen.has(p.id) && !!seen.add(p.id));
  const tile = (key: string, name: string, icon: string | undefined, sub: ReactNode, run: () => void, n = 0) => (
    <button key={key} type="button" onClick={run}><span className="pm-i"><Icon d={icon ?? 'M4 5h16M4 12h16M4 19h16'} size={22} />{n > 0 && <i>{n > 99 ? '99+' : n}</i>}</span><b>{name}</b><small>{sub}</small></button>
  );
  return (
    <div className="pmore">
      {tile('start', 'New agent', 'M12 5v14M5 12h14', 'start work', onStart)}
      {list.map((p) => tile(p.id, p.id === 'context' ? 'Overview' : p.title, p.id === 'context' ? 'M4 5h7v6H4zM13 5h7v10h-7zM4 13h7v6H4zM13 17h7v2h-7z' : p.icon, says[p.id] ?? '', () => { close(); openPanel(p.id); }, p.badge?.() ?? 0))}
    </div>
  );
}

/** Under a conversation with a text field of its own Atlas's is away, and with it the approvals of others. */
function Others() {
  const list = useUncovered();
  if (!list.length) return null;
  return <button type="button" className="appr-line pothers" onClick={() => openPanel('attention')}><span className="dot warn" /><b>Needs you</b><span className="ac">{list[0].title.replace(/`/g, '')}</span>{list.length > 1 && <span className="n">{list.length}</span>}<Chevron dir="right" /></button>;
}

// ── the shell ──

const TOP = 52; // the floating row and the gap below it

export function Phone() {
  const root = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const chips = useRef<HTMLDivElement>(null);
  const selected = useAtlas((s) => s.selected);
  const panel = useAtlas((s) => s.panel);
  const needs = useAtlas((s) => s.attention.filter((a) => needsYou(a)).length);
  const tile = useTile((s) => !!s.current);
  const talk = useTalk((s) => s.open);
  const sideways = useMedia(SIDEWAYS);
  const crew = useCrew();
  const following = useMapView((s) => s.following);
  const thing = useThing(selected);
  const ctx = useContextTabs();
  const typing = useKeyboard();
  useVisualViewport(root);
  /** what the shell itself has for the sheet: everything else, and the form for a new agent */
  const [extra, setExtra] = useState<'more' | 'start' | null>(null);
  useEffect(() => { if (panel) setExtra(null); }, [panel]);
  // beside "More" the map can be tapped: what was tapped is what one wants to see
  useEffect(() => { if (selected) setExtra((e) => (e === 'more' ? null : e)); }, [selected]);
  const [layers, setLayers] = useState(false);
  const menu = useMapView((s) => !!s.menu);

  // what lies in the sheet. Zooming about on the map opens nothing, only a tap selects.
  const key = extra ?? (tile && panel !== 'core' ? null : panel ? panel : selected && !tile ? `thing:${selected}` : null);
  const p = byId(panel);
  const isThing = !!key?.startsWith('thing:');
  // where it stops, for as long as the same thing lies in it
  const [stop, setStop] = useState<{ key: string | null; snap: Snap }>({ key: null, snap: 'closed' });
  const first: Snap = isThing ? 'peek' : key === 'core' || key === 'more' || key === 'apps' ? 'half' : 'full';
  const place = isThing ? 'thing' : key; // the card goes along from folder to folder at the height it has
  useEffect(() => { if (!place) setStop({ key: null, snap: 'closed' }); }, [place]);
  const rests: Snap = !key ? 'closed' : stop.key === place ? stop.snap : first;
  const snap: Snap = typing && rests === 'half' ? 'full' : rests;
  // a run and the terminal have a text field of their own: a second one invites writing into the wrong one
  const own = key === 'terminal' || (key === 'chats' && !!talk && talk.kind !== 'core') || (isThing && thing?.kind === 'agent' && (snap === 'half' || snap === 'full'));

  const close = useCallback(() => {
    if (extra) setExtra(null);
    else if (useAtlas.getState().panel) openPanel(null);
    else useAtlas.setState({ selected: null });
  }, [extra]);
  const onSnap = useCallback((s: Snap) => { if (s === 'closed') close(); else setStop({ key: place, snap: s }); }, [close, place]);

  const asks = useAtlas((s) => isThing && s.attention.some((a) => a.kind === 'permission' && needsYou(a) && `agent:${a.session}` === selected));
  useEffect(() => useTight.setState({ typing, busy: !!key && (key !== 'core' || sideways) && key !== 'attention' && !asks }), [typing, key, asks, sideways]);
  useEffect(() => () => useTight.setState({ typing: false, busy: false }), []);

  // the topmost first
  const back = () => {
    if (menu) return useMapView.setState({ menu: null });
    if (layers) return setLayers(false);
    if (!key) return useTile.getState().asking ? useTile.setState({ asking: false }) : closeArtifact();
    if (leaveTranscript()) return;
    if (key === 'chats' && talk) return useTalk.getState().show(null);
    if (isThing && snap !== 'peek') return onSnap('peek');
    close();
  };
  useBack(menu || layers || !!key || tile, back);

  const start = () => { setExtra('start'); };
  const project = above(thing, 'project');
  const view = useMemo<SheetView | null>(() => {
    if (!key) return null;
    if (key === 'more') return { id: key, label: 'More', title: 'More', stops: ['fit'], body: <More onStart={start} close={() => setExtra(null)} /> };
    if (key === 'start') return { id: key, label: 'New agent', title: project ? `New agent in ${project.name}` : 'New agent', stops: ['full'], body: <div className="pstart"><DispatchForm project={project?.id} context={selected && thing && thing.kind !== 'project' && project && typeof thing.attrs.path === 'string' ? thing.attrs.path : undefined} onDone={() => setExtra(null)} /></div> };
    if (isThing) {
      return {
        id: key, label: thing?.name ?? 'Details', className: 'details',
        // an approval of its own needs more room than half the screen leaves under the card; the lower stop shows it too
        stops: asks ? ['peek', 'full'] : ['peek', 'half', 'full'],
        head: <ThingCard id={selected!} t={thing} asks={asks && snap === 'peek'} onStart={start} onOpen={() => onSnap('full')} onClose={close} />,
        body: ctx.current && (
          <>
            {ctx.list.length > 1 && <div className="ctxtabs" role="tablist">{ctx.list.map((c) => <button key={c.id} role="tab" aria-selected={c === ctx.current} className={cx(c === ctx.current && 'on')} onClick={() => ctx.setTab(c.id)}>{c.title}</button>)}</div>}
            <Mount key={ctx.current.id} panel={ctx.current} slot="sheet" thing={selected!} />
          </>
        ),
      };
    }
    if (!p) return null;
    const title = key === 'context' ? 'Overview' : p.title;
    return {
      id: key, label: title, title: key === 'chats' && talk ? undefined : title, fill: p.wide, stops: ['half', 'full'], className: `p-${p.id}`,
      body: <Mount panel={p} slot="sheet" thing={key === 'context' ? undefined : selected ?? undefined} />,
    };
  }, [key, isThing, thing, selected, ctx.current, ctx.list, p, project?.id, talk, close, onSnap, asks, snap === 'peek']); // eslint-disable-line react-hooks/exhaustive-deps

  // ── the sheet moves: the agents ride on its edge, the map keeps clear of where it will stop ──
  const [seen, setSeen] = useState(0);
  const low = useRef(false);
  const [hides, setHides] = useState(false);
  // sideways the sheet has the map beside it, and the tile leaves a strip beside itself
  const covered = !menu && (sideways ? tile && hides : tile || hides);
  useEffect(() => setCovered(covered), [covered]);
  useEffect(() => () => setCovered(false), []);
  const onMove = useCallback((v: number, target: number) => {
    const el = chips.current;
    if (el) {
      const gone = low.current ? Math.min(1, v / 60) : Math.min(1, Math.max(0, (v - 200) / 70));
      el.style.transform = `translate3d(0,${(-v).toFixed(1)}px,0)`;
      el.style.opacity = String(1 - gone);
      el.style.visibility = gone >= 1 ? 'hidden' : '';
    }
    setSeen(Math.round(target));
    // at rest, and nothing of the map left above it
    setHides(v > 0 && v === target && v >= (root.current?.querySelector<HTMLElement>('.psheet')?.offsetHeight ?? Infinity) - 1);
  }, []);
  // the chosen agent's chip stays in sight as the row changes its order
  const mine = crew.findIndex((m) => following === m.id || selected === m.id);
  useEffect(() => {
    const row = chips.current, el = row?.children[mine] as HTMLElement | undefined;
    if (row && el) row.scrollTo({ left: el.offsetLeft - (row.clientWidth - el.offsetWidth) / 2, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [mine]);
  const [size, setSize] = useState({ foot: 0, top: TOP, h: 0 });
  useLayoutEffect(() => {
    const el = foot.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect(), bar = root.current?.querySelector('.ptop')?.getBoundingClientRect();
      low.current = innerHeight < 700;
      const next = { foot: Math.round(r.height), top: Math.round((bar?.top ?? 6) + (bar?.height ?? 44)) + 4, h: innerHeight };
      root.current?.style.setProperty('--foot', `${next.foot}px`);
      setSize((was) => (was.foot === next.foot && was.top === next.top && was.h === next.h ? was : next));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    addEventListener('resize', measure);
    measure();
    return () => { ro.disconnect(); removeEventListener('resize', measure); };
  }, []);
  useLayoutEffect(() => {
    if (typing) return; // for the moment of writing the map stays as it is
    const { foot: f, top, h } = size;
    if (sideways) {
      // the field alone leaves the map its place above it, an approval on top of it does not
      const box = root.current?.querySelector('.pclip')?.getBoundingClientRect(), rail = root.current?.querySelector('.ptabs')?.getBoundingClientRect();
      const edge = innerWidth - (seen > 0 || f > h * 0.35 ? box?.left ?? innerWidth : rail?.left ?? innerWidth);
      return setInsets({ top, left: 0, right: Math.round(edge), bottom: crew.length ? 56 : 8 });
    }
    const row = crew.length && seen < 200 && !(low.current && seen) ? 52 : 0;
    setInsets({ top, left: 0, right: 0, bottom: Math.min(f + Math.min(seen, (h - f) * 0.55) + row, h - top - 120) });
  }, [size, seen, sideways, crew.length > 0, typing]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── tabs ──
  const core = byId('core');
  const on = key === null || isThing || (key === 'start' && selected) ? 'map' : key === 'core' || key === 'chats' || key === 'attention' ? key : 'more';
  const tab = (id: string) => {
    if (id === 'map') {
      if (extra) setExtra(null);
      if (panel || selected || tile) { if (panel) openPanel(null); else if (tile) closeArtifact(); useAtlas.setState({ selected: null }); } else mapHome();
      return;
    }
    if (id === 'more') return key === 'more' ? setExtra(null) : setExtra('more');
    if (on === id && key === id) {
      // once more on the same tab: all of it, then its beginning
      if (snap !== 'full') setStop({ key: id, snap: 'full' });
      else if (id === 'core') jumpToEnd('core');
      else if (id === 'chats') useTalk.getState().show(null);
      return;
    }
    setExtra(null);
    setStop({ key: id, snap: 'full' });
    openPanel(id);
  };
  const tabs = TABS.map(([id, name]) => [id, name, id === 'map' || id === 'more' ? TAB_ICONS[id] : byId(id)?.icon ?? '', id === 'attention' ? needs : 0] as const);

  const row = crew.length > 0 && !tile && <div ref={chips} className="pchips" role="group" aria-label="Agents at work">{crew.map((m) => <Chip key={m.id} m={m} on={following === m.id || selected === m.id} />)}</div>;

  return (
    <div ref={root} className={cx('atlas-root phone', tile && 'tiled', sideways && 'sideways', key === 'attention' && 'at-needs')} data-over={snap} data-typing={typing || undefined}
      onClick={(e) => { if (extra === 'more' && e.target instanceof HTMLCanvasElement) setExtra(null); }}>
      <AtlasMap />
      <Top working={crew.filter((m) => m.state !== 'waiting').length} menu={layers} setMenu={setLayers} />
      <ArtifactTile />
      <Toasts events={false} />
      <MapMenu />
      {overlayPanels().filter((o) => o.id !== 'core').map((o) => <Mount key={o.id} panel={o} slot="overlay" />)}
      {sideways && row}
      <div className="pclip">
        {!sideways && row}
        <Sheet view={view} snap={snap} onSnap={onSnap} onMove={onMove} />
      </div>
      <div ref={foot} className="pfoot">
        {core && !own && <div className="sheetin"><Mount panel={core} slot="sheet-input" /></div>}
        {own && !typing && <Others />}
        <nav className="ptabs" aria-label="Main">
          {tabs.map(([id, name, icon, n]) => (id === 'core' ? <AtlasTab key={id} name={name} on={on === id} onClick={() => tab(id)} /> :
            <button key={id} type="button" className={cx(on === id && 'on')} aria-current={on === id ? 'page' : undefined} onClick={() => tab(id)}>
              <span><Icon d={icon} size={22} />{n > 0 && <i>{n > 99 ? '99+' : n}</i>}</span>{name}
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}
