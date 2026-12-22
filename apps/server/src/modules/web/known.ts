// Which addresses a model may open. A page it has read could ask it to open an address with something private in it;
// so it opens only what a search found or what lies on a site the owner named, never an address it made up. Kept
// apart for everyone who asks: Atlas, each service, each chat.

const MAX = 500;
const same = (url: string) => { try { const u = new URL(url); u.hash = ''; return u.href.replace(/^http:/, 'https:').replace(/\/$/, ''); } catch { return ''; } };
const site = (host: string) => host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');

/** Sites named in a text: "https://example.com/a", "example.com" */
export function sitesIn(text: string): string[] {
  return [...text.matchAll(/(?<![@\w.-])(?:https?:\/\/)?((?:[\p{L}\d](?:[\p{L}\d-]*[\p{L}\d])?\.)+\p{L}{2,})(?![\w@])/giu)].map((m) => {
    try { return site(new URL(`https://${m[1]}`).hostname); } catch { return ''; }
  }).filter(Boolean);
}

export class Known {
  private found = new Map<string, Set<string>>();

  add(who: string, urls: string[]) {
    let set = this.found.get(who);
    if (!set) this.found.set(who, set = new Set());
    for (const u of urls.map(same)) if (u) { set.delete(u); set.add(u); }
    for (const u of set) { if (set.size <= MAX) break; set.delete(u); }
  }

  forget(who: string) {
    this.found.delete(who);
  }

  /** `named`: what the owner wrote */
  has(who: string, url: string, named: string[] = []): boolean {
    if (this.found.get(who)?.has(same(url))) return true;
    const host = site(new URL(url).hostname);
    return named.some((t) => sitesIn(t).includes(host));
  }
}
