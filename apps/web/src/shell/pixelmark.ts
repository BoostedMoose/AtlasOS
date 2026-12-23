// Atlas's mark (a ring around a core, see CoreMark) built from pixels, for the phone's bottom bar. At rest a light
// crosses it now and then, and once per round the ring comes apart pixel by pixel and closes again. While Atlas works a
// bright head runs round the ring and sparks fall into the core. `pixels` says what a moment looks like, `runMark` draws
// it on a small canvas, 12 to 20 frames per second and only while it can be seen.

/** cells along one side; odd, so that the core has a middle */
export const GRID = 13;
const MID = (GRID - 1) / 2, RING = 4, SPARKS = 7;
/** how long one round takes, in seconds */
export const REST = 9, WORK = 2.6;

/** a cell, how strongly it shows (0..1), and whether it has the colour of the core */
export interface Pixel { x: number; y: number; a: number; core: boolean }

const frac = (v: number) => v - Math.floor(v);
const chance = (i: number) => frac(Math.sin(i * 127.1 + 11.7) * 43758.5453);
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const ease = (v: number) => { const x = clamp(v); return x * x * (3 - 2 * x); };
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

const CELLS = Array.from({ length: GRID * GRID }, (_, i) => ({ x: i % GRID, y: Math.floor(i / GRID) }));
/** the ring; turn: where on the ring a pixel stands, clockwise from the top, 0..1 */
const ringCells = CELLS.filter((c) => Math.round(Math.hypot(c.x - MID, c.y - MID)) === RING)
  .map((c, i) => ({ ...c, turn: frac(Math.atan2(c.x - MID, MID - c.y) / (2 * Math.PI) + 1), luck: chance(i) }));
const coreCells = CELLS.filter((c) => Math.hypot(c.x - MID, c.y - MID) < 1.5);
/** what the core gains when it swells */
const swellCells = CELLS.filter((c) => { const d = Math.hypot(c.x - MID, c.y - MID); return d >= 1.5 && d < 2.3; });

/** The mark at rest and whole: what stands still when motion is not wanted. */
export const STILL: Pixel[] = [...ringCells.map((c) => ({ x: c.x, y: c.y, a: 1, core: false })), ...coreCells.map((c) => ({ ...c, a: 1, core: true }))];

/** The mark after t seconds. work: 0 at rest, 1 while Atlas works, between them on the way. */
export function pixels(t: number, work = 0): Pixel[] {
  const out: Pixel[] = [];
  const round = frac(t / REST), run = frac(t / WORK);
  for (const c of ringCells) {
    // at rest: the ring opens and closes in the direction of the clock, each pixel a little before or after its turn
    const from = 0.5 + c.turn * 0.22 + c.luck * 0.05;
    const off = ease((round - from) / 0.07) * (1 - ease((round - from - 0.12) / 0.09)) * (1 - work);
    const r = 1 + (off * (c.luck > 0.45 ? 2 : 1)) / RING;
    const light = clamp(1 - Math.abs((c.x + c.y) / (2 * GRID - 2) - (round / 0.36 * 1.6 - 0.3)) / 0.22);
    const rest = (0.78 + 0.22 * light) * (1 - 0.8 * off);
    const behind = frac(run - c.turn); // the head has just passed: 0
    out.push({ x: Math.round(MID + (c.x - MID) * r), y: Math.round(MID + (c.y - MID) * r), a: mix(rest, 0.28 + 0.72 * (1 - behind) ** 2, work), core: false });
  }
  if (work > 0) {
    for (let i = 0; i < SPARKS; i++) {
      const fall = frac(run + i / SPARKS), angle = 2 * Math.PI * frac(i * 0.382), r = mix(6, 2, fall * fall);
      if (Math.round(r) === RING) continue; // it passes behind the ring
      out.push({ x: Math.round(MID + Math.cos(angle) * r), y: Math.round(MID + Math.sin(angle) * r), a: work * ease(fall / 0.25) * 0.85, core: r < RING });
    }
  }
  const swell = mix(0.55 * ease((round - 0.86) / 0.05) * (1 - ease((round - 0.91) / 0.09)), 0.35 + 0.25 * Math.sin(run * 2 * Math.PI), work);
  if (swell > 0.02) for (const c of swellCells) out.push({ ...c, a: swell, core: true });
  for (const c of coreCells) out.push({ ...c, a: 1, core: true });
  return out;
}

/** Draws the mark on a square canvas in the colours --px and --px-core of its place, until stopped. */
export function runMark(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let working = false, work = 0, t = 0, last = 0, seen = false, timer = 0, frame = 0;
  let ring = '', core = '';

  const paint = (list: Pixel[]) => {
    const side = Math.round(canvas.clientWidth * (devicePixelRatio || 1));
    if (!ctx || !side) return;
    if (canvas.width !== side) canvas.width = canvas.height = side;
    // whole device pixels: the grid stays sharp on every screen
    const cell = Math.max(1, Math.floor(side / GRID)), gap = cell > 3 ? Math.max(1, Math.round(cell / 7)) : 0, edge = Math.floor((side - cell * GRID) / 2);
    ctx.clearRect(0, 0, side, side);
    for (const p of list) {
      ctx.globalAlpha = clamp(p.a);
      ctx.fillStyle = p.core ? core : ring;
      ctx.fillRect(edge + p.x * cell, edge + p.y * cell, cell - gap, cell - gap);
    }
  };
  const step = (now: number) => {
    frame = 0;
    const dt = last ? Math.min(0.15, (now - last) / 1000) : 0;
    last = now;
    t += dt;
    work = working ? Math.min(1, work + dt * 1.8) : Math.max(0, work - dt * 1.8);
    paint(pixels(t, work));
    timer = window.setTimeout(() => { frame = requestAnimationFrame(step); }, work > 0 ? 50 : 80);
  };
  const halt = () => { clearTimeout(timer); cancelAnimationFrame(frame); timer = frame = last = 0; };
  /** something outside has changed: go on, stand still or stop */
  const look = () => {
    halt();
    if (!seen || document.hidden) return;
    const css = getComputedStyle(canvas);
    ring = css.getPropertyValue('--px').trim(); core = css.getPropertyValue('--px-core').trim();
    if (motion.matches) paint(STILL);
    else frame = requestAnimationFrame(step);
  };
  // not on the screen (the keyboard is up, the bar is away): nothing to draw
  const io = new IntersectionObserver((list) => { seen = list[list.length - 1].isIntersecting; look(); });
  io.observe(canvas);
  document.addEventListener('visibilitychange', look);
  motion.addEventListener('change', look);
  addEventListener('resize', look);
  return {
    /** also after its colours have changed */
    set(on: boolean) { working = on; look(); },
    stop() { halt(); io.disconnect(); document.removeEventListener('visibilitychange', look); motion.removeEventListener('change', look); removeEventListener('resize', look); },
  };
}
