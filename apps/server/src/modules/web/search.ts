// Search engines behind web.search: DuckDuckGo's plain page (no key, no account) or a SearXNG of the owner's own.
import { ActionError } from '../../kernel/actions.ts';
import { decodeEntities } from '../knowledge/clean.ts';
import { getPage } from './fetch.ts';

export interface Hit { title: string; url: string; snippet: string; date?: string }
export type When = 'day' | 'week' | 'month' | 'year';

const text = (html: string) => decodeEntities(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
const REGION: Record<string, string> = { de: 'de-de', en: 'us-en', fr: 'fr-fr', es: 'es-es', it: 'it-it', nl: 'nl-nl', pl: 'pl-pl', pt: 'pt-pt', sv: 'se-sv', da: 'dk-da' };

/** The hits of DuckDuckGo's plain page; advertisements are left out. */
export function parseDuck(html: string): Hit[] {
  const out: Hit[] = [];
  for (const m of html.matchAll(/<a\b([^>]*\bclass="[^"]*\bresult__a\b[^"]*"[^>]*)>([\s\S]*?)<\/a>([\s\S]*?)(?=<a\b[^>]*\bclass="[^"]*\bresult__a\b|$)/g)) {
    const href = decodeEntities(/\bhref="([^"]*)"/.exec(m[1])?.[1] ?? '');
    let url = '';
    try {
      const u = new URL(href, 'https://duckduckgo.com');
      url = /(^|\.)duckduckgo\.com$/.test(u.hostname) ? (u.pathname === '/l/' ? u.searchParams.get('uddg') ?? '' : '') : u.href;
    } catch { /* not an address */ }
    if (!/^https?:\/\//.test(url) || /^https?:\/\/([\w-]+\.)*duckduckgo\.com\//.test(url)) continue;
    out.push({ title: text(m[2]), url, snippet: text(/class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/.exec(m[3])?.[1] ?? '') });
  }
  return out;
}

export async function duckduckgo(query: string, language: string, when?: When): Promise<Hit[]> {
  const q = new URLSearchParams({ q: query, ...(REGION[language] ? { kl: REGION[language] } : {}), ...(when ? { df: when[0] } : {}) });
  const page = await getPage(`https://html.duckduckgo.com/html/?${q}`, { 'Accept-Language': `${language},en;q=0.7` });
  const hits = parseDuck(page.body);
  if (hits.length) return hits;
  if (page.status !== 200 || /anomaly|challenge-form/i.test(page.body)) throw new ActionError('DuckDuckGo refuses automatic searches at the moment. Try again in a few minutes; a SearXNG of your own (Settings → Atlas) has no such limit.');
  if (!/no-results|No results|result--no-result/i.test(page.body)) throw new ActionError('DuckDuckGo answered with a page AtlasOS does not understand.');
  return [];
}

/** The owner entered this address, so it may lie in the home network; it is not followed anywhere else. */
export async function searxng(base: string, query: string, language: string, when?: When): Promise<Hit[]> {
  let u: URL;
  try { u = new URL(`${base.replace(/\/+$/, '')}/search`); } catch { throw new ActionError('The address of SearXNG in Settings → Atlas is not valid.'); }
  u.search = String(new URLSearchParams({ q: query, format: 'json', language, ...(when ? { time_range: when } : {}) }));
  let res: Response;
  try { res = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(15_000) }); } catch { throw new ActionError(`SearXNG at ${u.host} does not answer.`); }
  if (res.status === 403) throw new ActionError('SearXNG refuses JSON answers. Add "json" to search.formats in its settings.yml.');
  if (!res.ok) throw new ActionError(`SearXNG answered with status ${res.status}.`);
  const body = (await res.json().catch(() => null)) as { results?: { title?: unknown; url?: unknown; content?: unknown; publishedDate?: unknown }[] } | null;
  if (!Array.isArray(body?.results)) throw new ActionError(`${u.host} did not answer like SearXNG.`);
  return body.results.filter((r) => typeof r.url === 'string' && /^https?:\/\//.test(r.url)).map((r) => ({
    title: text(String(r.title ?? '')), url: String(r.url), snippet: text(String(r.content ?? '')), ...(r.publishedDate ? { date: String(r.publishedDate).slice(0, 10) } : {}),
  }));
}
