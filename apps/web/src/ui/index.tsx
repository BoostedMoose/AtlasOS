// Shared small components in the house style of the approved mock. Panels of every worker may use these.
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import type { MachineStats, Origin, Session, Thing } from '@atlas/protocol';
import { useAtlas } from '../state.ts';
import type { FileKind } from './format.ts';
import './ui.css';

export * from './format.ts';
export * from './actions.ts';

export const cx = (...c: unknown[]) => c.filter((x): x is string => typeof x === 'string' && x !== '').join(' ');

/**
 * Where a panel is rendered: rail = the compact left column on the desktop, side = the side area,
 * sheet = a tab of the phone's bottom sheet, sheet-input = the phone's always-visible input row, overlay = on its own.
 */
export type Slot = 'rail' | 'side' | 'sheet' | 'sheet-input' | 'overlay';
export const SlotContext = createContext<Slot>('side');
export const useSlot = () => useContext(SlotContext);
export const usePhone = () => {
  const s = useSlot();
  return s === 'sheet' || s === 'sheet-input';
};

/** Re-render every `ms` (for ages and clocks). */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** A thing by id, live. */
export const useThing = (id: string | null | undefined): Thing | undefined => useAtlas((s) => (id ? s.things[id] : undefined));

/** All things of one kind, sorted by name. */
export function useKind(kind: string): Thing[] {
  const things = useAtlas((s) => s.things);
  return useMemo(() => Object.values(things).filter((t) => t.kind === kind).sort((a, b) => a.name.localeCompare(b.name)), [things, kind]);
}

/** The machine a thing lives on (walks up the parents). */
export function machineOf(thing: Thing | undefined, things: Record<string, Thing>): Thing | undefined {
  let t = thing;
  for (let i = 0; t && i < 8; i++) {
    if (t.kind === 'machine') return t;
    t = t.parent ? things[t.parent] : undefined;
  }
  return undefined;
}

/** stats are keyed by the machine's id with or without the "machine:" prefix */
export const bareMachine = (id: string) => id.replace(/^machine:/, '');
export function statsFor(stats: Record<string, MachineStats>, machineId: string | undefined): MachineStats | undefined {
  if (!machineId) return undefined;
  return stats[machineId] ?? stats[bareMachine(machineId)] ?? stats[`machine:${bareMachine(machineId)}`];
}

/** a session's display name: the one it was given ("Agent Smith"), its id when that is a readable slug, else its title */
export function sessionName(s: Session): string {
  if (s.task) return s.title;
  const opaque = s.id.length > 24 || /^[a-z]{1,4}-[0-9a-f]{8}-/i.test(s.id);
  return opaque ? (s.title || s.id.slice(0, 11)) : s.id;
}

export const attr =<T = string>(t: Thing | undefined, key: string): T | undefined => (t?.attrs?.[key] ?? undefined) as T | undefined;

// ── buttons ──

type BtnProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  kind?: 'pri' | 'ghost' | 'warn' | 'plain' | 'danger';
  sm?: boolean;
  /** a returned promise shows the button busy until it settles */
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => unknown;
};

export function Btn({ kind = 'plain', sm, onClick, className, disabled, children, ...rest }: BtnProps) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx('btn', kind !== 'plain' && kind, sm && 'sm', className)}
      onClick={(e) => {
        const r = onClick?.(e);
        if (r && typeof (r as Promise<unknown>).then === 'function') {
          setBusy(true);
          (r as Promise<unknown>).catch(() => undefined).finally(() => setBusy(false));
        }
      }}
    >
      {children}
    </button>
  );
}

// ── small marks ──

export type Tone = 'ok' | 'warn' | 'bad' | 'idle' | 'teal';

/** state of a thing or session as a dot colour */
export function toneOf(state: string | undefined | null): Tone {
  switch (state) {
    case 'running': case 'ok': case 'up': case 'active': return 'ok';
    case 'waiting': case 'starting': case 'stopping': case 'warn': case 'pending': return 'warn';
    case 'bad': case 'failed': case 'down': case 'offline': return 'bad';
    case 'thinking': return 'teal';
    default: return 'idle';
  }
}

export const Dot = ({ tone = 'ok', title }: { tone?: Tone; title?: string }) => <span className={cx('dot', tone !== 'ok' && tone)} title={title} />;

export const Kind = ({ tone, children, title }: { tone?: 'warn' | 'teal' | 'ok' | 'bad'; children: ReactNode; title?: string }) => (
  <span className={cx('kind', tone)} title={title}>{children}</span>
);

export const Pill = ({ state }: { state: string }) => <span className={cx('pill', state)}>{state.toUpperCase()}</span>;

export const Og = ({ origin }: { origin: Origin | string }) => <span className={cx('og', origin)}>{origin}</span>;

export const Badge = ({ n, warn }: { n: number | string; warn?: boolean }) => <span className={cx('badge', warn && 'warn')}>{n}</span>;

/** section header: small caps label with an optional right side */
export const Sec = ({ label, right, first }: { label: ReactNode; right?: ReactNode; first?: boolean }) => (
  <div className={cx('sec', first && 'first')}>
    <span className="cap">{label}</span>
    {right != null && <span className="r">{right}</span>}
  </div>
);

