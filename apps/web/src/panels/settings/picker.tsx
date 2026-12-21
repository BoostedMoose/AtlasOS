// Folder picker: walk drives and folders on the server's machine (fs.browse), or type a path.
// With `files`, files of that type are offered too (listed by file.list, which works inside places).
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { act } from '../../state.ts';
import { useHas } from './model.ts';
import { Button, Note, TextInput, Unavailable, cx } from './ui.tsx';

interface Entry { name: string; path: string; dir: boolean; size?: number }
interface Listing { path: string; parent: string | null; entries: Entry[]; roots: { name: string; path: string }[] }

const rootOf = (r: unknown) => (typeof r === 'string'
  ? { name: r, path: r }
  : { name: String((r as { name?: string; label?: string; path: string }).name ?? (r as { label?: string }).label ?? (r as { path: string }).path), path: String((r as { path: string }).path) });

export function FolderIcon({ tone = 'dir' }: { tone?: 'dir' | 'up' | 'file' }) {
  if (tone === 'file') {
    return (
      <svg width="12" height="14" viewBox="0 0 12 14" className="shrink-0 text-teal" aria-hidden>
        <path d="M1.5 1.5h6l3 3v8h-9z" fill="none" stroke="currentColor" strokeWidth="1.1" />
      </svg>
    );
  }
  return (
    <svg width="15" height="12" viewBox="0 0 15 12" className={cx('shrink-0', tone === 'up' ? 'text-teal' : 'text-text-2')} aria-hidden>
      <path d="M1 2.2c0-.6.4-1 1-1h3.4l1.3 1.4H13c.6 0 1 .4 1 1V10c0 .6-.4 1-1 1H2c-.6 0-1-.4-1-1z" fill="none" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  );
}

const fmtSize = (b?: number) => (b === undefined ? '' : b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(0)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

export function FolderPicker({ value, onChange, placeholder, files, autoOpen }: {
  value: string;
  onChange: (path: string) => void;
  placeholder?: string;
  /** also offer files with this ending (".zim") */
  files?: string;
  autoOpen?: boolean;
}) {
  const canBrowse = useHas('fs.browse');
  const canList = useHas('file.list');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<Listing | null>(null);
  const [found, setFound] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function go(path?: string) {
    setBusy(true);
    setError(undefined);
    try {
      let l: Listing;
      try {
        l = await act<Listing>('fs.browse', path ? { path } : {});
      } catch (e) {
        if (!path) throw e;
        setError(`${(e as Error).message} Showing the start folder instead.`);
        l = await act<Listing>('fs.browse', {});
      }
      setAt({ ...l, roots: (l.roots ?? []).map(rootOf), entries: l.entries ?? [] });
      if (files) {
        const ext = files.toLowerCase();
        const own = (l.entries ?? []).filter((e) => !e.dir && e.name.toLowerCase().endsWith(ext));
        if (own.length || !canList) setFound(own);
        else {
          try {
            const r = await act<{ entries: Entry[] }>('file.list', { path: l.path });
            setFound(r.entries.filter((e) => !e.dir && e.name.toLowerCase().endsWith(ext)));
          } catch {
            setFound(null);
          }
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (autoOpen && canBrowse) {
      setOpen(true);
      void go(value || undefined);
    }
  }, [autoOpen, canBrowse]);

  const toggle = () => {
    if (open) return setOpen(false);
    setOpen(true);
    void go(value || undefined);
  };

  const dirs = at?.entries.filter((e) => e.dir) ?? [];
  const top = !at?.path;
  const lower = at?.path.toLowerCase() ?? '';
  const activeRoot = top ? undefined : at?.roots
    .filter((r) => lower.startsWith(r.path.toLowerCase().replace(/[\\/]+$/, '')))
    .sort((a, b) => b.path.length - a.path.length)[0]?.path;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <TextInput value={value} onChange={onChange} mono placeholder={placeholder ?? 'Choose a folder, or type its path'} />
        <Button onClick={toggle} disabled={!canBrowse}>{open ? 'Close' : 'Browse…'}</Button>
      </div>
      {!canBrowse && <Unavailable text="Browsing is not available on this server yet; type the path." />}
      {open && canBrowse && (
        <div className="overflow-hidden rounded-[12px] border border-line-2 bg-ground">
          {at && at.roots.length > 0 && (
            <div className="flex gap-1.5 overflow-x-auto border-b border-line px-2.5 py-2">
              {at.roots.map((r) => (
                <button
                  key={r.path}
                  type="button"
                  onClick={() => void go(r.path)}
                  className={cx(
                    'h-7 shrink-0 cursor-pointer rounded-full border px-2.5 font-mono text-[11px] pointer-coarse:h-9',
                    r.path === activeRoot ? 'border-teal/50 bg-teal-soft text-teal' : 'border-line text-text-2 hover:border-line-2',
                  )}
                >
                  {r.name}
                </button>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <span className={cx('min-w-0 flex-1 truncate text-[12px]', top ? 'text-text-2' : 'font-mono text-text')} title={at?.path}>
              {!at ? '…' : top ? 'This computer: choose a drive or your home folder' : at.path}
            </span>
            {busy && <span className="text-[11px] text-muted">reading…</span>}
          </div>
          {error && <div className="px-3 pt-2"><Note level="warn">{error}</Note></div>}
          <div className="max-h-64 overflow-y-auto py-1">
            {at && !top && (
              <Row onClick={() => void go(at.parent || undefined)} icon={<FolderIcon tone="up" />} name=".." hint={at.parent ? 'up one level' : 'all drives'} />
            )}
            {dirs.map((e) => <Row key={e.path} onClick={() => void go(e.path)} icon={<FolderIcon />} name={e.name} />)}
            {found?.map((e) => (
              <Row key={e.path} icon={<FolderIcon tone="file" />} name={e.name} hint={fmtSize(e.size)}
                action="Use" onClick={() => { onChange(e.path); setOpen(false); }} />
            ))}
            {at && !dirs.length && !found?.length && <div className="px-3 py-2 text-[12px] text-muted">No folders here.</div>}
          </div>
          {files && at && found === null && (
            <div className="border-t border-line px-3 py-2 text-[12px] leading-snug text-muted">
              Files are listed only inside your places. Use this folder (every {files} file in it counts), or paste the file's path above.
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2">
            <Button kind="pri" disabled={!at || top} onClick={() => { if (at) onChange(at.path); setOpen(false); }}>Use this folder</Button>
            <Button kind="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ icon, name, hint, onClick, action }: { icon: ReactNode; name: string; hint?: string; onClick: () => void; action?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="grid min-h-8 w-full cursor-pointer grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2.5 px-3 py-1 text-left hover:bg-card-2 pointer-coarse:min-h-11"
    >
      <span className="grid place-items-center">{icon}</span>
      <span className="truncate font-mono text-[12.5px] text-text">{name}</span>
      <span className={cx('font-mono text-[11px]', action ? 'font-sans font-semibold text-teal' : 'text-muted')}>{action ?? hint}</span>
    </button>
  );
}
