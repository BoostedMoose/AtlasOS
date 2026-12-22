// What Atlas may draw into the artifact tile: the sheet templates, with a look at the content first, so that a model
// that got the format wrong hears about it instead of the owner seeing an empty drawing.
import type { Json, SheetTemplate } from '@atlas/protocol';

/** content of each template in one line, for the tool description (the full formats: harness/sheets/README.md) */
export const FORMATS: Partial<Record<SheetTemplate, string>> = {
  flowchart: '{nodes:[{id,label,kind?:start|step|decision|end}],edges:[{from,to,label?}]}',
  block: '{blocks:[{id,label,detail?,group?}],links:[{from,to,label?}],groups?:[{id,label}]}',
  table: '{columns:["…"],rows:[["…"]]}',
  timeline: '{items:[{title,when?,note?,status?:done|now|next}]}',
  structure: '{root?,items:[{path:"a/b",note?}]}',
  chart: '{type:line|bar|stacked,x:["…"],unit?,series:[{name,values:[1]}]}',
  notes: 'Markdown text',
};
export const DRAWN = Object.keys(FORMATS) as SheetTemplate[];

type Obj = Record<string, Json>;
const isObj = (v: Json | undefined): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** The content ready to draw, or what is wrong with it. */
export function checkDrawing(template: string, given: Json | undefined): { content: Json } | { problem: string } {
  const format = FORMATS[template as SheetTemplate];
  if (!format) return { problem: `"template" must be one of: ${DRAWN.join(', ')}.` };
  let content = given;
  // small models like to send the object as a text
  if (typeof content === 'string' && template !== 'notes') try { content = JSON.parse(content) as Json; } catch { /* said below */ }
  const wrong = (what: string) => ({ problem: `${what} The content of a ${template} is ${format}` });
  if (template === 'notes') {
    const text = isObj(content) ? content.text ?? content.content ?? content.markdown : content;
    return typeof text === 'string' && text.trim() ? { content: text } : wrong('There is no text.');
  }
  if (!isObj(content)) return wrong('"content" must be an object.');
  const list = (key: string) => (Array.isArray((content as Obj)[key]) ? ((content as Obj)[key] as Json[]) : []);
  if (template === 'chart' && list('charts').length) return { content };
  const need = { flowchart: ['nodes'], block: ['blocks'], table: ['columns', 'rows'], timeline: ['items'], structure: ['items'], chart: ['series'] }[template] ?? [];
  for (const key of need) if (!list(key).length) return wrong(`"${key}" is missing or empty.`);
  if (template === 'flowchart' || template === 'block') {
    const [boxes, lines] = template === 'flowchart' ? ['nodes', 'edges'] : ['blocks', 'links'];
    const ids = new Set(list(boxes).map((n) => (isObj(n) ? String(n.id ?? '') : '')));
    if (ids.has('')) return wrong(`Every entry of "${boxes}" needs an "id".`);
    for (const e of list(lines)) for (const end of ['from', 'to']) {
      const id = isObj(e) ? String(e[end] ?? '') : '';
      if (!ids.has(id)) return wrong(`"${lines}" points to "${id}", which is no id in "${boxes}".`);
    }
  }
  return { content };
}
