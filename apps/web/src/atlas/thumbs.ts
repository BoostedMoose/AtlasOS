// Small previews on the file tiles of an open folder: pictures scaled down once, first lines written on a small page.
// Only the small copy is kept, so a folder full of photos does not fill the memory.
import { C, F_MONO, RGB } from './util.ts';

type Pic = HTMLCanvasElement;
/** longest side of a kept picture, and the width of a page of text */
const SIDE = 420, PAGE_W = 360, PAGE_H = 480;
const KEEP = 150;
/** pictures loaded at the same time */
const LANES = 3;

const canvas = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
/** vector pictures: the browser would draw them anew in every frame */
export const isVector = (src: string) => src.startsWith('/api/files/drawing') || /\.svg(&|$)/i.test(src);

/** a loaded picture as a bitmap, `side` long at most; schematics come without a background and get a white one */
export function flatten(im: CanvasImageSource, w: number, h: number, side: number, src: string): Pic {
  const k = isVector(src) ? side / Math.max(w, h) : Math.min(1, side / Math.max(w, h));
  const c = canvas(w * k, h * k), g = c.getContext('2d')!;
  if (src.startsWith('/api/files/drawing')) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
  g.imageSmoothingQuality = 'high';
  g.drawImage(im, 0, 0, c.width, c.height);
  return c;
}

async function load(src: string): Promise<Pic> {
  if (isVector(src)) {
    const im = new Image();
    im.src = src;
    await im.decode();
    return flatten(im, im.naturalWidth || 400, im.naturalHeight || 300, SIDE, src);
  }
  const r = await fetch(src, { credentials: 'same-origin' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const file = await r.blob();
  // a photo is scaled down while it is decoded, beside the page; a small file may be an icon and keeps its size
  const bm = await createImageBitmap(file, file.size > 60_000 ? { resizeWidth: SIDE, resizeQuality: 'medium' } : {});
  try { return flatten(bm, bm.width, bm.height, SIDE, src); } finally { bm.close(); }
}

export class Thumbs {
  private pics = new Map<string, Pic | null>();
  private pages = new Map<string, { head: string; pic: Pic }>();
  private busy = new Set<string>();
  private ready: () => void;
  constructor(ready: () => void) { this.ready = ready; }

  /** the small picture; null until it is there. Asked for in every frame: what is no longer in view is not loaded. */
  picture(src: string): Pic | null {
    const had = this.pics.get(src);
    if (had !== undefined) return this.used(this.pics, src, had);
    if (this.busy.has(src) || this.busy.size >= LANES || typeof createImageBitmap !== 'function') return null;
    this.busy.add(src);
    load(src).catch(() => null).then((pic) => {
      this.busy.delete(src);
      this.keep(this.pics, src, pic);
      this.ready();
    });
    return null;
  }

  /** the first lines as a page; on a small tile fewer and larger ones, so that a title can be read */
  page(id: string, head: string, small: boolean): Pic {
    const k = small ? 1.7 : 1;
    if (small) id += '\0s';
    const had = this.pages.get(id);
    if (had?.head === head) return this.used(this.pages, id, had).pic;
    const pic = canvas(PAGE_W, PAGE_H), g = pic.getContext('2d')!;
    g.fillStyle = `rgb(${RGB.card})`;
    g.fillRect(0, 0, PAGE_W, PAGE_H);
    g.textBaseline = 'top';
    let y = 14 * k;
    for (const raw of head.split('\n')) {
      if (y > PAGE_H) break;
      const l = raw.replace(/\t/g, '  ').trimEnd(), title = /^#{1,3}\s/.test(l);
      g.font = (title ? `600 ${19 * k}px ` : `${15 * k}px `) + F_MONO;
      g.fillStyle = title ? C.text : C.text2;
      g.fillText(l.slice(0, 60), 14, y);
      y += (title ? 27 : l ? 20 : 11) * k;
    }
    this.keep(this.pages, id, { head, pic });
    return pic;
  }

  private used<T>(m: Map<string, T>, k: string, v: T): T { m.delete(k); m.set(k, v); return v; }
  private keep<T>(m: Map<string, T>, k: string, v: T) {
    m.delete(k);
    m.set(k, v);
    if (m.size > KEEP) m.delete(m.keys().next().value!);
  }
}
