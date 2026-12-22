// What a new value would change against the old one, line by line and in plain words, for the owner to read before saying yes.
import type { Json } from '@atlas/protocol';

function flat(v: Json | undefined, at = '', out = new Map<string, string>()): Map<string, string> {
  if (v && typeof v === 'object') {
    const entries = Array.isArray(v)
      ? v.map((x, i) => [x && typeof x === 'object' && !Array.isArray(x) && typeof x.id === 'string' ? x.id : String(i + 1), x] as const)
      : Object.entries(v);
    for (const [k, x] of entries) flat(x, at ? `${at} › ${k}` : k, out);
  } else if (v !== undefined) out.set(at || 'value', JSON.stringify(v));
  return out;
}

export function changes(before: Json | undefined, after: Json | undefined, max = 40): string {
  const [a, b] = [flat(before), flat(after)];
  const lines: string[] = [];
  // what would be lost comes first: a new value replaces the whole old one
  for (const [k, v] of a) if (!b.has(k)) lines.push(`- ${k}: ${v} is removed`);
  for (const [k, v] of b) if (!a.has(k)) lines.push(`+ ${k}: ${v}`); else if (a.get(k) !== v) lines.push(`~ ${k}: ${a.get(k)} → ${v}`);
  if (!lines.length) return 'Nothing would change.';
  return lines.length > max ? `${lines.slice(0, max).join('\n')}\n… and ${lines.length - max} more changes` : lines.join('\n');
}

interface Schema { type?: string; properties?: Record<string, Schema>; additionalProperties?: boolean | object }
const isObj = (v: unknown): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Atlas names only the settings to change: they go into the section as it is, and one the section does not have is
 *  refused with those it has. (The settings page sends a whole section, which replaces the old one.) */
export function withChanges(schema: Schema | undefined, name: string, before: Json | undefined, value: Json): Json {
  if (!isObj(value)) {
    if (schema?.type === 'object' || isObj(before)) throw new Error(`"${name}" has several settings: ${Object.keys(schema?.properties ?? {}).join(', ')}. Name the ones to change.`);
    return value;
  }
  const out: Record<string, Json> = isObj(before) ? { ...before } : {};
  for (const [k, v] of Object.entries(value)) {
    const known = schema?.properties?.[k];
    if (schema?.properties && !known && !(schema.additionalProperties && typeof schema.additionalProperties === 'object')) {
      throw new Error(`"${name}" has no setting "${k}". It has: ${Object.keys(schema.properties).join(', ')}.`);
    }
    out[k] = isObj(v) ? withChanges(known, k, out[k], v) : v;
  }
  return out;
}

/** The section that has a setting of this name, for the answer to a wrong guess. */
export const sectionsWith = (schema: Schema | undefined, key: string) => Object.entries(schema?.properties ?? {}).filter(([, s]) => s.properties?.[key]).map(([k]) => k);
