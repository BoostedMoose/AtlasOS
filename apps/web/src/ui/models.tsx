// Which model answers: the list every provider offers, the picker in the composer of every conversation, and a plain
// field for forms. The list is asked for anew when a picker opens: a local model server may have come up since.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import type { ModelChoice as Offered, ProviderModels } from '@atlas/protocol';
import { act, useAtlas } from '../state.ts';
import { message } from './actions.ts';
import { Chevron, cx } from './index.tsx';
import { PROVIDER_NAMES, ProviderMark } from './marks.tsx';
import { modelFileName } from './talk.ts';

/** A model of the list; of one that is not in it only the name is known. */
export type ModelInfo = Pick<Offered, 'id' | 'name'> & Partial<Offered>;
/** what the owner chose */
export interface ModelChoice { provider: string; model?: string }

const useStore = create<{ list: ProviderModels[] | null; error: string | null }>(() => ({ list: null, error: null }));

const load = () => act<ProviderModels[]>('chat.models')
  .then((list) => useStore.setState({ list: Array.isArray(list) ? list : [], error: null }))
  .catch((e) => useStore.setState({ error: message(e) }));

let asked = false;
export function useModels() {
  const online = useAtlas((s) => s.connection === 'online');
  useEffect(() => {
    if (!online || asked) return;
    asked = true;
    void load().finally(() => { asked = false; });
  }, [online]);
  return useStore();
}

/** The model a choice means: the named one, else the provider's default. */
export function modelOf(list: ProviderModels[] | null, c: ModelChoice): ModelInfo | undefined {
  const p = list?.find((x) => x.provider === c.provider);
  const id = c.model || p?.default;
  return p?.models.find((m) => m.id === id) ?? (id ? { id, name: modelFileName(id) } : undefined);
}

/** "Opus 5.5", or the provider's name while its default is not known. */
export const modelLabel = (list: ProviderModels[] | null, c: ModelChoice) => modelOf(list, c)?.name ?? PROVIDER_NAMES[c.provider] ?? c.provider;

/** Why this model has no web in a chat right now; undefined: it has. */
export const webOff = (list: ProviderModels[] | null, c: ModelChoice) => {
  const w = list?.find((p) => p.provider === c.provider)?.web;
  return w && !w.ok ? w.reason ?? 'Not available right now.' : undefined;
};

export interface PickerProps {
  value: ModelChoice;
  onPick: (c: ModelChoice) => void;
  /** providers offered; all by default */
  providers?: string[];
  /** a run stays with its provider: the others are offered as a new run that takes over */
  stayWith?: string;
  /** why another provider cannot take over right now */
  blocked?: string;
  /** providers that answer with the model they have loaded; it is not chosen here */
  loadedOnly?: string[];
  /** the switch for reasoning, where this conversation has one */
  think?: { on: boolean; set: (on: boolean) => void };
  /** the switch for searching the web, where this conversation has one */
  web?: { on: boolean; set: (on: boolean) => void };
  /** how hard it works, where the provider lets one choose; empty: its default */
  effort?: { value?: string; levels: string[]; set: (effort: string) => void };
  /** a picture is attached: say which models cannot see it */
  needsImages?: boolean;
  /** opens on this button instead of one that names the model */
  children?: ReactNode;
  label?: string;
}

export function ModelPicker({ value, onPick, providers, stayWith, blocked, loadedOnly, think, web, effort, needsImages, children, label = 'Model' }: PickerProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { list } = useModels();
  const reasoning = !!think?.on, online = !!web?.on && !webOff(list, value);
  const close = (refocus = true) => { setOpen(false); if (refocus) button.current?.focus(); };
  return (
    <>
      <button ref={button} type="button" className={children ? 'mact' : 'mpick'} aria-haspopup="dialog" aria-expanded={open} title={label} aria-label={children ? label : undefined}
        onClick={() => { if (!open) void load(); setOpen(!open); }}>
        {children ?? <><ProviderMark provider={value.provider} /><span className="mn">{modelLabel(list, value)}</span>{(reasoning || online || effort?.value) && <span className="mt2">{reasoning && <span>reasoning</span>}{online && <span>web</span>}{effort?.value && <span>{effort.value}</span>}</span>}<Chevron /></>}
      </button>
      {open && button.current && createPortal(
        <Menu anchor={button.current} value={value} providers={providers} stayWith={stayWith} blocked={blocked} loadedOnly={loadedOnly} think={think} web={web} effort={effort} needsImages={needsImages} label={label} close={close} onPick={(c) => { close(); onPick(c); }} />,
        button.current.closest('.atlas-root') ?? document.body,
      )}
    </>
  );
}