/** gauge row: name, value, bar, small line below */
export function Gauge({ name, value, pct, sub, tone, title }: { name: ReactNode; value: ReactNode; pct: number | null; sub?: ReactNode; tone?: 'teal' | 'auto'; title?: string }) {
  const p = pct ?? 0;
  const t = tone === 'teal' ? 'teal' : p >= 95 ? 'bad' : p >= 80 ? 'warn' : '';
  return (
    <div className="lim" title={title}>
      <span className="n">{name}</span>
      <span className={cx('v', t === 'teal' ? 'tt' : t)}>{value}</span>
      <div className="bar"><i className={t} style={{ width: `${Math.max(0, Math.min(100, p))}%` }} /></div>
      {sub != null && <span className="s">{sub}</span>}
    </div>
  );
}

/** What to do when there is nothing: always says the next step. */
export const Empty = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="empty">
    <div>{children}</div>
    {action && <div className="acts">{action}</div>}
  </div>
);

/** A confirmation step before anything that changes the disk or cannot be undone. */
export function Confirm({ text, label, onCancel, onGo, children }: { text: ReactNode; label: string; onCancel: () => void; onGo: () => unknown; children?: ReactNode }) {
  return (
    <div className="cfm" role="alertdialog">
      <span>{text}</span>
      {children}
      <div className="acts">
        <Btn kind="ghost" sm onClick={onCancel}>Cancel</Btn>
        <Btn kind="warn" sm onClick={onGo}>{label}</Btn>
      </div>
    </div>
  );
}

export const FileIcon = ({ kind }: { kind: FileKind | 'par' | 'proj' | 'app' }) => <span className={cx('fi', kind)} aria-hidden="true" />;

export function Icon({ d, size = 16, stroke = true }: { d: string; size?: number; stroke?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} fill={stroke ? 'none' : 'currentColor'} stroke={stroke ? 'currentColor' : 'none'} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export const CoreMark = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" />
    <circle cx="6" cy="6" r="1.8" fill="currentColor" />
  </svg>
);

export const Chevron = ({ dir = 'down' }: { dir?: 'down' | 'up' | 'left' | 'right' }) => {
  const d = { down: 'M3 5l3 3 3-3', up: 'M3 8l3-3 3 3', left: 'M7.5 2 3.5 6l4 4', right: 'M4.5 2l4 4-4 4' }[dir];
  return <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>;
};

export const CloseIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.4" /></svg>
);

/** Markdown from agents and Atlas: rendered with marked, cleaned with DOMPurify. */
export function Md({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text ?? '', { async: false, gfm: true, breaks: true }) as string), [text]);
  // each block of code gets a copy button; the button is ours, added after the cleaning
  const withCopy = useMemo(() => html.replaceAll('<pre>', '<div class="codeb"><button type="button" class="cpy">Copy</button><pre>').replaceAll('</pre>', '</pre></div>'), [html]);
  const click = (e: React.MouseEvent) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('.cpy');
    if (!b) return;
    void copyText(b.nextElementSibling?.textContent ?? '').then((ok) => {
      b.textContent = ok ? 'Copied' : 'Not copied';
      setTimeout(() => { b.textContent = 'Copy'; }, 1500);
    });
  };
  return <div className={cx('md', className)} onClick={click} dangerouslySetInnerHTML={{ __html: withCopy }} />;
}

/** Browsers offer the clipboard only on secure pages; over plain http in the home network the old way still works. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const t = document.createElement('textarea');
    t.value = text;
    t.style.cssText = 'position:fixed;opacity:0';
    document.body.append(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  }
}

/** Text with `backtick` spans shown as inline code (commands and paths in attention items). */
export function CodeText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return <>{parts.map((p, i) => (p.startsWith('`') && p.endsWith('`') && p.length > 2 ? <code key={i}>{p.slice(1, -1)}</code> : <span key={i}>{p}</span>))}</>;
}

/** Glass panel with a header, as in the mock's columns. */
export function Panel({ title, right, badge, children, className, onClose, id, bodyClass }: {
  title: ReactNode; right?: ReactNode; badge?: ReactNode; children: ReactNode; className?: string; onClose?: () => void; id?: string; bodyClass?: string;
}) {
  return (
    <section className={cx('panel', className)} id={id} aria-label={typeof title === 'string' ? title : undefined}>
      <div className="ph">
        <span className="cap">{title}</span>
        {badge}
        {right != null && <span className="r">{right}</span>}
        {onClose && <button className="ib x" onClick={onClose} aria-label="Close"><CloseIcon /></button>}
      </div>
      <div className={cx('pbody', bodyClass)}>{children}</div>
    </section>
  );
}

/** A labelled key/value grid of facts. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (!shown.length) return null;
  return (
    <div className="fmeta">
      {shown.map(([k, v]) => (
        <div key={k}><span className="cap">{k}</span><span title={typeof v === 'string' ? v : undefined}>{v}</span></div>
      ))}
    </div>
  );
}

/** Four numbers in a row, as at the top of a project. */
export function Stats({ items }: { items: [string, ReactNode, string?][] }) {
  return (
    <div className="stats">
      {items.slice(0, 4).map(([k, v, tone]) => (
        <div key={k}><span className={cx('v', tone)}>{v}</span><span className="cap">{k}</span></div>
      ))}
    </div>
  );
}
