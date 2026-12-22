// Top bar: brand, zoom path, dock, vitals and clock (desktop); brand, place and clock (phone).
import { useMemo } from 'react';
import type { LimitGauge, Provider, Thing } from '@atlas/protocol';
import { needsYou } from '@atlas/protocol';
import { useAtlas } from '../state.ts';
import { baseName, Chevron, cx, go, hms, openPanel, useNow } from '../ui/index.tsx';
import { useTalk } from '../ui/talk.ts';
import { openSettings } from '../panels/settings/nav.ts';
import { byId, dockPanels } from './registry.ts';
import { useMapView } from './mapview.ts';
import { closeArtifact, useTile } from '../artifact/store.ts';
import { thingOf, useThing } from './overlay.ts';

const LIVE = new Set(['running', 'starting', 'waiting']);

export const Brand = () => (
  <div className="brand">
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      <rect x="2.5" y="6.5" width="17" height="9" rx="2" fill="none" stroke="var(--color-teal)" transform="skewX(-14) translate(2 0)" />
      <circle cx="11" cy="11" r="2" fill="var(--color-text)" />
      <path d="M11 2v4M11 16v4" stroke="var(--color-teal)" strokeWidth="1" opacity=".6" />
    </svg>
    <b>AtlasOS</b>
  </div>
);

/**
 * ancestors of the selection, outermost first: the map's trail (machine › place › project › area › folders › file,
 * with the folders it listed itself); without a map, the store's parents, machines left out unless selected
 */
export function useTrail(): Pick<Thing, 'id' | 'name' | 'kind'>[] {
  const selected = useAtlas((s) => s.selected);
  const things = useAtlas((s) => s.things);
  const map = useMapView((s) => s.trail);
  return useMemo(() => {
    if (selected && map?.length && map[map.length - 1].id === selected) return map;
    const out: Thing[] = [];
    let t = selected ? things[selected] : undefined;
    for (let i = 0; t && i < 10; i++) {
      if (t.kind !== 'machine' || t.id === selected) out.unshift(t);
      t = t.parent ? things[t.parent] : undefined;
    }
    return out;
  }, [selected, things, map]);
}

export function goOut() {
  const s = useAtlas.getState();
  if (useTile.getState().asking) return useTile.setState({ asking: false });
  if (useTile.getState().current) return closeArtifact();
  if (s.panel) return openPanel(null);
  // folders and files the map listed itself are not in the store
  const t = thingOf(s.selected);
  if (!s.selected) return;
  let parent = thingOf(t?.parent);
  if (parent?.kind === 'machine' && t?.kind !== 'drive') parent = undefined;
  go(parent?.id ?? null);
}

export const BackButton = ({ onClick = goOut }: { onClick?: () => void }) => (
  <button className="back" onClick={onClick} aria-label="Zoom out one level"><Chevron dir="left" /><span>Out</span></button>
);

export function Crumbs() {
  const map = useTrail();
  // what lies in the artifact tile need not be what is selected on the map
  const tile = useTile((s) => s.current);
  const here = useThing(map.at(-1)?.id)?.attrs.path;
  const trail = !tile || (tile.kind === 'file' && tile.path === here) ? map : [{ id: '', name: tile.kind === 'file' ? baseName(tile.path) : tile.kind === 'sheet' ? tile.sheet.title : tile.title, kind: 'file' }];
  return (
    <nav className="crumbs" aria-label="Map zoom path">
      <button className={cx(!trail.length && 'cur')} onClick={() => go(null)}>Map</button>
      {trail.map((t, i) => (
        <span key={t.id} style={{ display: 'contents' }}>
          <span className="sep">/</span>
          <button className={cx(i === trail.length - 1 && 'cur')} onClick={() => t.id && go(t.id)} title={t.name}>{t.name}</button>
        </span>
      ))}
    </nav>
  );
}

export function Dock() {
  useAtlas((s) => s); // badges read the store; any change may change them
  const tile = useTile((s) => !!s.current);
  const panel = tile ? null : useAtlas.getState().panel; // under the tile no panel is to be seen
  const list = dockPanels();
  if (!list.length) return null;
  return (
    <nav className="dock" aria-label="Panels">
      {list.map((p) => {
        const n = p.badge?.() ?? 0;
        return (
          <button key={p.id} className={cx(panel === p.id && 'on')} onClick={() => openPanel(panel === p.id ? null : p.id)} title={p.title} aria-pressed={panel === p.id}>
            {p.icon ? <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d={p.icon} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg> : <span>{p.title.slice(0, 1)}</span>}
            <span className={cx('lbl', p.main && 'always')}>{p.title}</span>
            {n > 0 && <span className={cx('bd', p.id !== 'attention' && 'n')}>{n > 99 ? '99+' : n}</span>}
          </button>
        );
      })}
    </nav>
  );
}