/** A menu at a button: beside it where there is more room, on the phone a sheet from the bottom. `fit`: its content changed. */
export function Popover({ anchor, label, close, fit, children }: { anchor: HTMLElement; label: string; close: (refocus?: boolean) => void; fit?: unknown; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<React.CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (matchMedia('(max-width: 760px)').matches) return setAt({}); // a sheet from the bottom, see ui.css
    const a = anchor.getBoundingClientRect();
    const above = a.top - 16, below = innerHeight - a.bottom - 16;
    const up = above > below;
    setAt({
      left: Math.max(8, Math.min(a.left, innerWidth - el.offsetWidth - 8)), maxHeight: Math.min(520, up ? above : below),
      ...(up ? { bottom: innerHeight - a.top + 6 } : { top: a.bottom + 6 }),
    });
  }, [anchor, fit]);
  const shown = at.visibility !== 'hidden';
  useEffect(() => { if (shown) (box.current?.querySelector<HTMLElement>('.mi.on') ?? box.current)?.focus(); }, [shown]);
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...box.current!.querySelectorAll<HTMLElement>('button:not([disabled])')];
    const i = all.indexOf(document.activeElement as HTMLElement);
    all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
  };
  return (
    <>
      <div className="mscrim" onClick={() => close(false)} />
      <div ref={box} className="mmenu" role="dialog" aria-label={label} style={at} tabIndex={-1} onKeyDown={keys}>{children}</div>
    </>
  );
}

