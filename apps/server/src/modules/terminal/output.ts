// What a terminal prints: the text that is kept, and the hidden note at the end of a command that says where the shell
// stands now (folder and environment), so the next command goes on from there.

/** Text of a terminal with positions counted from its beginning. Of very long output only the end is kept. */
export class OutputLog {
  text = '';
  /** position of the first character still kept */
  kept = 0;
  private max: number;

  constructor(max: number) { this.max = max; }

  get end() { return this.kept + this.text.length; }

  add(text: string) {
    this.text += text;
    // cut seldom, not on every line
    if (this.text.length > this.max * 1.5) this.drop(this.text.length - this.max);
  }

  private drop(n: number) {
    // not through the middle of a line, unless the line is endless
    const line = this.text.indexOf('\n', n);
    const cut = line >= 0 && line - n < 2000 ? line + 1 : n;
    this.text = this.text.slice(cut);
    this.kept += cut;
  }

  /** The text from a position on, at most `max` characters of it: the last ones for a reader who begins, else the next ones. */
  read(from: number | undefined, max: number): { from: number; text: string } {
    const start = from === undefined ? Math.max(this.kept, this.end - max) : Math.min(Math.max(from, this.kept), this.end);
    return { from: start, text: this.text.slice(start - this.kept, start - this.kept + max) };
  }
}

/** Splits what a shell writes into what the owner sees and the note between two marks. The mark is random for each command. */
export class NoteFilter {
  note?: string;
  private held = '';
  private inside = false;
  private mark: string;
  private show: (text: string) => void;

  constructor(mark: string, show: (text: string) => void) { this.mark = mark; this.show = show; }

  push(text: string) {
    let rest = this.held + text;
    this.held = '';
    for (;;) {
      const i = rest.indexOf(this.mark);
      if (i < 0) break;
      if (this.inside) this.note = rest.slice(0, i); else if (i) this.show(rest.slice(0, i));
      this.inside = !this.inside;
      rest = rest.slice(i + this.mark.length);
    }
    if (this.inside) { this.held = rest; return; }
    // the last characters may be the beginning of a mark
    let n = Math.min(this.mark.length - 1, rest.length);
    while (n && !this.mark.startsWith(rest.slice(-n))) n--;
    this.held = n ? rest.slice(-n) : '';
    if (rest.length > n) this.show(n ? rest.slice(0, -n) : rest);
  }

  /** Nothing more comes: show what was held back. */
  end() {
    if (!this.inside && this.held) this.show(this.held);
    this.held = '';
  }
}