const WINDOWS = ['5h', 'week', 'month'];
/** The limit of a provider that the bar shows: the shortest window it reports. Not every plan has a 5 hour window. */
export function mainLimit(limits: LimitGauge[], provider: Provider): LimitGauge | undefined {
  const known = limits.filter((l) => l.provider === provider && l.usedPct != null && WINDOWS.includes(l.window));
  return known.sort((a, b) => WINDOWS.indexOf(a.window) - WINDOWS.indexOf(b.window))[0];
}

export function useVitals() {
  const sessions = useAtlas((s) => s.sessions);
  const attention = useAtlas((s) => s.attention.filter((a) => needsYou(a)).length);
  const things = useAtlas((s) => s.things);
  const limits = useAtlas((s) => s.limits);
  const stats = useAtlas((s) => s.stats);
  return useMemo(() => {
    const live = Object.values(sessions).filter((x) => LIVE.has(x.state));
    const apps = Object.values(things).filter((t) => t.kind === 'app');
    const up = apps.filter((a) => a.state === 'running').length;
    const lim = (p: string, w: string) => limits.find((l) => l.provider === p && l.window === w)?.usedPct ?? null;
    const codex = mainLimit(limits, 'codex');
    const gpuStats = Object.values(stats).find((x) => x.gpu);
    const others = Object.values(stats).filter((x) => x !== gpuStats);
    return {
      running: live.filter((x) => x.state !== 'waiting').length, live: live.length, attention, up, apps: apps.length,
      c5: lim('claude', '5h'), codex: { pct: codex?.usedPct ?? null, window: codex?.window ?? '5h' },
      gpu: gpuStats?.gpu ? { pct: gpuStats.gpu.utilPct, name: shortGpu(gpuStats.gpu.name) } : null,
      others: others.map((o) => ({ id: o.machine, pct: o.cpuPct, name: things[`machine:${o.machine.replace(/^machine:/, '')}`]?.name ?? o.machine.replace(/^machine:/, '') })),
    };
  }, [sessions, attention, things, limits, stats]);
}

const shortGpu = (n: string) => n.replace(/^NVIDIA\s+(GeForce\s+)?/i, '').replace(/\s*SUPER$/i, ' S').replace(/^RTX\s*/i, 'RTX ');
const tone = (v: number | null) => (v == null ? '' : v >= 95 ? 'bad' : v >= 80 ? 'warn' : '');

export function Vitals() {
  const v = useVitals();
  const has = (id: string) => !!byId(id);
  const Vital = ({ value, label, cls, onClick, extra }: { value: string; label: string; cls?: string; onClick?: () => void; extra?: string }) =>
    onClick ? (
      <button className={cx('vital', extra)} onClick={onClick}><span className={cx('v', cls)}>{value}</span><span className="cap">{label}</span></button>
    ) : (
      <div className={cx('vital', extra)}><span className={cx('v', cls)}>{value}</span><span className="cap">{label}</span></div>
    );
  return (
    <div className="vitals">
      <Vital value={String(v.running)} label="agents running" onClick={() => { useTalk.getState().show(null); useTalk.setState({ filter: 'agents' }); openPanel('chats'); }} />
      <Vital value={String(v.attention)} label="need you" cls={v.attention ? 'warn' : ''} onClick={has('attention') ? () => openPanel('attention') : undefined} />
      <Vital value={`${v.up}/${v.apps}`} label="apps up" onClick={has('apps') ? () => openPanel('apps') : undefined} extra="opt2" />
      <span className="vsep opt2" />
      <Vital value={v.c5 == null ? '–' : `${Math.round(v.c5)}%`} label="Claude 5h" cls={tone(v.c5)} />
      <Vital value={v.codex.pct == null ? '–' : `${Math.round(v.codex.pct)}%`} label={`Codex ${v.codex.window}`} cls={tone(v.codex.pct)} />
      {(v.gpu || v.others.length > 0) && <span className="vsep opt" />}
      {v.gpu && <Vital value={`${Math.round(v.gpu.pct)}%`} label={v.gpu.name} extra="opt" />}
      {v.others.slice(0, 2).map((o) => <Vital key={o.id} value={`${Math.round(o.pct)}%`} label={o.name} extra="opt" />)}
    </div>
  );
}

export function Clock({ className }: { className?: string }) {
  const now = useNow(1000);
  return <div className={cx('clock', className)}>{hms(now)}</div>;
}

export function TopBar() {
  const selected = useAtlas((s) => s.selected);
  const panel = useAtlas((s) => s.panel);
  const tile = useTile((s) => !!s.current);
  return (
    <header className="top" data-inset="top">
      <Brand />
      {(selected || panel || tile) && <BackButton />}
      <Crumbs />
      {byId('settings') && (
        <button className="tbtn" onClick={() => openSettings('places', 'add')} aria-label="Add a folder">
          <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.4" /></svg>Add folder
        </button>
      )}
      <Dock />
      <Vitals />
      <Clock />
    </header>
  );
}
