// Form parts for Settings: one look for every page. Colours, type and radii come from tokens.css only.
import { createContext, useContext, useId, useState } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { NONE, useSettings } from './model.ts';
import type { FieldState, Run, SaveState } from './model.ts';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

const control = 'w-full h-9 rounded-[10px] border border-line-2 bg-ground px-3 text-[13px] text-text placeholder:text-muted '
  + 'focus:border-teal focus:outline-none disabled:opacity-50 pointer-coarse:h-11 pointer-coarse:text-base';

// ── page frame ──

export function Page({ title, intro, children, right }: { title: string; intro?: ReactNode; children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 pb-6">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-[20px] font-semibold leading-tight tracking-[-0.01em]">{title}</h2>
          {intro && <p className="mt-1 mb-0 text-[13px] leading-snug text-muted">{intro}</p>}
        </div>
        {right}
      </div>
      <Problems />
      {children}
    </div>
  );
}

/** Problems the server found in the settings, in its own words. */
export function Problems() {
  const problems = useSettings((s) => s.data?.problems ?? NONE);
  const error = useSettings((s) => s.error);
  if (!problems.length && !error) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {error && <Note level="bad">The settings could not be loaded: {error}</Note>}
      {problems.map((p) => <Note key={p} level="warn">{p}</Note>)}
    </div>
  );
}

export function Note({ level = 'info', children }: { level?: 'info' | 'ok' | 'warn' | 'bad'; children: ReactNode }) {
  const bar = { info: 'bg-line-2', ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad' }[level];
  return (
    <div className="relative rounded-[10px] border border-line bg-ground-2 py-2 pr-3 pl-4 text-[13px] leading-snug text-text-2">
      <span className={cx('absolute top-2 bottom-2 left-0 w-[2px] rounded-full', bar)} />
      {children}
    </div>
  );
}

/** `anchor` names the card for the settings search, which scrolls to it and marks it. */
export function Card({ title, right, children, className, anchor }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; anchor?: string }) {
  return (
    <section data-card={anchor} className={cx('rounded-[12px] border border-line bg-ground-2 p-3 transition-shadow data-[found]:border-teal data-[found]:ring-2 data-[found]:ring-teal/40', className)}>
      {(title || right) && (
        <div className="mb-2.5 flex min-h-6 items-center gap-2">
          {title && <span className="label">{title}</span>}
          {right && <span className="ml-auto flex items-center gap-2">{right}</span>}
        </div>
      )}
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

// ── buttons ──

type BtnKind = 'default' | 'pri' | 'ghost' | 'danger';
export function Button({ kind = 'default', small, busy, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: BtnKind; small?: boolean; busy?: boolean }) {
  const look = {
    default: 'border-line-2 bg-card-2 text-text hover:bg-card-3',
    pri: 'border-teal-fill bg-teal-fill text-text hover:brightness-110',
    ghost: 'border-line bg-transparent text-text-2 hover:border-line-2 hover:text-text',
    danger: 'border-bad/50 bg-bad/10 text-bad hover:bg-bad/20',
  }[kind];
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      className={cx(
        'inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 border font-semibold whitespace-nowrap disabled:cursor-default disabled:opacity-45',
        small ? 'h-7 rounded-lg px-2.5 text-[11px] pointer-coarse:h-10' : 'h-8 rounded-[10px] px-3 text-xs pointer-coarse:h-11',
        look, className,
      )}
    >
      {busy && <Spinner />}
      {children}
    </button>
  );
}

export function Spinner() {
  return <span className="inline-block size-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />;
}

/** Small text link in teal mono, as in the mock. */
export function Link({ children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...rest} className={cx('cursor-pointer font-mono text-[11px] text-teal hover:underline disabled:opacity-45', rest.className)}>
      {children}
    </button>
  );
}

/** Button for an action that may not exist on this server yet: then it is shown disabled with a quiet note. */
export function ActionButton({ run, label, params, kind, small, onDone, busyLabel }: {
  run: Run<unknown>; label: string; params?: Record<string, unknown>; kind?: BtnKind; small?: boolean;
  onDone?: (result: unknown) => void; busyLabel?: string;
}) {
  if (!run.available) {
    return (
      <span className="inline-flex items-center gap-2">
        <Button kind={kind} small={small} disabled>{label}</Button>
        <Unavailable />
      </span>
    );
  }
  return (
    <Button kind={kind} small={small} busy={run.busy} onClick={async () => {
      const r = await run.run(params);
      if (r !== undefined) onDone?.(r);
    }}>
      {run.busy && busyLabel ? busyLabel : label}
    </Button>
  );
}

