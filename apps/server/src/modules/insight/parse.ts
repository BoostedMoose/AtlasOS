// Reading the local model's answer. Models write almost-JSON: code fences, a sentence before the object,
// trailing commas, single quotes, Python literals, an answer cut off at the token limit. All of that is read;
// what cannot be read or does not fit the project is dropped, never guessed.

export interface AreaSuggestion { name: string; paths: string[]; summary?: string }
export interface RelationSuggestion { to: string; kind: string; why: string; reverse?: boolean }
export interface Answer {
  summary: string | null;
  areas: AreaSuggestion[] | null;
  relations: RelationSuggestion[];
  /** what was dropped and why, for the status view */
  dropped: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Turn almost-JSON into a value; null if there is no object in the text at all. */
export function lenientJson(text: string): unknown {
  let s = text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)(?:```|$)/.exec(s);
  if (fence && fence[1].includes('{')) s = fence[1];
  const start = s.indexOf('{');
  if (start < 0) return null;
  s = s.slice(start);
  try { return JSON.parse(s); } catch { /* repair below */ }

  let out = '';
  const stack: string[] = [];
  let quote: '"' | "'" | null = null;
  let esc = false;
  let complete = false;
  // the last point where everything before it is whole: after an opening bracket or before a comma
  let safe = { at: 0, stack: [] as string[] };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (esc) { esc = false; out += c; continue; }
      if (c === '\\') { esc = true; out += c; continue; }
      if (c === quote || (quote === '"' && c === '”')) { quote = null; out += '"'; continue; }
      if (c === '"') { out += '\\"'; continue; }
      if (c === '\n') { out += '\\n'; continue; }
      if (c === '\r') continue;
      if (c === '\t') { out += '\\t'; continue; }
      out += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; out += '"'; continue; }
    if (c === '“') { quote = '"'; out += '"'; continue; }
    if (c === '{' || c === '[') {
      stack.push(c === '{' ? '}' : ']');
      out += c;
      safe = { at: out.length, stack: [...stack] };
      continue;
    }
    if (c === '}' || c === ']') {
      out = out.replace(/,\s*$/, '');
      if (stack.length && stack[stack.length - 1] === c) stack.pop();
      out += c;
      if (!stack.length) { complete = true; break; }
      continue;
    }
    if (c === ',') { safe = { at: out.length, stack: [...stack] }; out += c; continue; }
    if (/[A-Za-z_$]/.test(c)) {
      const word = /^[A-Za-z_$][\w$-]*/.exec(s.slice(i))![0];
      const after = s.slice(i + word.length).trimStart();
      if (after.startsWith(':')) out += `"${word}"`;
      else out += ({ None: 'null', True: 'true', False: 'false', undefined: 'null', NaN: 'null' } as Record<string, string>)[word] ?? word;
      i += word.length - 1;
      continue;
    }
    if (c === '/' && s[i + 1] === '/') { const nl = s.indexOf('\n', i); i = nl < 0 ? s.length : nl; continue; }
    out += c;
  }
  const close = (text: string, open: string[]) => {
    let t = text.replace(/,\s*$/, '');
    for (let k = open.length - 1; k >= 0; k--) t = t.replace(/,\s*$/, '') + open[k];
    return t.replace(/,(\s*[}\]])/g, '$1');
  };
  const attempts = complete && !quote ? [out.replace(/,(\s*[}\]])/g, '$1')] : [];
  // cut off at the token limit: keep everything up to the last whole value and close the brackets
  if (!quote && !complete) attempts.push(close(out.replace(/:\s*$/, ': null'), stack));
  attempts.push(close(out.slice(0, safe.at), safe.stack));
  for (const a of attempts) {
    try { return JSON.parse(a); } catch { /* next */ }
  }
  return null;
}

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim().replace(/^["'`]+|["'`]+$/g, '');
  if (!t) return null;
  return t.length > max ? t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : t;
};

const KIND: Record<string, { kind: string; reverse?: boolean }> = {
  tests: { kind: 'tests' }, test: { kind: 'tests' }, tool: { kind: 'tests' }, test_tool: { kind: 'tests' }, tool_for: { kind: 'tests' },
  flashes: { kind: 'tests' }, flasher: { kind: 'tests' }, drives: { kind: 'tests' }, controls: { kind: 'tests' },
  tested_by: { kind: 'tests', reverse: true }, firmware_for: { kind: 'tests', reverse: true }, firmware: { kind: 'tests', reverse: true },
  uses: { kind: 'uses' }, client: { kind: 'uses' }, calls: { kind: 'uses' }, consumes: { kind: 'uses' }, used_by: { kind: 'uses', reverse: true }, serves: { kind: 'uses', reverse: true },
  depends: { kind: 'depends' }, depends_on: { kind: 'depends' }, requires: { kind: 'depends' }, dependency: { kind: 'depends' },
  hardware: { kind: 'hardware' }, same_hardware: { kind: 'hardware' }, shares_hardware: { kind: 'hardware' }, device: { kind: 'hardware' }, same_device: { kind: 'hardware' },
  protocol: { kind: 'protocol' }, same_protocol: { kind: 'protocol' }, shares_protocol: { kind: 'protocol' }, bus: { kind: 'protocol' },
  related: { kind: 'related' }, references: { kind: 'related' }, similar: { kind: 'related' },
};

export function normalizeKind(raw: unknown): { kind: string; reverse?: boolean } {
  const k = typeof raw === 'string' ? raw.toLowerCase().trim().replace(/[\s-]+/g, '_') : '';
  return KIND[k] ?? KIND[k.split(/[|/,]/)[0]] ?? { kind: 'related' };
}

export interface AnswerContext {
  /** project name or id from the catalogue → project id; undefined if it is not one */
  resolve(name: string): string | undefined;
  /** this project's id, so a relation to itself is dropped */
  self: string;
  /** whether a relative path exists in the listing the model was shown */
  pathExists(path: string): boolean;
  /** areas were asked for */
  wantAreas: boolean;
  /** the project's name, so a summary that only repeats it is dropped */
  name: string;
}

/** Read and check the model's answer for one project. */
export function parseAnswer(raw: string, ctx: AnswerContext): Answer {
  const dropped: string[] = [];
  let v = lenientJson(raw);
  if (Array.isArray(v) && isObj(v[0])) v = v[0];
  if (!isObj(v)) return { summary: null, areas: null, relations: [], dropped: ['the answer held no JSON object'] };
  if (isObj(v.project) && !('summary' in v)) v = { ...v.project, ...v };
  const o = v as Record<string, unknown>;

  let summary = text(o.summary ?? o.description ?? o.one_line ?? o.oneLine, 120);
  if (summary) {
    summary = summary.replace(new RegExp(`^${ctx.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(is|:|-|–)\\s*`, 'i'), '');
    summary = summary.charAt(0).toUpperCase() + summary.slice(1);
    if (summary.length < 8 || summary.toLowerCase() === ctx.name.toLowerCase()) { dropped.push(`summary "${summary}" says nothing`); summary = null; }
  }

  let areas: AreaSuggestion[] | null = null;
  const rawAreas = o.areas ?? o.area_split ?? o.split;
  if (ctx.wantAreas && Array.isArray(rawAreas)) {
    const used = new Set<string>();
    const list: AreaSuggestion[] = [];
    for (const a of rawAreas) {
      if (!isObj(a)) continue;
      const name = text(a.name ?? a.title, 40);
      const given = Array.isArray(a.paths) ? a.paths : typeof a.path === 'string' ? [a.path] : Array.isArray(a.folders) ? a.folders : [];
      const paths: string[] = [];
      for (const p of given) {
        if (typeof p !== 'string') continue;
        const clean = p.trim().replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');
        if (!clean || clean.includes('..') || /^[A-Za-z]:/.test(clean)) continue;
        if (!ctx.pathExists(clean)) { dropped.push(`area path ${clean} does not exist`); continue; }
        if (used.has(clean)) continue;
        used.add(clean);
        paths.push(clean);
      }
      if (!name || !paths.length) { if (name) dropped.push(`area "${name}" has no existing path`); continue; }
      const summaryText = text(a.summary ?? a.description, 80);
      list.push({ name, paths, ...(summaryText ? { summary: summaryText } : {}) });
    }
    if (list.length >= 2) areas = list.slice(0, 8);
    else if (rawAreas.length) dropped.push('fewer than two usable areas');
  }

  const relations: RelationSuggestion[] = [];
  const rawRels = Array.isArray(o.relations) ? o.relations : Array.isArray(o.links) ? o.links : [];
  for (const r of rawRels) {
    if (!isObj(r)) continue;
    const name = typeof r.to === 'string' ? r.to : typeof r.project === 'string' ? r.project : typeof r.name === 'string' ? r.name : '';
    const to = name ? ctx.resolve(name.trim()) : undefined;
    if (!to) { if (name) dropped.push(`relation to unknown project "${name}"`); continue; }
    if (to === ctx.self) continue;
    const why = text(r.why ?? r.reason ?? r.evidence ?? r.because, 160);
    if (!why) { dropped.push(`relation to ${name} without a reason`); continue; }
    const k = normalizeKind(r.kind ?? r.type ?? r.relation);
    if (relations.some((x) => x.to === to && x.kind === k.kind)) continue;
    relations.push({ to, kind: k.kind, why, ...(k.reverse ? { reverse: true } : {}) });
  }
  return { summary, areas, relations: relations.slice(0, 5), dropped };
}
