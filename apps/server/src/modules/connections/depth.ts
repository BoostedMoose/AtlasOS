// Loops: Atlas uses a service that uses Atlas that uses a service … Every call out of AtlasOS carries how many hops led
// to it, and a request that has come too far is refused. Services do not pass the header on, so a request that comes in
// while a call to a service is still running is taken as caused by it.
export const DEPTH_HEADER = 'x-atlas-depth';
export const MAX_DEPTH = 2;

const running = new Map<symbol, number>();

/** Mark a call to a service for as long as it runs. `depth`: of the caller; the call itself is one hop further. */
export function goingOut(depth: number): { header: string; done(): void } {
  const id = Symbol();
  running.set(id, depth + 1);
  return { header: String(depth + 1), done: () => { running.delete(id); } };
}

/** How deep a request that comes in now is. */
export function comingIn(header: unknown): number {
  const said = Number(Array.isArray(header) ? header[0] : header);
  return Math.max(0, Number.isInteger(said) && said > 0 ? Math.min(said, 100) : 0, ...running.values());
}
