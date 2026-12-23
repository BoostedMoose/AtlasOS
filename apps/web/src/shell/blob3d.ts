// Atlas's 3D voxel blob: a living, breathing form made of pixels that move continuously, morph organically, and respond
// to touch and mouse movement. It draws on a canvas as a grid of cells with shading that suggests depth.

/** cells along one side; odd, so that the core has a middle */
export const GRID = 11;
const MID = (GRID - 1) / 2;
const TWO_PI = Math.PI * 2;

export interface BlobState {
  t: number;
  work: number;
  hover: number;
  press: number;
  mx: number;
  my: number;
}

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

const noise2d = (() => {
  const P = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [P[i], P[j]] = [P[j], P[i]]; }
  const perm = [...P, ...P];
  const grad = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
  const dot = (g: number[], x: number, y: number) => g[0] * x + g[1] * y;
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x: number, y: number) => {
    const X = Math.floor(x) & 255, Y = Math.floor(y) & 255;
    const xf = x - Math.floor(x), yf = y - Math.floor(y);
    const u = fade(xf), v = fade(yf);
    const aa = perm[perm[X] + Y] % 8, ab = perm[perm[X] + Y + 1] % 8;
    const ba = perm[perm[X + 1] + Y] % 8, bb = perm[perm[X + 1] + Y + 1] % 8;
    return lerp(lerp(dot(grad[aa], xf, yf), dot(grad[ba], xf - 1, yf), u), lerp(dot(grad[ab], xf, yf - 1), dot(grad[bb], xf - 1, yf - 1), u), v);
  };
})();

function fbm(x: number, y: number, octaves = 3): number {
  let v = 0, amp = 1, freq = 1, max = 0;
  for (let i = 0; i < octaves; i++) { v += noise2d(x * freq, y * freq) * amp; max += amp; amp *= 0.5; freq *= 2; }
  return v / max;
}

function blobRadiusAt(angle: number, state: BlobState): number {
  const { t, work, hover, press, mx, my } = state;
  const mouseAngle = Math.atan2(my, mx);
  const mouseDist = Math.sqrt(mx * mx + my * my);
  const mouseInfluence = clamp(mouseDist / 100, 0, 1) * 0.12;
  const towardsMouse = Math.cos(angle - mouseAngle) * mouseInfluence;

  const lobes = fbm(Math.cos(angle) * 1.2 + t * 0.25, Math.sin(angle) * 1.2 + t * 0.18) * 0.2;
  const wobble = fbm(Math.cos(angle) * 2 + t * 0.6, Math.sin(angle) * 2 - t * 0.5) * lerp(0.06, 0.14, work);
  const breath = Math.sin(t * 1.1) * 0.03 + Math.sin(t * 1.9) * 0.015;
  const pulse = hover * Math.sin(t * 5) * 0.04;
  const squeeze = press * 0.1;

  return 1 + lobes + wobble + breath + pulse - squeeze + towardsMouse;
}

interface Voxel { x: number; y: number; a: number; z: number; core: boolean }

function voxels(state: BlobState): Voxel[] {
  const out: Voxel[] = [];
  const { t, work, hover, mx, my } = state;
  const tiltX = clamp(mx / 200, -0.3, 0.3);
  const tiltY = clamp(my / 200, -0.3, 0.3);

  const baseRadius = 3.8 + hover * 0.3 + work * 0.2;
  const coreRadius = 1.2 + work * 0.4;

  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const dx = x - MID, dy = y - MID;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const angle = Math.atan2(dy, dx);

      const r = blobRadiusAt(angle, state) * baseRadius;
      if (dist > r + 0.3) continue;

      const isCore = dist < coreRadius;
      const edgeFade = clamp(1 - (dist - r + 0.5) / 0.8, 0, 1);

      const heightNoise = fbm(x * 0.4 + t * 0.2, y * 0.4 + t * 0.15, 2);
      const baseZ = (1 - dist / r) * 0.6 + heightNoise * 0.25;
      const tilt = tiltX * (dx / MID) * 0.2 + tiltY * (dy / MID) * 0.2;
      const z = clamp(baseZ + tilt + (isCore ? 0.15 : 0), 0, 1);

      const flicker = fbm(x * 0.8 + t * 1.2, y * 0.8 - t * 0.9) * 0.08;
      const a = clamp(edgeFade * (0.7 + z * 0.3 + flicker + (isCore ? 0.2 : 0)), 0, 1);

      if (a > 0.05) out.push({ x, y, a, z, core: isCore });
    }
  }
  return out;
}

