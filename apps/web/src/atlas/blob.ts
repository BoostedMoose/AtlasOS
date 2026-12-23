// Atlas's body: a soft ball that never stops moving. The ball itself is not drawn. Small voxels lie on its skin, evenly
// and with gaps between them, and only those are seen, the ones on the far side through the gaps. It leans towards the
// pointer, gives way where it is touched and wobbles until it is calm again. `Body` is the ball, `runBlob` keeps one
// moving on a canvas for as long as it can be seen.

const TAU = Math.PI * 2;
const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

/** The waves that run through the ball: direction and tightness, height, speed. Long ones, so that it stays one soft lump. */
const WAVES = [
  [1.5, 1.2, -0.9, 0.12, 1.1], [-1.3, 1.9, 1.0, 0.1, -1.45], [2.2, -0.8, 1.8, 0.075, 1.9], [-1.6, -2.6, 2.1, 0.045, 2.6],
] as const;
/** how far the skin may leave the ball, how far away the eye is, both in radii of the ball at rest */
const REACH = 0.32, EYE = 3.4;
/** The ball at rest as a part of the space it is given: at its largest it still fits. */
export const FILL = 0.64;

/** where the light comes from: from above on the left, and from the front */
const LIGHT = [-0.46, -0.62, 0.64] as const;

/** a voxel as it is seen: place and size in parts of the space, light 0..1, depth −1 (far) to 1 (near) */
export interface Voxel { x: number; y: number; size: number; light: number; z: number }

/** n points spread evenly over a ball */
export function lattice(n: number): Float32Array {
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5));
    out[i * 3] = Math.cos(a) * r; out[i * 3 + 1] = y; out[i * 3 + 2] = Math.sin(a) * r;
  }
  return out;
}

/** a value on a spring that swings past its goal before it rests */
class Bounce {
  v = 0;
  vel = 0;
  goal = 0;
  private stiff: number;
  private damp: number;
  constructor(stiff: number, damp: number) { this.stiff = stiff; this.damp = damp; }
  step(dt: number) { this.vel += (this.stiff * (this.goal - this.v) - this.damp * this.vel) * dt; this.v += this.vel * dt; }
}

export class Body {
  readonly voxels: Voxel[];
  private skin: Float32Array;
  private size: number;
  private t: number;
  private turn = 0;
  private work = 0;
  private busy = false;
  private leanX = new Bounce(70, 6.5);
  private leanY = new Bounce(70, 6.5);
  private swell = new Bounce(120, 8);
  private dent = new Bounce(190, 7);
  /** where it was touched last, as a direction from its middle */
  private touch = [0, 0, 1];

  constructor(n: number, t = 0) {
    this.skin = lattice(n);
    this.t = t;
    // a quarter of the distance to the next one: the rest is the gap
    this.size = Math.sqrt((2 * TAU) / n) * 0.27;
    this.voxels = Array.from({ length: n }, () => ({ x: 0, y: 0, size: 0, light: 0, z: 0 }));
    this.shape();
  }

  working(on: boolean) { this.busy = on; }
  /** The pointer, in parts of the space from its middle; null: there is none. */
  look(at: { x: number; y: number } | null) {
    const d = at ? Math.hypot(at.x, at.y) : 0, pull = at && d > 0 ? clamp(d / 0.8) * (0.4 + 0.6 * Math.exp(-d / 6)) / d : 0;
    this.leanX.goal = at ? at.x * pull : 0;
    this.leanY.goal = at ? at.y * pull : 0;
    this.swell.goal = at && d < 1 ? 1 : 0;
  }
  /** a finger presses into it */
  press(x: number, y: number) {
    const d = Math.hypot(x, y), k = d > 0.62 ? 0.62 / d : 1, px = (x * k) / FILL, py = (y * k) / FILL;
    this.touch = [px, py, Math.sqrt(Math.max(0, 1 - px * px - py * py))];
    this.dent.goal = 1;
    this.dent.vel += 9;
  }
  release() { this.dent.goal = 0; }