export function Unavailable({ text = 'Not available on this server yet.' }: { text?: string }) {
  return <span className="text-[11px] text-muted">{text}</span>;
}

// ── tags and states ──

export function Tag({ tone = 'plain', children }: { tone?: 'plain' | 'teal' | 'ok' | 'warn' | 'bad'; children: ReactNode }) {
  const look = {
    plain: 'border-line-2 text-text-2',
    teal: 'border-teal/40 text-teal',
    ok: 'border-ok/40 text-ok',
    warn: 'border-warn/45 text-warn',
    bad: 'border-bad/45 text-bad',
  }[tone];
  return <span className={cx('rounded-full border px-2 py-px font-mono text-[10px] font-semibold tracking-[0.08em] whitespace-nowrap uppercase', look)}>{children}</span>;
}

export function Dot({ tone }: { tone: 'ok' | 'warn' | 'bad' | 'idle' | 'teal' }) {
  const bg = { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', idle: 'bg-muted', teal: 'bg-teal' }[tone];
  return <span className={cx('inline-block size-[7px] shrink-0 rounded-full', bg)} />;
}

/** Outcome of a Test / Detect: a dot and a sentence. */
export function Outcome({ ok, children }: { ok: boolean | undefined; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 text-[12.5px] leading-snug text-text-2">
      <span className="mt-[5px]"><Dot tone={ok === undefined ? 'idle' : ok ? 'ok' : 'bad'} /></span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

// ── fields ──

/** Where a value comes from: detected on this machine, or set by the owner (with the way back). */
export function Origin({ field }: { field: { set: boolean; reset?: () => void } }) {
  if (!field.set) return <Tag>detected</Tag>;
  return (
    <span className="flex items-center gap-2">
      <Tag tone="teal">set by you</Tag>
      {field.reset && <Link onClick={field.reset} title="Remove your value; the detected one applies again">use detected</Link>}
    </span>
  );
}

const shown = (v: unknown) => (v === '' || v === undefined || v === null ? 'nothing' : typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v));

/** id of the control inside the current Field, so its label points at it */
const FieldId = createContext<string | undefined>(undefined);

export function Field({ label, help, field, children, wide }: {
  label: string; help?: ReactNode; field?: FieldState<unknown>; children: ReactNode; wide?: boolean;
}) {
  const id = useId();
  const differs = field?.set && field.detected !== undefined && JSON.stringify(field.detected) !== JSON.stringify(field.value);
  return (
    <div className={cx('flex min-w-0 flex-col gap-1.5', wide && 'col-span-full')}>
      <div className="flex min-h-5 flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-[12px] font-semibold text-text-2">{label}</label>
        {field && <span className="ml-auto"><Origin field={field} /></span>}
      </div>
      <FieldId.Provider value={id}>{children}</FieldId.Provider>
      {differs && (
        <div className="text-[11.5px] text-muted">
          Detected: <span className="font-mono break-all text-text-2">{shown(field!.detected)}</span>
        </div>
      )}
      {help && <div className="text-[12px] leading-snug text-muted">{help}</div>}
    </div>
  );
}

export function TextInput({ value, onChange, mono, className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: string | undefined; onChange: (v: string) => void; mono?: boolean;
}) {
  const id = useContext(FieldId);
  return (
    <input
      id={id}
      {...rest}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
      spellCheck={false}
      className={cx(control, mono && 'font-mono text-[12.5px]', className)}
    />
  );
}

export function NumberInput({ value, onChange, min, max, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'min' | 'max'> & {
  value: number | undefined; onChange: (v: number) => void; min?: number; max?: number;
}) {
  const [text, setText] = useState<string | null>(null);
  const id = useContext(FieldId);
  return (
    <input
      id={id}
      {...rest}
      inputMode="numeric"
      value={text ?? (value === undefined ? '' : String(value))}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== '' && Number.isFinite(n) && (min === undefined || n >= min) && (max === undefined || n <= max)) onChange(n);
      }}
      onBlur={() => setText(null)}
      className={cx(control, 'font-mono text-[12.5px]')}
    />
  );
}

