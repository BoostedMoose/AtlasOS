// Atlas's 3D blob: a living, breathing form that moves continuously, morphs organically, and responds to touch and
// mouse movement. It draws on a canvas with shading that suggests depth. Two instances: one in the top bar's brand,
// one floating over the map.

/** blob radius in pixels */
export const SIZE = 24;
const LOBES = 5;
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
const ease = (v: number) => { const x = clamp(v); return x * x * (3 - 2 * x); };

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

export function blobRadius(angle: number, state: BlobState): number {
  const { t, work, hover, press, mx, my } = state;
  const mouseAngle = Math.atan2(my, mx);
  const mouseDist = Math.sqrt(mx * mx + my * my);
  const mouseInfluence = clamp(mouseDist / 100, 0, 1) * 0.15;
  const towardsMouse = Math.cos(angle - mouseAngle) * mouseInfluence;

  const lobes = fbm(Math.cos(angle) * 1.5 + t * 0.3, Math.sin(angle) * 1.5 + t * 0.2) * 0.25;
  const wobble = fbm(Math.cos(angle) * 2.5 + t * 0.8, Math.sin(angle) * 2.5 - t * 0.6) * lerp(0.08, 0.18, work);
  const breath = Math.sin(t * 1.2) * 0.04 + Math.sin(t * 2.1) * 0.02;
  const pulse = hover * Math.sin(t * 6) * 0.06;
  const squeeze = press * 0.12;

  return 1 + lobes + wobble + breath + pulse - squeeze + towardsMouse;
}

export function blobPoint(angle: number, r: number, state: BlobState): { x: number; y: number; z: number } {
  const { t, mx, my } = state;
  const tiltX = clamp(mx / 150, -0.4, 0.4);
  const tiltY = clamp(my / 150, -0.4, 0.4);

  const x = Math.cos(angle) * r;
  const y = Math.sin(angle) * r;
  const bulge = fbm(x * 0.03 + t * 0.15, y * 0.03 + t * 0.12, 2) * 0.4 + 0.3;
  const z = bulge + tiltX * Math.cos(angle) * 0.3 + tiltY * Math.sin(angle) * 0.3;

  return { x, y, z };
}

export function drawBlob(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, state: BlobState, colors: { ring: string; core: string }) {
  const { work, hover, press } = state;
  const scale = size / 2;
  const steps = 64;

  const points: { x: number; y: number; z: number }[] = [];
  for (let i = 0; i < steps; i++) {
    const angle = (i / steps) * TWO_PI;
    const r = blobRadius(angle, state) * scale;
    const p = blobPoint(angle, r, state);
    points.push({ x: cx + p.x, y: cy + p.y, z: p.z });
  }

  const baseHue = 180;
  const saturation = lerp(45, 65, work + hover * 0.3);
  const lightness = lerp(48, 58, hover * 0.5 + press * 0.2);

  const grad = ctx.createRadialGradient(cx - scale * 0.3, cy - scale * 0.3, 0, cx, cy, scale * 1.2);
  grad.addColorStop(0, `hsla(${baseHue}, ${saturation}%, ${lightness + 25}%, 0.95)`);
  grad.addColorStop(0.4, `hsla(${baseHue}, ${saturation}%, ${lightness + 10}%, 0.9)`);
  grad.addColorStop(0.7, `hsla(${baseHue}, ${saturation}%, ${lightness}%, 0.85)`);
  grad.addColorStop(1, `hsla(${baseHue + 15}, ${saturation - 10}%, ${lightness - 15}%, 0.8)`);

  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 0; i < steps; i++) {
    const p0 = points[i];
    const p1 = points[(i + 1) % steps];
    const cpx = (p0.x + p1.x) / 2;
    const cpy = (p0.y + p1.y) / 2;
    ctx.quadraticCurveTo(p0.x, p0.y, cpx, cpy);
  }
  ctx.closePath();

  ctx.shadowColor = `hsla(${baseHue}, 50%, 30%, 0.4)`;
  ctx.shadowBlur = size * 0.3;
  ctx.shadowOffsetX = size * 0.05;
  ctx.shadowOffsetY = size * 0.08;

  ctx.fillStyle = grad;
  ctx.fill();

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;

  const highlightSize = scale * lerp(0.35, 0.45, hover);
  const highlightX = cx - scale * 0.25;
  const highlightY = cy - scale * 0.25;
  const highlight = ctx.createRadialGradient(highlightX, highlightY, 0, highlightX, highlightY, highlightSize);
  highlight.addColorStop(0, `hsla(${baseHue - 10}, 60%, 90%, ${lerp(0.6, 0.85, hover)})`);
  highlight.addColorStop(0.5, `hsla(${baseHue}, 50%, 80%, 0.2)`);
  highlight.addColorStop(1, 'transparent');

  ctx.beginPath();
  ctx.arc(highlightX, highlightY, highlightSize, 0, TWO_PI);
  ctx.fillStyle = highlight;
  ctx.fill();

  if (work > 0.1) {
    const coreSize = scale * lerp(0.2, 0.35, work) * (1 + Math.sin(state.t * 4) * 0.1);
    const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreSize);
    coreGrad.addColorStop(0, `hsla(${baseHue + 30}, 70%, 70%, ${work * 0.9})`);
    coreGrad.addColorStop(0.6, `hsla(${baseHue + 20}, 60%, 55%, ${work * 0.5})`);
    coreGrad.addColorStop(1, 'transparent');
    ctx.beginPath();
    ctx.arc(cx, cy, coreSize, 0, TWO_PI);
    ctx.fillStyle = coreGrad;
    ctx.fill();
  }
}

export interface BlobHandle {
  set(working: boolean): void;
  stop(): void;
}

export function runBlob(canvas: HTMLCanvasElement, opts: { size?: number; onMap?: boolean } = {}): BlobHandle {
  const ctx = canvas.getContext('2d');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const size = opts.size ?? SIZE;

  const state: BlobState = { t: Math.random() * 100, work: 0, hover: 0, press: 0, mx: 0, my: 0 };
  let working = false, last = 0, seen = false, timer = 0, frame = 0;
  let ring = '', core = '';
  let rect: DOMRect | null = null;

  const updateRect = () => { rect = canvas.getBoundingClientRect(); };

  const paint = () => {
    const side = Math.round(canvas.clientWidth * (devicePixelRatio || 1));
    if (!ctx || !side) return;
    if (canvas.width !== side) { canvas.width = canvas.height = side; updateRect(); }
    ctx.clearRect(0, 0, side, side);
    drawBlob(ctx, side / 2, side / 2, side * 0.9, state, { ring, core });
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
    timer = window.setTimeout(() => { frame = requestAnimationFrame(step); }, state.work > 0.1 || state.hover > 0.1 ? 25 : 50);
  };

  const halt = () => { clearTimeout(timer); cancelAnimationFrame(frame); timer = frame = last = 0; };

  const look = () => {
    halt();
    if (!seen || document.hidden) return;
    const css = getComputedStyle(canvas);
    ring = css.getPropertyValue('--px').trim() || css.getPropertyValue('--color-teal').trim();
    core = css.getPropertyValue('--px-core').trim() || css.getPropertyValue('--color-text').trim();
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