  step(dt: number) {
    for (let left = Math.min(dt, 0.1); left > 1e-6; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120);
      for (const b of [this.leanX, this.leanY, this.swell, this.dent]) b.step(h);
      this.work += ((this.busy ? 1 : 0) - this.work) * (1 - Math.exp(-h * 3));
      const pace = 1 + this.work * 0.9 + clamp(this.swell.v) * 0.5;
      this.t += h * pace;
      this.turn += h * 0.42 * pace;
    }
    this.shape();
  }

  private shape() {
    const { skin, t, touch, work } = this, lx = this.leanX.v, ly = this.leanY.v, dent = this.dent.v;
    // it rolls a little towards what it looks at
    const yaw = this.turn + lx * 0.7, pitch = 0.42 + Math.sin(t * 0.31) * 0.2 - ly * 0.6;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const high = 1 + work * 0.3, grown = FILL * (1 + Math.sin(t * 1.3) * 0.025 + clamp(this.swell.v, -1, 1.5) * 0.04);
    // the light in the frame of the ball
    const qy = LIGHT[1] * cp + LIGHT[2] * sp, qz = -LIGHT[1] * sp + LIGHT[2] * cp, gx = LIGHT[0] * cy - qz * sy, gz = LIGHT[0] * sy + qz * cy;
    for (let i = 0; i < this.voxels.length; i++) {
      const x = skin[i * 3], y = skin[i * 3 + 1], z = skin[i * 3 + 2];
      let h = 0, nx = 0, ny = 0, nz = 0;
      for (let k = 0; k < WAVES.length; k++) {
        const w = WAVES[k], p = w[0] * x + w[1] * y + w[2] * z + w[4] * t + k * 1.7, a = w[3] * high, slope = a * Math.cos(p);
        h += a * Math.sin(p);
        nx += w[0] * slope; ny += w[1] * slope; nz += w[2] * slope;
      }
      // around its own axis, then the axis itself
      const vx = x * cy + z * sy, z1 = -x * sy + z * cy, vy = y * cp - z1 * sp, vz = y * sp + z1 * cp;
      const near = Math.exp((vx * touch[0] + vy * touch[1] + vz * touch[2] - 1) * 5);
      h += (vx * lx + vy * ly) * 0.24 - near * dent * 0.4;
      const r = 1 + REACH * Math.tanh(h / REACH), seen = EYE / (EYE - vz * r), v = this.voxels[i];
      v.x = vx * r * seen * grown; v.y = vy * r * seen * grown; v.z = vz;
      // towards the rim they lie closer together: smaller there, so that the gaps stay
      v.size = this.size * seen * grown * (0.58 + 0.42 * Math.abs(vz));
      // the skin stands across the slope of the waves: that is what makes the bumps visible
      const along = nx * x + ny * y + nz * z, ax = x - nx + along * x, ay = y - ny + along * y, az = z - nz + along * z;
      const lit = (ax * gx + ay * qy + az * gz) / Math.hypot(ax, ay, az), run = work * 0.4 * Math.max(0, Math.sin(y * 3.2 - t * 2.4)) ** 3;
      v.light = clamp(0.32 + 0.52 * lit + 0.12 * vz - near * Math.max(0, dent) * 0.25 + run);
    }
  }
}

type Tone = 'teal' | 'pale';
const STEPS = 24;
/** from the shadow to the light */
const RAMPS: Record<Tone, readonly (readonly [number, number, number])[]> = {
  teal: [[9, 62, 58], [16, 148, 130], [97, 209, 194], [232, 255, 250]],
  pale: [[126, 205, 194], [190, 236, 229], [242, 241, 244], [255, 255, 255]],
};
const shades = Object.fromEntries(Object.entries(RAMPS).map(([tone, ramp]) => [tone, Array.from({ length: STEPS }, (_, i) => {
  const at = (i / (STEPS - 1)) * (ramp.length - 1), k = Math.min(ramp.length - 2, Math.floor(at)), f = at - k;
  return `rgb(${ramp[k].map((c, j) => Math.round(c + (ramp[k + 1][j] - c) * f)).join(',')})`;
})])) as Record<Tone, string[]>;

/** Draws the voxels into a square of 2 × r around (x, y): the far side first, small and dim, then the near one. */
export function paintBody(ctx: CanvasRenderingContext2D, body: Body, x: number, y: number, r: number, tone: Tone = 'teal') {
  const colours = shades[tone], alpha = ctx.globalAlpha;
  for (const front of [false, true]) for (const v of body.voxels) {
    if (v.z >= 0 !== front) continue;
    const s = Math.max(1, v.size * r * (front ? 1 : 0.72));
    ctx.globalAlpha = alpha * (front ? 0.62 + 0.38 * Math.min(1, v.z * 2.5) : 0.6 + 0.25 * v.z);
    ctx.fillStyle = colours[Math.round((front ? v.light : v.light * 0.35 + 0.14) * (STEPS - 1))];
    ctx.fillRect(x + v.x * r - s / 2, y + v.y * r - s / 2, s, s);
  }
  ctx.globalAlpha = alpha;
}