export function drawBlob(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, state: BlobState, colors: { ring: string; core: string }) {
  const cell = size / GRID;
  const gap = cell > 3 ? Math.max(1, Math.round(cell / 6)) : 0;
  const edge = (size - cell * GRID) / 2;
  const startX = cx - size / 2 + edge;
  const startY = cy - size / 2 + edge;

  const vs = voxels(state);

  for (const v of vs) {
    const lightness = 0.4 + v.z * 0.5;
    const saturation = v.core ? 0.5 : 0.35;
    const hue = v.core ? 175 : 180;

    const r = Math.round((0.2 + lightness * 0.5) * 255 * (v.core ? 0.7 : 0.5));
    const g = Math.round((0.5 + lightness * 0.4) * 255 * (v.core ? 0.95 : 0.85));
    const b = Math.round((0.5 + lightness * 0.5) * 255 * (v.core ? 0.95 : 0.9));

    ctx.globalAlpha = v.a;
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(startX + v.x * cell, startY + v.y * cell, cell - gap, cell - gap);
  }
  ctx.globalAlpha = 1;
}

export interface BlobHandle {
  set(working: boolean): void;
  stop(): void;
}

export function runBlob(canvas: HTMLCanvasElement, opts: { size?: number; onMap?: boolean } = {}): BlobHandle {
  const ctx = canvas.getContext('2d');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');

  const state: BlobState = { t: Math.random() * 100, work: 0, hover: 0, press: 0, mx: 0, my: 0 };
  let working = false, last = 0, seen = false, timer = 0, frame = 0;
  let rect: DOMRect | null = null;

  const updateRect = () => { rect = canvas.getBoundingClientRect(); };

  const paint = () => {
    const side = Math.round(canvas.clientWidth * (devicePixelRatio || 1));
    if (!ctx || !side) return;
    if (canvas.width !== side) { canvas.width = canvas.height = side; updateRect(); }
    ctx.clearRect(0, 0, side, side);
    drawBlob(ctx, side / 2, side / 2, side * 0.92, state, { ring: '', core: '' });
  };

  const step = (now: number) => {
    frame = 0;
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
    last = now;
    state.t += dt;

    const targetWork = working ? 1 : 0;
    state.work = lerp(state.work, targetWork, dt * 3);
    state.hover = lerp(state.hover, 0, dt * 4);
    state.press = lerp(state.press, 0, dt * 6);

    paint();
    timer = window.setTimeout(() => { frame = requestAnimationFrame(step); }, state.work > 0.1 || state.hover > 0.1 ? 30 : 60);
  };

  const halt = () => { clearTimeout(timer); cancelAnimationFrame(frame); timer = frame = last = 0; };

  const look = () => {
    halt();
    if (!seen || document.hidden) return;
    if (motion.matches) paint();
    else frame = requestAnimationFrame(step);
  };

  const onMouseMove = (e: MouseEvent) => {
    if (!rect) updateRect();
    if (!rect) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    state.mx = e.clientX - cx;
    state.my = e.clientY - cy;
  };

  const onMouseEnter = () => { state.hover = 1; };
  const onMouseLeave = () => { state.mx = 0; state.my = 0; };
  const onMouseDown = () => { state.press = 1; };
  const onMouseUp = () => { state.press = 0; };

  const io = new IntersectionObserver((list) => { seen = list[list.length - 1].isIntersecting; look(); });
  io.observe(canvas);
  document.addEventListener('visibilitychange', look);
  motion.addEventListener('change', look);
  addEventListener('resize', () => { updateRect(); look(); });

  if (opts.onMap) {
    document.addEventListener('mousemove', onMouseMove);
  } else {
    canvas.addEventListener('mousemove', onMouseMove);
  }
  canvas.addEventListener('mouseenter', onMouseEnter);
  canvas.addEventListener('mouseleave', onMouseLeave);
  canvas.addEventListener('mousedown', onMouseDown);
  canvas.addEventListener('mouseup', onMouseUp);

  return {
    set(on: boolean) { working = on; look(); },
    stop() {
      halt();
      io.disconnect();
      document.removeEventListener('visibilitychange', look);
      motion.removeEventListener('change', look);
      removeEventListener('resize', look);
      if (opts.onMap) document.removeEventListener('mousemove', onMouseMove);
      else canvas.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('mouseenter', onMouseEnter);
      canvas.removeEventListener('mouseleave', onMouseLeave);
      canvas.removeEventListener('mousedown', onMouseDown);
      canvas.removeEventListener('mouseup', onMouseUp);
    },
  };
}
