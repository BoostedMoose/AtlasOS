// The settings in words, for Atlas to show and explain: what there is, how it stands, what it does and where the owner
// finds it. What there is comes from harness/config.schema.json, so a new setting is known here by itself.
import type { Json } from '@atlas/protocol';
import { OWNER_SECTIONS } from './actions.ts';

export interface Setting {
  type?: string; description?: string; default?: Json; enum?: Json[]; minimum?: number; maximum?: number;
  properties?: Record<string, Setting>; items?: Setting; additionalProperties?: boolean | object;
}
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** the page of the settings that has a section */
const PAGES: Record<string, string> = {
  server: 'Access', machine: 'Machines', machines: 'Machines', places: 'Folders', apps: 'Apps', providers: 'Models', core: 'Atlas', web: 'Atlas',
  gateway: 'Connections', connections: 'Connections', knowledge: 'Knowledge', resources: 'Resources', editor: 'Folders', git: 'Folders',
  terminal: 'Access', storage: 'Storage', agents: 'Agents & chats', notifications: 'Notifications', desktop: 'Advanced',
};
const ELSEWHERE = 'Not among these: the rules for agents (Settings → Rules), password and devices (Settings → Access), and what each browser keeps for itself, such as "Enter sends" (Settings → Agents & chats → On this device). Only the owner changes those, there.';

const SECRET = /pass|secret|token(?!s)|api.?key|credential|cookie|authorization|^env$|^headers$/i;
/** Keys and passwords somebody wrote into a command line or an address are not shown. */
export function hideSecrets(v: unknown, key = ''): unknown {
  if (SECRET.test(key) && v !== '' && typeof v !== 'number' && typeof v !== 'boolean' && v != null) return '(hidden)';
  if (typeof v === 'string') {
    return v.replace(/(\/\/)[^/\s@]+@/g, '$1(hidden)@')
      .replace(/((?:pass(?:word|wd)?|secret|token|api[-_]?key|authorization|bearer)["']?(?:\s*[=:]\s*|\s+))("[^"]*"|'[^']*'|[^\s&"']+)/gi, '$1(hidden)');
  }
  if (Array.isArray(v)) return v.map((x) => hideSecrets(x));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hideSecrets(x, k)]));
  return v;
}

interface Leaf { path: string[]; spec: Setting; value: unknown; set: boolean }
function leaves(spec: Setting, value: unknown, file: unknown, path: string[]): Leaf[] {
  if (spec.properties) return Object.entries(spec.properties).flatMap(([k, s]) => leaves(s, isObj(value) ? value[k] : undefined, isObj(file) ? file[k] : undefined, [...path, k]));
  return [{ path, spec, value, set: file !== undefined }];
}

function shown(l: Leaf, max: number): string {
  const v = OWNER_SECTIONS.has(l.path[0]) && Array.isArray(l.value) ? l.value.map((x) => (isObj(x) ? { name: x.name, enabled: x.enabled } : '?')) : hideSecrets(l.value, l.path.at(-1));
  if (v === undefined) return 'not set';
  const text = JSON.stringify(v);
  if (text.length <= max) return text;
  return Array.isArray(v) ? `${v.length} entries${max > 200 ? `: ${text.slice(0, max)}…` : ''}` : `${text.slice(0, max)}…`;
}

const about = (l: Leaf) => {
  const s = l.spec, range = [s.minimum !== undefined && `from ${s.minimum}`, s.maximum !== undefined && `up to ${s.maximum}`].filter(Boolean).join(' ');
  return [
    `${l.path.join('.')} = ${shown(l, 1200)}${l.set ? '' : ' (nobody has changed it)'}`,
    s.description && `  ${s.description}`,
    `  ${[s.enum ? `one of: ${s.enum.map((x) => JSON.stringify(x)).join(', ')}` : s.type, range, s.default !== undefined && `normally ${JSON.stringify(s.default)}`].filter(Boolean).join('; ')}`,
    s.items?.properties && `  each entry has: ${Object.entries(s.items.properties).map(([k, x]) => `${k}${x.description ? ` (${x.description.replace(/\.$/, '')})` : ''}`).join('; ')}`,
  ].filter(Boolean).join('\n');
};
const place = (section: string) => `${PAGES[section] ? `Settings → ${PAGES[section]}` : 'the settings file, Settings → Advanced'}${OWNER_SECTIONS.has(section) ? ', where only the owner changes it' : ''}`;

/** what Atlas can take in at once (its tool results are cut at 5000) */
const ROOM = 4700;
const fitted = (text: string) => (text.length <= ROOM ? text : `${text.slice(0, text.lastIndexOf('\n', ROOM))}\n… there is more: name a single section or setting.`);

/** All settings with their values; or, with a name (core, core.language) or a word to look for, the ones meant, explained. */
export function explain(schema: Setting, value: unknown, file: unknown, name = ''): string { return fitted(say(schema, value, file, name)); }

function say(schema: Setting, value: unknown, file: unknown, name: string): string {
  const sections = Object.entries(schema.properties ?? {}).filter(([k]) => !k.startsWith('$'));
  const all = sections.map(([k, s]) => ({ k, s, list: leaves(s, isObj(value) ? value[k] : undefined, isObj(file) ? file[k] : undefined, [k]) }));
  const want = name.trim().toLowerCase().replace(/\s*(?:›|→|>|\/)\s*/g, '.');
  if (!want) {
    return [...all.map(({ k, list }) => `${k} (${place(k)}): ${list.map((l) => `${l.path.slice(1).join('.') || k} = ${shown(l, 60)}`).join(', ')}`), ELSEWHERE].join('\n');
  }
  const path = (l: Leaf) => l.path.join('.').toLowerCase();
  const words = want.split(/[\s.]+/).filter(Boolean);
  const pick = (ok: (l: Leaf) => boolean) => all.map((x) => ({ ...x, list: x.list.filter(ok) })).filter((x) => x.list.length);
  // the very one or a group, else by the names, else by what is said about them
  const found = [(l: Leaf) => path(l) === want || path(l).startsWith(`${want}.`), (l: Leaf) => words.every((w) => path(l).includes(w)), (l: Leaf) => words.every((w) => `${path(l)} ${l.spec.description ?? ''}`.toLowerCase().includes(w))]
    .map(pick).find((x) => x.length);
  if (!found) return `No setting is called or described like "${name}". Call this without a name for the whole list. ${ELSEWHERE}`;
  return found.map(({ k, s, list }) => `Section "${k}" (${place(k)}): ${s.description ?? ''}\n${s.properties ? list.map(about).join('\n') : about({ ...list[0], spec: { ...s, description: undefined } })}`).join('\n\n');
}