/** how many voxels a ball gets: never closer than the screen can show apart */
export function countFor(side: number, dpr: number): number {
  const r = (side / 2) * FILL, gap = Math.max(2.5 + r * 0.085, 4 / dpr);
  return Math.round(clamp((2 * TAU * r * r) / (gap * gap), 50, 340));
}

export interface BlobHandle {
  /** pale: for a coloured ground */
  set(working: boolean, tone?: Tone): void;
  /** nobody sees it although it is on the page: it stands still */
  rest(on: boolean): void;
  stop(): void;
}

/** Keeps a body moving on a square canvas until stopped. It feels the pointer everywhere on the page. */
export function runBlob(canvas: HTMLCanvasElement): BlobHandle {
  const ctx = canvas.getContext('2d'), motion = matchMedia('(prefers-reduced-motion: reduce)');
  let body: Body | null = null, side = 0, frame = 0, last = 0, seen = false, resting = false, working = false, tone: Tone = 'teal';
  /** the pointer on the page, until the next frame has looked at it */
  let at: { x: number; y: number } | null = null, moved = false;

  const paint = () => {
    if (!ctx || !body) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    paintBody(ctx, body, canvas.width / 2, canvas.height / 2, canvas.width / 2, tone);
  };
  const place = (p: { x: number; y: number }) => {
    const b = canvas.getBoundingClientRect(), r = b.width / 2 || 1;
    return { x: (p.x - b.left - r) / r, y: (p.y - b.top - r) / r };
  };
  const step = (now: number) => {
    const dt = last ? (now - last) / 1000 : 0;
    last = now;
    if (moved) { moved = false; body?.look(at && place(at)); }
    body?.step(dt);
    paint();
    frame = requestAnimationFrame(step);
  };
  /** something outside has changed: go on, stand still or stop */
  const look = () => {
    cancelAnimationFrame(frame);
    frame = last = 0;
    if (!seen || resting || document.hidden) return;
    if (motion.matches) paint(); else frame = requestAnimationFrame(step);
  };
  const measure = () => {
    const to = canvas.clientWidth, dpr = Math.min(3, devicePixelRatio || 1), px = Math.round(to * dpr);
    if (!to || (to === side && canvas.width === px)) return;
    const n = countFor(to, dpr);
    // a little larger or smaller is the same body
    if (!body || Math.abs(n - body.voxels.length) > body.voxels.length * 0.25) { body = new Body(n, performance.now() / 1000); body.working(working); }
    side = to;
    canvas.width = canvas.height = px;
    paint();
  };

  const onMove = (e: PointerEvent) => { at = { x: e.clientX, y: e.clientY }; moved = true; };
  const onDown = (e: PointerEvent) => {
    onMove(e);
    if (!seen || motion.matches) return;
    const p = place(at!);
    if (Math.hypot(p.x, p.y) < 1.1) body?.press(p.x, p.y);
  };
  const onUp = (e: PointerEvent) => { body?.release(); if (e.pointerType !== 'mouse') onAway(); };
  const onAway = () => { at = null; moved = true; };
  const how = { passive: true, capture: true } as const;
  addEventListener('pointermove', onMove, how);
  addEventListener('pointerdown', onDown, how);
  addEventListener('pointerup', onUp, how);
  addEventListener('pointercancel', onUp, how);
  document.documentElement.addEventListener('pointerleave', onAway);
  document.addEventListener('visibilitychange', look);
  motion.addEventListener('change', look);
  const io = new IntersectionObserver((list) => { seen = list[list.length - 1].isIntersecting; look(); });
  const ro = new ResizeObserver(measure);
  io.observe(canvas);
  ro.observe(canvas);
  measure();

  return {
    set(on, to = 'teal') { working = on; tone = to; body?.working(on); if (!frame) paint(); },
    rest(on) { if (on !== resting) { resting = on; look(); } },
    stop() {
      cancelAnimationFrame(frame);
      io.disconnect(); ro.disconnect();
      removeEventListener('pointermove', onMove, how);
      removeEventListener('pointerdown', onDown, how);
      removeEventListener('pointerup', onUp, how);
      removeEventListener('pointercancel', onUp, how);
      document.documentElement.removeEventListener('pointerleave', onAway);
      document.removeEventListener('visibilitychange', look);
      motion.removeEventListener('change', look);
    },
  };
}
