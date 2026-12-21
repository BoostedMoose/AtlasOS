// A `ref` names one article: "<book>/<path inside the archive>", e.g. "wikipedia_en_all_nopic_2026-06/CAN_bus".
// The book is the name kiwix-serve uses in its URLs (it never contains a slash); the path is the article's
// address inside the archive, not URL-encoded.

export interface ParsedRef { book: string; path: string }

export const makeRef = (book: string, path: string) => `${book}/${path}`;

export function parseRef(ref: string): ParsedRef | null {
  const r = ref.trim().replace(/^\/+/, '');
  const i = r.indexOf('/');
  if (i <= 0 || i === r.length - 1) return null;
  return { book: r.slice(0, i), path: r.slice(i + 1) };
}

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** Address of an article below kiwix-serve's URL root (which is also the address in AtlasOS's own server). */
export const contentPath = (root: string, book: string, path: string) => `${root}/content/${encodeURIComponent(book)}/${encodePath(path)}`;

/** The ref of a content link as kiwix-serve writes it in its results: "<root>/content/<book>/<encoded path>". */
export function refFromLink(link: string, root: string): string | null {
  const clean = link.split('#')[0].split('?')[0];
  const prefix = `${root}/content/`;
  if (!clean.startsWith(prefix)) return null;
  const rest = clean.slice(prefix.length);
  const i = rest.indexOf('/');
  if (i <= 0) return null;
  try {
    return makeRef(decodeURIComponent(rest.slice(0, i)), rest.slice(i + 1).split('/').map(decodeURIComponent).join('/'));
  } catch {
    return null;
  }
}
