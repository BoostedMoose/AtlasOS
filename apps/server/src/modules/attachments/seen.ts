// Pictures a tool showed an agent (a screenshot, an image it read): taken from the tool's result and kept, so the
// owner sees in the run what the agent saw.
import { basename } from 'node:path';
import type { Attachment, Item } from '@atlas/protocol';
import type { Attachments } from '../../kernel/services.ts';
import { MAX_BYTES } from './store.ts';

/** most pictures kept of one tool result */
export const TOOL_IMAGES = 4;

/** a picture as it came, in base64 */
export interface SeenImage { mime: string; data: string }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function fromDataUrl(url: unknown): SeenImage | undefined {
  const m = typeof url === 'string' ? /^data:(image\/[\w.+-]+);base64,/.exec(url) : null;
  return m ? { mime: m[1], data: (url as string).slice(m[0].length) } : undefined;
}

/** One content block: Claude's ({type:image, source:{type:base64}}), MCP's ({type:image, data, mimeType}), or a data URL (Codex). */
function imageOf(b: unknown): SeenImage | undefined {
  if (!isObj(b)) return undefined;
  if (b.type === 'image') {
    const s = isObj(b.source) ? b.source : undefined;
    if (s?.type === 'base64' && typeof s.data === 'string') return { mime: String(s.media_type ?? 'image/png'), data: s.data };
    if (typeof b.data === 'string') return { mime: String(b.mimeType ?? b.mime_type ?? 'image/png'), data: b.data };
    return undefined;
  }
  if (b.type === 'inputImage' || b.type === 'input_image') return fromDataUrl(b.imageUrl ?? b.image_url);
  return undefined;
}

/** Pictures in the content of a tool result, at most TOOL_IMAGES; too large ones are left out unread. */
export function imagesIn(content: unknown): SeenImage[] {
  if (!Array.isArray(content)) return [];
  const out: SeenImage[] = [];
  for (const b of content) {
    // a tool result inside another one (MCP content wrapped by the SDK)
    const inner = isObj(b) && b.type === 'tool_result' ? imagesIn(b.content) : [imageOf(b)];
    for (const i of inner) if (i && i.data.length * 0.75 <= MAX_BYTES && out.length < TOOL_IMAGES) out.push(i);
  }
  return out;
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** A name for a picture: the file it came from when there was one, else the tool's. */
export function pictureName(tool: string, file: string | undefined, mime: string, n: number, of: number): string {
  const stem = file ? basename(file).replace(/\.[^.]*$/, '') || basename(file) : `${tool} picture`;
  return `${stem}${of > 1 ? ` ${n + 1}` : ''}.${EXT[mime] ?? 'png'}`;
}

/** Store them for a run (place `session:<id>`). What is no picture, or the service is missing, is left out. */
export async function keepImages(service: Attachments | undefined, list: SeenImage[], place: string, name: (i: number) => string): Promise<Attachment[]> {
  if (!service?.picture || !list.length) return [];
  const out: Attachment[] = [];
  for (const [i, img] of list.entries()) {
    try {
      const a = await service.picture(Buffer.from(img.data, 'base64'), name(i), place);
      if (a && !out.some((x) => x.id === a.id)) out.push(a);
    } catch { /* a broken picture is not shown */ }
  }
  return out;
}

/** Keep the pictures of a tool's result and add them to its item once stored; the result itself is shown at once. */
export function showImages(item: Item, seen: SeenImage[], service: Attachments | undefined, place: string, update: (item: Item) => void): Promise<void> | undefined {
  const t = item.tool;
  if (!seen.length || !t || !service?.picture) return undefined;
  return keepImages(service, seen, place, (i) => pictureName(t.name, t.files?.[0], seen[i].mime, i, seen.length)).then((images) => {
    if (images.length) { t.images = images; update(item); }
  });
}
