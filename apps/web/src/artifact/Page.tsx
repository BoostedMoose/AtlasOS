// A Markdown file as it reads. Links and pictures in it are meant from where the file lies: a link to another file opens
// that one in the tile, one to the web a new tab.
import { useMemo } from 'react';
import { renderMarkdown } from '../sheets/markdown.ts';
import { act, useAtlas } from '../state.ts';
import { openArtifact } from './store.ts';

/** `to` seen from the folder of the file `from`; undefined for addresses that are no files */
export function beside(from: string, to: string): string | undefined {
  let rel = to.split('#')[0].split('?')[0];
  if (!rel || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(rel)) return undefined;
  try { rel = decodeURIComponent(rel); } catch { /* a % that is just a % */ }
  const sep = from.includes('\\') ? '\\' : '/';
  const parts = from.split(/[\\/]/).slice(0, -1);
  for (const p of rel.replace(/^\/+/, '').split(/[\\/]/)) {
    if (p === '..') { if (parts.length > 1) parts.pop(); } else if (p && p !== '.') parts.push(p);
  }
  return parts.join(sep);
}

const there = (path: string) => act<{ size: number }>('file.peek', { path, chars: 1 }).then(() => true, () => false);

/** A path named in the text is meant from the file or from the project it belongs to. */
async function openNamed(from: string, name: string) {
  const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();
  const root = Object.values(useAtlas.getState().things)
    .filter((t) => t.kind === 'project' && typeof t.attrs.path === 'string' && norm(from).startsWith(`${norm(t.attrs.path as string)}/`))
    .map((t) => t.attrs.path as string).sort((a, b) => b.length - a.length)[0];
  for (const path of [beside(from, name), root && beside(`${root}/x`, name)]) if (path && (await there(path))) return openArtifact({ kind: 'file', path });
  useAtlas.getState().toast(`${name} was not found beside this file or in its project.`, 'warn');
}

export function Page({ path, text }: { path: string; text: string }) {
  const html = useMemo(() => renderMarkdown(text, (src) => { const p = beside(path, src); return p ? `/api/files/content?path=${encodeURIComponent(p)}` : src; }), [path, text]);
  const click = (e: React.MouseEvent) => {
    const el = e.target as Element;
    const named = el.closest('[data-ref]')?.getAttribute('data-ref');
    if (named) { e.preventDefault(); void openNamed(path, named); return; }
    const href = el.closest('a[href]')?.getAttribute('href');
    if (!href) return;
    const to = beside(path, href);
    if (to || href.startsWith('#')) e.preventDefault();
    if (to) void openNamed(path, href.split('#')[0]);
  };
  return <div className="tl-page"><div className="sh-md" onClick={click} dangerouslySetInnerHTML={{ __html: html }} /></div>;
}