export function TextArea({ value, onChange, mono, rows = 8, readOnly }: { value: string; onChange?: (v: string) => void; mono?: boolean; rows?: number; readOnly?: boolean }) {
  const id = useContext(FieldId);
  return (
    <textarea
      id={id}
      value={value}
      rows={rows}
      readOnly={readOnly}
      spellCheck={!mono}
      onChange={(e) => onChange?.(e.target.value)}
      className={cx(
        'w-full resize-y rounded-[10px] border border-line-2 bg-ground px-3 py-2 leading-relaxed text-text focus:border-teal focus:outline-none pointer-coarse:text-base',
        mono ? 'font-mono text-[12px]' : 'text-[13px]',
      )}
    />
  );
}

export interface Option<T extends string = string> { value: T; label: string; help?: string }

export function Select<T extends string>({ value, options, onChange, disabled, aria }: { value: T | undefined; options: Option<T>[]; onChange: (v: T) => void; disabled?: boolean; aria?: string }) {
  const id = useContext(FieldId);
  return (
    <div className="relative">
      <select
        id={aria ? undefined : id}
        aria-label={aria}
        value={value ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as T)}
        className={cx(control, 'cursor-pointer appearance-none pr-8')}
      >
        {options.map((o) => <option key={o.value} value={o.value} className="bg-card">{o.label}</option>)}
      </select>
      <svg className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted" width="10" height="10" viewBox="0 0 10 10" aria-hidden>
        <path d="M1.5 3.5 5 7l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    </div>
  );
}

