// Where a run works: its folder (a click shows it in Files) and, under a mandate, the worktree's branch.
import { useEffect, useState } from 'react';
import type { Session } from '@atlas/protocol';
import { act } from '../../state.ts';
import { useHandoff } from '../../ui/bus.ts';
import { openPanel } from '../../ui/index.tsx';

/** the last two parts of a path: …\Development\SpatialOS */
export const shortPath = (p: string) => {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  const sep = p.includes('\\') ? '\\' : '/';
  return parts.length > 2 ? `…${sep}${parts.slice(-2).join(sep)}` : p;
};

/** last part of a path */
export const folderName = (p: string) => p.split(/[\\/]+/).filter(Boolean).pop() ?? p;

const branches = new Map<string, Promise<string | null>>();

/** a mandate's branch; it does not change once granted */
function useBranch(mandate: string | undefined): string | null {
  const [branch, setBranch] = useState<string | null>(null);
  useEffect(() => {
    if (!mandate) { setBranch(null); return; }
    let off = false;
    if (!branches.has(mandate)) {
      const p = act<{ id: string; branch?: string }[]>('mandate.list').then((l) => (Array.isArray(l) ? l.find((m) => m.id === mandate)?.branch ?? null : null), () => null);
      branches.set(mandate, p);
      p.then((b) => { if (b === null) branches.delete(mandate); });
    }
    void branches.get(mandate)!.then((b) => { if (!off) setBranch(b); });
    return () => { off = true; };
  }, [mandate]);
  return branch;
}

export const showFolder = (path: string) => { useHandoff.getState().showFile(path); openPanel('files'); };

export function Where({ s }: { s: Session }) {
  const branch = useBranch(s.mandate);
  return (
    <>
      <button type="button" className="ilnk mono" title={`${s.cwd}\nShow the folder in Files`} onClick={() => showFolder(s.cwd)}>{shortPath(s.cwd)}</button>
      {s.mandate && <> · worktree{branch ? <>, branch <span className="mono">{branch}</span></> : ''}</>}
    </>
  );
}