function Menu({ anchor, value, onPick, providers, stayWith, blocked, loadedOnly, think, web, effort, needsImages, label = 'Model', close }: PickerProps & { anchor: HTMLElement; close: (refocus?: boolean) => void }) {
  const { list, error } = useStore();
  const current = modelOf(list, value);
  const noWeb = webOff(list, value);
  const groups = (list ?? []).filter((p) => !providers || providers.includes(p.provider)).sort((a, b) => Number(b.provider === stayWith) - Number(a.provider === stayWith));
  return (
      <Popover anchor={anchor} label={label} close={close} fit={list}>
        {!list && <div className="mg">{error ?? 'Asking the providers…'}</div>}
        {groups.map((p, i) => {
          const other = !!stayWith && p.provider !== stayWith;
          const name = PROVIDER_NAMES[p.provider] ?? p.provider;
          const usable = loadedOnly?.includes(p.provider) && p.default ? p.models.filter((m) => m.id === p.default) : p.models;
          const models: ModelInfo[] = usable.length ? usable : [{ id: '', name: 'Default model' }];
          return (
            <div key={p.provider} role="group" aria-label={name}>
              {other && !groups.slice(0, i).some((q) => q.provider !== stayWith) && <div className="mnote">Another provider continues in a new run, linked to this one. What you have typed goes along.{blocked ? ` ${blocked}` : ''}</div>}
              <div className="mg"><ProviderMark provider={p.provider} /><span className="cap">{other ? `Continue with ${name}` : name}</span></div>
              {!p.ok && <div className="mwhy">{p.reason ?? 'Not available right now.'}</div>}
              {models.map((m) => {
                const on = p.provider === value.provider && (m.id === current?.id || (!current && !m.id));
                return (
                  <button key={m.id} type="button" className={cx('mi', on && 'on')} disabled={!p.ok || (other && !!blocked)} aria-pressed={on} onClick={() => onPick({ provider: p.provider, model: m.id || undefined })}>
                    <span className="n">{m.name}{m.id && m.id === p.default && <small>default</small>}</span>
                    {(m.note || (needsImages && m.images === false)) && <span className="d">{needsImages && m.images === false ? <span className="warn">cannot see the attached picture</span> : m.note}</span>}
                    {on && <svg className="ck" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.5 5 9l5-6" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>}
                  </button>
                );
              })}
              {effort && i === 0 && (
                <div className="meffort">
                  <span className="n">Effort</span><span className="d">How hard it works. It applies from the next step or turn.</span>
                  <div className="seg" role="radiogroup" aria-label="Effort">
                    {['', ...effort.levels].map((e) => <button type="button" key={e} role="radio" aria-checked={(effort.value ?? '') === e} className={cx((effort.value ?? '') === e && 'on')} onClick={() => effort.set(e)}>{e || 'default'}</button>)}
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {think && (
          <button type="button" className="mthink" role="switch" aria-checked={think.on} disabled={current?.think === false} onClick={() => think.set(!think.on)}>
            <span><span className="n">Reasoning</span><span className="d">{current?.think === false ? 'This model has none to show.' : 'Think first, then answer. Slower, and you can read along.'}</span></span>
            <i className={cx('sw', think.on && current?.think !== false && 'on')} />
          </button>
        )}
        {web && (
          <button type="button" className="mthink" role="switch" aria-checked={web.on && !noWeb} disabled={!!noWeb} onClick={() => web.set(!web.on)}>
            <span><span className="n">Web</span><span className="d">{noWeb ?? 'Search and read public pages when a question needs it. You see what it looked up.'}</span></span>
            <i className={cx('sw', web.on && !noWeb && 'on')} />
          </button>
        )}
      </Popover>
  );
}

/** The chosen model cannot see the attached picture: say so, and offer those that can. */
export function ImageHint({ value, onPick, providers, stayWith }: PickerProps) {
  const { list } = useModels();
  if (modelOf(list, value)?.images !== false) return null;
  const able = (list ?? []).filter((p) => p.ok && (!providers || providers.includes(p.provider)) && (!stayWith || p.provider === stayWith)).flatMap((p) => p.models.filter((m) => m.images).map((m) => ({ p: p.provider, m })));
  return (
    <div className="imghint" role="status">
      <span>{modelLabel(list, value)} cannot see pictures.{able.length ? ' Use:' : ' No other model for this conversation can right now.'}</span>
      {able.slice(0, 3).map(({ p, m }) => <button key={p + m.id} type="button" className="btn sm" onClick={() => onPick({ provider: p, model: m.id })}>{m.name}</button>)}
    </div>
  );
}

const OTHER = '\u0000other';

/** For forms. Empty value: the provider's default. A model that is not listed can be typed. */
export function ModelField({ provider, value, onChange }: { provider: string; value: string; onChange: (model: string) => void }) {
  const { list } = useModels();
  const models = list?.find((p) => p.provider === provider)?.models ?? [];
  const [typing, setTyping] = useState(false);
  useEffect(() => setTyping(false), [provider]);
  const free = typing || !models.length || (value !== '' && !models.some((m) => m.id === value));
  return (
    <div className="field">
      <span className="cap">Model</span>
      {models.length > 0 && (
        <select className="inp" aria-label="Model" value={free ? OTHER : value} onChange={(e) => { const v = e.target.value; setTyping(v === OTHER); onChange(v === OTHER ? '' : v); }}>
          <option value="">Default</option>
          {models.map((m) => <option key={m.id} value={m.id}>{m.name}{m.note ? ` · ${m.note}` : ''}</option>)}
          <option value={OTHER}>Other…</option>
        </select>
      )}
      {free && <input className="inp" aria-label="Model name" value={value} onChange={(e) => onChange(e.target.value)} placeholder="Model name; empty uses the default" autoCapitalize="off" autoCorrect="off" spellCheck={false} />}
    </div>
  );
}