/** A few options, each with one line that says what it means. */
export function Choice<T extends string>({ value, options, onChange, columns }: { value: T | undefined; options: Option<T>[]; onChange: (v: T) => void; columns?: boolean }) {
  return (
    <div role="radiogroup" className={cx('grid gap-1.5', columns && '@md:grid-cols-[repeat(auto-fit,minmax(150px,1fr))]')}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cx(
              'grid cursor-pointer grid-cols-[14px_1fr] items-start gap-2.5 rounded-[10px] border px-3 py-2 text-left',
              on ? 'border-teal/50 bg-teal-soft' : 'border-line bg-ground hover:border-line-2',
            )}
          >
            <span className={cx('mt-[3px] grid size-3.5 place-items-center rounded-full border', on ? 'border-teal' : 'border-line-2')}>
              {on && <span className="size-1.5 rounded-full bg-teal" />}
            </span>
            <span className="min-w-0">
              <span className={cx('block text-[13px] font-semibold', on ? 'text-text' : 'text-text-2')}>{o.label}</span>
              {o.help && <span className="block text-[12px] leading-snug text-muted">{o.help}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function Switch({ checked, onChange, label, help, disabled, aria }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; help?: ReactNode; disabled?: boolean; aria?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      aria-label={aria ?? (typeof label === 'string' ? label : undefined)}
      className={cx('flex shrink-0 cursor-pointer items-start gap-3 text-left disabled:cursor-default disabled:opacity-50', !!(label || help) && 'w-full')}
    >
      <span className={cx('relative mt-px h-5 w-9 shrink-0 rounded-full border transition-colors', checked ? 'border-teal-fill bg-teal-fill' : 'border-line-2 bg-card-3')}>
        <span className={cx('absolute top-[2px] size-3.5 rounded-full bg-text transition-[left]', checked ? 'left-[18px]' : 'left-[2px]')} />
      </span>
      {(label || help) && (
        <span className="min-w-0">
          {label && <span className="block text-[13px] font-semibold text-text">{label}</span>}
          {help && <span className="block text-[12px] leading-snug text-muted">{help}</span>}
        </span>
      )}
    </button>
  );
}

/** A list of short texts (host names): add, remove. */
export function ListEditor({ items, onChange, placeholder, mono = true }: { items: string[]; onChange: (v: string[]) => void; placeholder?: string; mono?: boolean }) {
  const [text, setText] = useState('');
  const add = () => {
    const v = text.trim();
    if (!v || items.includes(v)) return setText('');
    onChange([...items, v]);
    setText('');
  };
  return (
    <div className="flex flex-col gap-1.5">
      {items.map((it, i) => (
        <div key={it} className="flex h-9 items-center gap-2 rounded-[10px] border border-line bg-ground pr-1 pl-3 pointer-coarse:h-11">
          <span className={cx('min-w-0 flex-1 truncate text-[12.5px]', mono && 'font-mono')}>{it}</span>
          <Button kind="ghost" small aria-label={`Remove ${it}`} onClick={() => onChange(items.filter((_, n) => n !== i))}>Remove</Button>
        </div>
      ))}
      <div className="flex gap-2">
        <TextInput value={text} onChange={setText} mono={mono} placeholder={placeholder}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <Button onClick={add} disabled={!text.trim()}>Add</Button>
      </div>
    </div>
  );
}

// ── saving ──

/** Save and discard for a page or card, with what happened in words. */
export function SaveBar({ dirty, saving, onSave, onDiscard, label = 'Save' }: {
  dirty: boolean; saving: SaveState; onSave: () => void; onDiscard?: () => void; label?: string;
}) {
  if (!dirty && saving.state === 'idle') return null;
  return (
    <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-2 rounded-[12px] border border-line glass px-3 py-2">
      <SaveText dirty={dirty} saving={saving} />
      <span className="ml-auto flex gap-2">
        {dirty && onDiscard && <Button kind="ghost" onClick={onDiscard} disabled={saving.state === 'busy'}>Discard</Button>}
        {dirty && <Button kind="pri" onClick={onSave} busy={saving.state === 'busy'}>{label}</Button>}
      </span>
    </div>
  );
}

export function SaveText({ dirty, saving }: { dirty?: boolean; saving: SaveState }) {
  if (saving.state === 'busy') return <span className="text-[12.5px] text-text-2">Saving…</span>;
  if (saving.state === 'error') return <span className="min-w-0 text-[12.5px] text-bad">Not saved: {saving.message}</span>;
  if (saving.state === 'done' && !dirty) {
    return (
      <span className={cx('flex min-w-0 items-center gap-2 text-[12.5px]', saving.warn ? 'text-warn' : 'text-ok')}>
        <Dot tone={saving.warn ? 'warn' : 'ok'} />{saving.message}
      </span>
    );
  }
  if (dirty) return <span className="text-[12.5px] text-warn">Unsaved changes</span>;
  return null;
}

/** Two-step removal: the first tap asks, the second removes. */
export function ConfirmButton({ label, confirm, onConfirm, busy }: { label: string; confirm: string; onConfirm: () => void; busy?: boolean }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <Button kind="ghost" onClick={() => setAsking(true)}>{label}</Button>;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-[12px] text-text-2">{confirm}</span>
      <Button kind="danger" busy={busy} onClick={onConfirm}>{label}</Button>
      <Button kind="ghost" onClick={() => setAsking(false)}>Keep</Button>
    </span>
  );
}

/** One entry of a list (a place, an app): tap to edit. */
export function ItemRow({ icon, title, sub, tags, onClick, children }: {
  icon?: ReactNode; title: ReactNode; sub?: ReactNode; tags?: ReactNode; onClick?: () => void; children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 rounded-[10px] border border-line bg-ground pr-2 hover:border-line-2">
      <button type="button" onClick={onClick} className="grid min-h-12 min-w-0 flex-1 cursor-pointer grid-cols-[16px_minmax(0,1fr)] items-center gap-x-2.5 py-2 pl-3 text-left">
        <span className="grid place-items-center">{icon}</span>
        <span className="min-w-0">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-[13px] font-semibold text-text">{title}</span>
            {tags}
          </span>
          {sub && <span className="mt-0.5 block truncate font-mono text-[11.5px] text-muted">{sub}</span>}
        </span>
      </button>
      {children}
    </div>
  );
}

/** The form for one list entry, in place of its row. */
export function Editor({ title, children, footer }: { title: string; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="rounded-[12px] border border-teal/40 bg-ground-2">
      <div className="border-b border-line px-3 py-2.5"><span className="label text-text-2">{title}</span></div>
      <div className="flex flex-col gap-3.5 p-3">{children}</div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2.5">{footer}</div>
    </div>
  );
}

export const mono = 'font-mono text-[12px]';
