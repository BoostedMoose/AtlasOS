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

interface Schema { type?: string; enum?: Json[]; minimum?: number; maximum?: number; properties?: Record<string, Schema>; additionalProperties?: boolean | object }
const isObj = (v: unknown): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v);

/** What a single value has to be, when it is not that; a small model likes to write numbers and switches as text. */
function misfit(s: Schema | undefined, v: Json): string | undefined {
  if (s?.enum) return s.enum.includes(v) ? undefined : `one of ${s.enum.map((x) => JSON.stringify(x)).join(', ')}`;
  if (s?.type === 'string') return typeof v === 'string' ? undefined : 'text';
  if (s?.type === 'boolean') return typeof v === 'boolean' ? undefined : 'true or false';
  if (s?.type === 'array') return Array.isArray(v) ? undefined : 'a list';
  if (s?.type !== 'number' && s?.type !== 'integer') return undefined;
  const fits = typeof v === 'number' && (s.type === 'number' || Number.isInteger(v)) && v >= (s.minimum ?? -Infinity) && v <= (s.maximum ?? Infinity);
  return fits ? undefined : `${s.type === 'integer' ? 'a whole number' : 'a number'}${s.minimum !== undefined ? ` from ${s.minimum}` : ''}${s.maximum !== undefined ? ` up to ${s.maximum}` : ''}`;
}

/** Atlas names only the settings to change: they go into the section as it is, and one the section does not have is
 *  refused with those it has. (The settings page sends a whole section, which replaces the old one.) */
export function withChanges(schema: Schema | undefined, name: string, before: Json | undefined, value: Json): Json {
  if (!isObj(value)) {
    if (schema?.type === 'object' || isObj(before)) throw new Error(`"${name}" has several settings: ${Object.keys(schema?.properties ?? {}).join(', ')}. Name the ones to change.`);
    const wrong = misfit(schema, value);
    if (wrong) throw new Error(`"${name}" must be ${wrong}, not ${JSON.stringify(value)}.`);
    return value;
  }
  if (schema?.type && schema.type !== 'object') throw new Error(`"${name}" must be ${misfit(schema, value)}, not ${JSON.stringify(value)}.`);
  const out: Record<string, Json> = isObj(before) ? { ...before } : {};
  for (const [k, v] of Object.entries(value)) {
    const known = schema?.properties?.[k];
    if (schema?.properties && !known && !(schema.additionalProperties && typeof schema.additionalProperties === 'object')) {
      throw new Error(`"${name}" has no setting "${k}". It has: ${Object.keys(schema.properties).join(', ')}.`);
    }
    out[k] = withChanges(known ?? (isObj(schema?.additionalProperties) ? schema.additionalProperties as Schema : undefined), k, out[k], v);
  }
  return out;
}

/** The section that has a setting of this name, for the answer to a wrong guess. */
export const sectionsWith = (schema: Schema | undefined, key: string) => Object.entries(schema?.properties ?? {}).filter(([, s]) => s.properties?.[key]).map(([k]) => k);
