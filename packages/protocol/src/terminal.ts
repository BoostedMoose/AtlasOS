// The owner's terminal: a line-based shell session per tab. Only the owner's signed-in browsers read any of this.

export type ShellId = 'powershell' | 'gitbash' | 'bash' | 'sh';

export interface TerminalShell { id: ShellId; name: string }

/** One command of a terminal. Its output is the part of the session's text from `at` to `end`. */
export interface TerminalCommand {
  id: number;
  command: string;
  /** the folder it ran in */
  cwd: string;
  startedAt: number;
  endedAt?: number;
  /** exit code; null: it was ended from outside or never started */
  code?: number | null;
  /** the owner ended it with Ctrl+C */
  stopped?: boolean;
  /** where its output begins and ends, in characters since the terminal was opened */
  at: number;
  end?: number;
}

export interface TerminalInfo {
  id: string;
  title: string;
  shell: ShellId;
  /** the folder the next command runs in */
  cwd: string;
  /** the project that folder lies in */
  project?: string;
  createdAt: number;
  /** the command that runs now */
  running?: { id: number; startedAt: number };
  /** finished commands left this many processes running */
  background?: number;
}

/** What happened in a terminal since a position. */
export interface TerminalRead {
  /** the terminal was ended, by the owner, after a long time without use, or with the server */
  gone?: boolean;
  info?: TerminalInfo;
  commands: TerminalCommand[];
  /** position of the first character of `text`: later than asked for when older output was dropped */
  from: number;
  text: string;
  /** ask from here next time */
  next: number;
  /** output before this position is no longer kept */
  kept: number;
  /** changes with everything that happens here; hand it back to wait for the next change */
  rev: number;
}

export interface TerminalList {
  enabled: boolean;
  shells: TerminalShell[];
  /** how many terminals may be open at once */
  limit: number;
  terminals: TerminalInfo[];
}

/** A command that deletes, pushes, rewrites history … is not started before the owner has said "Run anyway". */
export type TerminalRun = { started: number } | { confirm: string[] };

export interface TerminalTask { name: string; /** what is typed for it */ command: string; /** what it does, from the file */ detail: string; from: 'package.json' | 'Makefile' }
export interface TerminalTasks { folder: string; tasks: TerminalTask[] }
