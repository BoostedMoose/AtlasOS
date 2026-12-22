// The partial messages of a Claude session → thinking and assistant steps that grow while Claude writes.
// Claude Code sends every finished block once more as a whole message; that one settles the text.
import type { RunContext } from '../../kernel/services.ts';
import { LiveItem } from '../agents/live.ts';

type Kind = 'thinking' | 'assistant';

export class LiveBlocks {
  private run: Pick<RunContext, 'emit' | 'update'>;
  private byIndex = new Map<number, LiveItem>();
  /** blocks still waiting for their finished version, oldest first */
  private open: Record<Kind, LiveItem[]> = { thinking: [], assistant: [] };

  constructor(run: Pick<RunContext, 'emit' | 'update'>) {
    this.run = run;
  }

  /** One streaming event of the Messages API. Returns the kind of a block that starts. */
  event(ev: any): Kind | undefined {
    switch (ev?.type) {
      case 'message_start':
        this.close(); // left over from an attempt that broke off
        return undefined;
      case 'content_block_start': {
        const b = ev.content_block ?? {};
        const kind: Kind | undefined = b.type === 'thinking' ? 'thinking' : b.type === 'text' ? 'assistant' : undefined;
        if (!kind) return undefined;
        const live = new LiveItem(this.run, kind);
        this.byIndex.set(ev.index, live);
        this.open[kind].push(live);
        const first = kind === 'thinking' ? b.thinking : b.text;
        if (typeof first === 'string' && first) live.push(first);
        return kind;
      }
      case 'content_block_delta': {
        const d = ev.delta ?? {};
        const t = d.type === 'thinking_delta' ? d.thinking : d.type === 'text_delta' ? d.text : undefined;
        if (typeof t === 'string' && t) this.byIndex.get(ev.index)?.push(t);
        return undefined;
      }
      default:
        return undefined;
    }
  }

  /** The finished block arrived. An empty thinking block (its text is withheld) shows nothing. */
  settle(kind: Kind, text: string) {
    const live = this.open[kind].shift() ?? new LiveItem(this.run, kind);
    live.finish(text.trim() ? text : undefined);
  }

  /** Nothing more comes for the blocks still open: keep what was written. */
  close() {
    for (const list of [this.open.thinking, this.open.assistant]) for (const l of list.splice(0)) l.finish();
    this.byIndex.clear();
  }
}
