/** The files the built page is made of, by name; each build gives changed ones another name. '' where there are none (development). */
export function assetsOf(html: string): string {
  const names = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  return [...new Set(names)].sort().join(' ');
}
