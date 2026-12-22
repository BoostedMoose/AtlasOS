// A connected service can bring tools of its own. When Atlas calls one, the answer ends there, the service runs it and
// asks again with the whole conversation. What Atlas did itself before that call is not in it, because the service only
// knows its own part. It is kept here for a while and put back, so Atlas does not do the same thing twice.
import type { ChatMessage } from '../../kernel/services.ts';

const TTL_MS = 30 * 60_000;
/** answers kept per service, so one of them cannot push out what belongs to another */
const PER_SERVICE = 40;

export interface Before {
  /** Atlas's own calls and their results before this one */
  steps: ChatMessage[];
  /** what Atlas wrote along with the call, and all the service got to read in that answer */
  content: string;
  shown: string;
  /** the time Atlas was told, kept so the conversation stays the same word for word */
  now: string;
  /** own calls made for this question so far, with their results */
  done: [string, string][];
}

interface Kept extends Before { service: string; ids: string[]; at: number }

export class Handed {
  private kept: Kept[] = [];
  private now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }

  keep(service: string, ids: string[], before: Before) {
    this.kept = this.kept.filter((k) => this.now() - k.at < TTL_MS);
    this.kept.push({ ...before, service, ids, at: this.now() });
    const own = this.kept.filter((k) => k.service === service);
    if (own.length > PER_SERVICE) {
      const drop = own.reduce((a, b) => (b.at < a.at ? b : a));
      this.kept = this.kept.filter((k) => k !== drop);
    }
  }

  /** The conversation with Atlas's own steps back in their places, and what counts for the question being answered. */
  restore(service: string, messages: ChatMessage[]): { messages: ChatMessage[]; now?: string; done: Map<string, string> } {
    const out: ChatMessage[] = [];
    const used = new Set<Kept>();
    let now: string | undefined;
    let done = new Map<string, string>();
    for (const m of messages) {
      // a new question may want the same thing done again
      if (m.role === 'user') { now = undefined; done = new Map(); }
      const k = m.tool_calls && this.kept.find((x) => x.service === service && this.now() - x.at < TTL_MS && m.tool_calls!.some((c) => x.ids.includes(c.id)));
      if (!k || used.has(k)) { out.push(m); continue; }
      used.add(k);
      k.at = this.now();
      now = k.now;
      for (const [call, result] of k.done) done.set(call, result);
      const said = m.content.trim();
      out.push(...k.steps, { ...m, content: !said || said === k.shown ? k.content : m.content });
    }
    return { messages: out, now, done };
  }
}
