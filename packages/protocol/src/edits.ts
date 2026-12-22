// Changes to a text as Atlas proposes them: pieces to replace. The server checks them against the file, the browser
// applies them to the text in front of the owner, which may hold changes that are not saved yet.

export interface TextEdit {
  /** a piece of the text, exactly as it is there and only once; empty: `new` goes to the end */
  old: string;
  new: string;
}

/** The text after the edits, or what does not fit, in words for whoever proposed them. */
export function applyEdits(text: string, edits: TextEdit[]): { text: string } | { problem: string } {
  let out = text;
  for (const [i, e] of edits.entries()) {
    const which = edits.length > 1 ? `Edit ${i + 1}: ` : '';
    const from = e.old.replace(/\r\n?/g, '\n'), to = e.new.replace(/\r\n?/g, '\n');
    if (!from) { out += (out && !out.endsWith('\n') && !to.startsWith('\n') ? '\n' : '') + to; continue; }
    const at = out.indexOf(from);
    if (at < 0) return { problem: `${which}the text to replace is not in the file exactly like this: "${from.slice(0, 80)}"` };
    if (out.indexOf(from, at + 1) >= 0) return { problem: `${which}the text to replace is in the file more than once: "${from.slice(0, 80)}". Take more of the lines around it.` };
    out = out.slice(0, at) + to + out.slice(at + from.length);
  }
  return out === text ? { problem: 'The edits change nothing.' } : { text: out };
}
