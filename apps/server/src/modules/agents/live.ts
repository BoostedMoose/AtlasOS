// A step of a run whose text is still being written (reasoning, a reply): shown with its first words, then
// updated in place a few times per second, so the run can be read while the model writes.
import type { Item } from '@atlas/protocol';
import type { RunContext } from '../../kernel/services.ts';

const EVERY_MS = 300;

export class LiveItem {
  private run: Pick<RunContext, 'emit' | 'update'>;
  private type: 'assistant' | 'thinking';
  private item?: Item;
  private text = '';
  private last = 0;
  private timer?: NodeJS.Timeout;

  constructor(run: Pick<RunContext, 'emit' | 'update'>, type: 'assistant' | 'thinking') {
    this.run = run;
    this.type = type;
  }

  push(delta: string) {
    this.text += delta;
    if (!this.item) {
      if (!this.text.trim()) return;
      this.last = Date.now();
      this.item = this.run.emit({ type: this.type, text: this.text });
      return;
    }
    if (Date.now() - this.last >= EVERY_MS) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), EVERY_MS);
  }

  private flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.last = Date.now();
    if (this.item) { this.item.text = this.text; this.run.update(this.item); }
  }

  /** The text is complete. `text` replaces what was streamed; without it the streamed text stands. */
  finish(text?: string) {
    const changed = text !== undefined && text !== this.text;
    if (text !== undefined) this.text = text;
    if (this.item) { if (changed || this.timer) this.flush(); }
    else if (this.text.trim()) this.item = this.run.emit({ type: this.type, text: this.text });
  }
}
