// The bar at the top of the desktop: where one is on the map, the limits, and the way to every panel.
import type { LimitGauge, Provider } from '@atlas/protocol';
import { useAtlas } from '../state.ts';
import { Chevron, cx, Icon, openPanel, useNow } from '../ui/index.tsx';
import { PROVIDER_NAMES } from '../ui/marks.tsx';
import type { PanelDef } from '../panels.ts';
import { byId, dockPanels } from './registry.ts';
import { useTile } from '../artifact/store.ts';
import { Mount, Pop } from './common.tsx';
import { MapTrail } from './MapTrail.tsx';
import { goHome } from './nav.ts';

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

/** panels that open as a small window at their button first; the whole panel is one step further */
const SMALL: Record<string, string> = { apps: 'Details and logs', status: 'Drives and details' };

function SmallPanel({ panel, close }: { panel: PanelDef; close: () => void }) {
  return (
    <>
      <Mount panel={panel} slot="rail" />
      <button type="button" className="popall" onClick={() => { close(); openPanel(panel.id); }}>{SMALL[panel.id]}<Chevron dir="right" /></button>
    </>
  );
}

const OVERVIEW = 'M4 5h7v6H4zM4 14h7v5H4zM14 5h6M14 9h6M14 15h6M14 19h6';

export function Dock() {
  useAtlas((s) => s); // badges read the store; any change may change them
  const tile = useTile((s) => !!s.current);
  const panel = tile ? null : useAtlas.getState().panel; // under the tile no panel is to be seen
  const entry = (id: string, title: string, icon: string | undefined, n = 0, always = false) => (
    <button key={id} className={cx(panel === id && 'on')} onClick={() => openPanel(panel === id ? null : id)} title={title} aria-label={title} aria-pressed={panel === id}>
      {icon ? <Icon d={icon} /> : <span>{title.slice(0, 1)}</span>}
      {always && <span className="lbl">{title}</span>}
      {n > 0 && <span className={cx('bd', id !== 'attention' && 'n')}>{n > 99 ? '99+' : n}</span>}
    </button>
  );
  return (
    <nav className="dock" aria-label="Panels">
      {entry('context', 'Overview', OVERVIEW)}
      {dockPanels().filter((p) => p.id !== 'status').map((p) => (SMALL[p.id]
        ? <Pop key={p.id} label={p.title} className={cx(panel === p.id && 'cur')} button={() => <Icon d={p.icon ?? ''} />}>{(close) => <SmallPanel panel={p} close={close} />}</Pop>
        : entry(p.id, p.title, p.icon, p.badge?.() ?? 0, p.main)))}
    </nav>
  );
}

const WINDOWS = ['5h', 'week', 'month'];
/** The limit of a provider that is shown first: the shortest window it reports. Not every plan has a 5 hour window. */
export function mainLimit(limits: LimitGauge[], provider: Provider): LimitGauge | undefined {
  const known = limits.filter((l) => l.provider === provider && l.usedPct != null && WINDOWS.includes(l.window));
  return known.sort((a, b) => WINDOWS.indexOf(a.window) - WINDOWS.indexOf(b.window))[0];
}

/** How much of the subscriptions is used, in a glance; the window under it has the rest, and the machines. */
function Limits() {
  const limits = useAtlas((s) => s.limits);
  const panel = byId('status');
  if (!panel) return null;
  const shown = ['claude', 'codex'].map((p) => mainLimit(limits, p)).filter((l) => !!l);
  return (
    <Pop className="limits" label="Limits and machines" button={() => (shown.length ? shown.map((l) => {
      const pct = Math.round(l.usedPct!);
      return <span key={l.provider} className={cx('lg', pct >= 95 ? 'bad' : pct >= 80 && 'high')}><span>{PROVIDER_NAMES[l.provider] ?? l.provider}</span><i><b style={{ width: `${Math.min(100, pct)}%` }} /></i><em>{pct}%</em></span>;
    }) : <Icon d={panel.icon ?? ''} />)}>
      {(close) => <SmallPanel panel={panel} close={close} />}
    </Pop>
  );
}

/** what the phone says in a word beside a panel's name */
export function useVitals() {
  const sessions = useAtlas((s) => s.sessions);
  const things = useAtlas((s) => s.things);
  const limits = useAtlas((s) => s.limits);
  const apps = Object.values(things).filter((t) => t.kind === 'app');
  return {
    live: Object.values(sessions).filter((x) => LIVE.has(x.state)).length,
    up: apps.filter((a) => a.state === 'running').length, apps: apps.length,
    c5: limits.find((l) => l.provider === 'claude' && l.window === '5h')?.usedPct ?? null,
  };
}

function Clock() {
  const now = useNow(1000);
  return <div className="clock">{new Date(now).toTimeString().slice(0, 5)}</div>;
}

export function TopBar() {
  return (
    <header className="top" data-inset="top">
      <button type="button" className="homeb" onClick={goHome} aria-label="AtlasOS: whole environment" title="Whole environment"><Brand /></button>
      <MapTrail />
      <Limits />
      <Dock />
      <Clock />
    </header>
  );
}
