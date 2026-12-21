// Tool-call arguments from a local model are JSON most of the time and almost-JSON sometimes.
// parseArgs fixes what can be fixed without guessing (code fences, trailing commas, Python literals,
// single quotes, unquoted keys, raw newlines in strings, missing closing brackets, text after the object,
// a JSON string that holds the JSON). A value that was cut off mid-string is not guessed: that is an error
// the caller hands back to the model.
import type { Json } from '@atlas/protocol';

export type ArgsResult =
  | { ok: true; value: Record<string, Json>; repaired: boolean }
  | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);

function tryParse(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** Rewrites almost-JSON into JSON. Returns null when the text was cut off inside a string. */
export function repairJson(input: string): string | null {
  let s = input.trim();
  const fence = /^```[a-zA-Z]*\s*([\s\S]*?)\s*```$/.exec(s);
  if (fence) s = fence[1].trim();
  const start = s.search(/[{[]/);
  if (start > 0) s = s.slice(start);
  else if (start < 0 && /^["'a-zA-Z_]/.test(s) && /:/.test(s)) s = `{${s}}`;

  let out = '';
  const stack: string[] = [];
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let i = 0;
  for (; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (escaped) {
        escaped = false;
        if (c === "'") out += "'";
        else if ('"\\/bfnrtu'.includes(c)) out += '\\' + c;
        else out += '\\\\' + c;
        continue;
      }
      if (c === '\\') { escaped = true; continue; }
      if (c === quote) { quote = null; out += '"'; continue; }
      if (c === '"') { out += '\\"'; continue; }
      if (c === '\n') { out += '\\n'; continue; }
      if (c === '\r') { out += '\\r'; continue; }
      if (c === '\t') { out += '\\t'; continue; }
      out += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; out += '"'; continue; }
    if (c === '{' || c === '[') { stack.push(c === '{' ? '}' : ']'); out += c; continue; }
    if (c === '}' || c === ']') {
      out = out.replace(/,\s*$/, '');
      if (stack.length && stack[stack.length - 1] === c) stack.pop();
      out += c;
      if (!stack.length) { i++; break; }
      continue;
    }
    if (/[A-Za-z_$]/.test(c) && !/[\d.]$/.test(out)) {
      const word = /^[A-Za-z_$][\w$-]*/.exec(s.slice(i))![0];
      const rest = s.slice(i + word.length);
      if (/^\s*:/.test(rest) && stack[stack.length - 1] === '}') out += JSON.stringify(word);
      else if (word === 'True' || word === 'true') out += 'true';
      else if (word === 'False' || word === 'false') out += 'false';
      else if (word === 'None' || word === 'null' || word === 'undefined') out += 'null';
      else out += JSON.stringify(word);
      i += word.length - 1;
      continue;
    }
    out += c;
  }
  if (quote || /:\s*$/.test(out)) return null;
  out = out.replace(/,\s*$/, '');
  while (stack.length) out += stack.pop();
  return out;
}

/** Parse the arguments of one tool call into an object, repairing safe mistakes. */
export function parseArgs(raw: string | undefined | null): ArgsResult {
  const text = (raw ?? '').trim();
  if (!text) return { ok: true, value: {}, repaired: false };
  const direct = tryParse(text);
  if (direct.ok) {
    let v = direct.value;
    let repaired = false;
    if (typeof v === 'string') {
      const inner = tryParse(v);
      if (inner.ok) { v = inner.value; repaired = true; }
    }
    if (isObject(v)) return { ok: true, value: v, repaired };
    return { ok: false, error: `The arguments must be a JSON object, got ${Array.isArray(v) ? 'an array' : typeof v}.` };
  }
  const fixed = repairJson(text);
  if (fixed === null) return { ok: false, error: 'The arguments were cut off before a value was complete. Send the call again with complete JSON.' };
  const again = tryParse(fixed);
  if (!again.ok) return { ok: false, error: `The arguments are not valid JSON and could not be repaired: ${text.slice(0, 200)}` };
  if (!isObject(again.value)) return { ok: false, error: 'The arguments must be a JSON object.' };
  return { ok: true, value: again.value, repaired: true };
}
