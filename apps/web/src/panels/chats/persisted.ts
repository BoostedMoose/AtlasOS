import { useState } from 'react';

/** A choice this browser remembers. */
export function usePersisted<T>(key: string, start: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => { try { const t = localStorage.getItem(key); return t === null ? start : (JSON.parse(t) as T); } catch { return start; } });
  const set = (v: T) => { setValue(v); try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } };
  return [value, set];
}
