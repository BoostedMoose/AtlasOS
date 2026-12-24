// What the browser knows of a terminal: the text from the answers of `terminal.read`, joined by position, and which part
// of it belongs to which command. Pure, so that gaps, repeats and dropped output can be tested.
import type { TerminalCommand, TerminalInfo, TerminalRead } from '@atlas/protocol';

export interface Feed {
  info?: TerminalInfo;
  commands: TerminalCommand[];
  /** position of the first character of `text` */
  from: number;
  text: string;
  /** output before this is gone on the server too */
  kept: number;
  rev: number;
}

export const EMPTY: Feed = { commands: [], from: 0, text: '', kept: 0, rev: 0 };
export const nextOf = (f: Feed) => f.from + f.text.length;

export function join(f: Feed, r: TerminalRead): Feed {
  const end = nextOf(f);
  // nothing known yet, or output was dropped while nobody read it: begin where the answer begins
  const fits = f.text !== '' && r.from <= end && r.from >= f.from;
  let from = fits ? f.from : r.from, text = fits ? f.text.slice(0, r.from - f.from) + r.text : r.text;
  if (from < r.kept) { text = text.slice(r.kept - from); from = r.kept; }
  return { info: r.info, commands: r.commands, from, text, kept: r.kept, rev: r.rev };
}

export interface Block {
  command: TerminalCommand;
  /** what it printed, and what it left running printed until the next command */
  output: string;
  /** only what belongs to its result; undefined while it runs or when its beginning is missing */
  result?: string;
  /** characters at its beginning that are not here; `lost`: they are gone for good */
  missing: number;
  lost: boolean;
}

export function blocks(f: Feed): Block[] {
  return f.commands.map((command, i) => {
    const end = f.commands[i + 1]?.at ?? nextOf(f);
    const part = (to: number) => f.text.slice(Math.max(0, command.at - f.from), Math.max(0, to - f.from));
    const missing = Math.max(0, Math.min(end, f.from) - command.at);
    return { command, output: part(end), ...(command.end !== undefined ? { result: part(command.end) } : {}), missing, lost: missing > 0 && command.at < f.kept };
  });
}
