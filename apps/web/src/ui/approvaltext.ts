// What an approval says and which answers it has, without any interface around it.
import type { AttentionItem, Json } from '@atlas/protocol';

export type AttentionOption = AttentionItem['options'][number];

export const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
export const obj = (v: unknown): Record<string, Json> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, Json> : {});
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A path as the agent's folder sees it: "src/a.ts"; one outside stays whole. */
export function pathIn(cwd: string | undefined, path: string): string {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const [p, c] = [norm(path), cwd ? norm(cwd) : ''];
  return c && p.toLowerCase().startsWith(`${c.toLowerCase()}/`) ? p.slice(c.length + 1) : path;
}

/** What is asked for, in one line: the command, the file, or what Atlas wants to do. */
export function whatOf(item: Pick<AttentionItem, 'title' | 'data'>): string {
  const d = item.data ?? {};
  const cwd = str(d.cwd);
  if (str(d.command)) return oneLine(str(d.command)!);
  const input = obj(d.input);
  if (str(d.tool)) {
    const file = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);
    const rest = file ? pathIn(cwd, file) : str(input.url) ?? str(input.query) ?? str(input.pattern) ?? str(input.description) ?? '';
    return oneLine(`${str(d.tool)} ${rest}`);
  }
  const wish = upper(item.title.replace(/^Atlas wants to /, ''));
  if (!d.coreRequest) return oneLine(wish);
  const params = obj(d.params);
  // the end of a path says which file it is: "Delete Development/demo"
  if (str(params.path)) {
    const to = str(params.to) ?? str(params.name);
    return oneLine(`${wish.split(' ')[0]}${params.forever === true ? ' for good:' : ''} ${str(params.path)!.split(/[\\/]+/).filter(Boolean).slice(-2).join('/')}${to ? ` → ${to}` : ''}`);
  }
  const more = str(params.task) ?? Object.values(params).filter((v) => typeof v !== 'object').join(', ');
  return oneLine(more ? `${wish}: ${more}` : wish);
}

/** What an edit would change, or the whole input of a tool. */
export function inputOf(data: AttentionItem['data']): string | undefined {
  const input = obj(data?.input);
  const cut = (s: string) => (s.length > 6000 ? `${s.slice(0, 6000)}\n…` : s);
  const lines = (mark: string, text: string) => text.split('\n').map((l) => `${mark} ${l}`).join('\n');
  if (typeof input.old_string === 'string' && typeof input.new_string === 'string') return cut(`${lines('-', input.old_string)}\n${lines('+', input.new_string)}`);
  if (typeof input.content === 'string') return cut(input.content);
  const left = Object.fromEntries(Object.entries(input).filter(([k]) => !['command', 'file_path', 'description'].includes(k)));
  return Object.keys(left).length ? cut(JSON.stringify(left, null, 2)) : undefined;
}

/** The three answers: yes, no, and what lies between (for this run, for this session …). */
export function answersOf(options: AttentionOption[]) {
  const no = options.find((o) => o.id === 'deny') ?? options.find((o) => o.style === 'danger');
  const yes = options.find((o) => o.style === 'primary' && o !== no) ?? options.find((o) => o !== no);
  return { yes, no, more: options.filter((o) => o !== yes && o !== no) };
}
