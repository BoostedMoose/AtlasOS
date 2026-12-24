// Autonomous Loop (its name for the owner; "free hand" and `free` in the code): the owner lets one agent run work in its project without asking for each step. Which kinds of action
// that covers is a setting (harness/policy.json → freeHand); the kinds are named here for the server and the web app.

/** allow: without asking. ask: the owner is asked each time. never: refused. */
export type FreeLevel = 'allow' | 'ask' | 'never';

export interface FreeAction { id: string; label: string; help: string; level: FreeLevel }

/** Kinds of action, with what a free hand covers unless the owner says otherwise. */
export const FREE_ACTIONS: readonly FreeAction[] = [
  { id: 'edit', label: 'Change files', help: 'Create and change files in the project.', level: 'allow' },
  { id: 'run', label: 'Run builds, tests and scripts', help: 'Includes scripts the agent wrote itself: AtlasOS cannot see everything a program does.', level: 'allow' },
  { id: 'deps', label: 'Install dependencies', help: 'The packages of the project, inside the project.', level: 'allow' },
  { id: 'network', label: 'Use the internet', help: 'Search, read pages, download files.', level: 'allow' },
  { id: 'commit', label: 'Commit and branch', help: 'Commit, create and switch branches, merge, fetch.', level: 'allow' },
  { id: 'tag', label: 'Set Git tags', help: 'Create tags, also through npm version.', level: 'ask' },
  { id: 'push', label: 'Push to a remote', help: 'To the remotes the project has. Force pushes also need “Discard work”.', level: 'ask' },
  { id: 'discard', label: 'Discard work or rewrite Git history', help: 'Reset, rebase, amend, clean, delete branches and tags, force push.', level: 'ask' },
  { id: 'delete', label: 'Delete files', help: 'Files in the project. Build output may always be deleted.', level: 'ask' },
  { id: 'move', label: 'Move or rename files', help: 'Inside the project.', level: 'ask' },
  { id: 'publish', label: 'Publish or deploy', help: 'Publish packages and images, run deploy scripts.', level: 'ask' },
  { id: 'github', label: 'Change things on GitHub', help: 'Pull requests, issues, releases and workflows.', level: 'ask' },
  { id: 'send', label: 'Send data to a server', help: 'Uploads and requests that carry data out.', level: 'ask' },
  { id: 'containers', label: 'Run and remove containers', help: 'Docker and Podman. Containers can reach outside the project.', level: 'ask' },
  { id: 'process', label: 'Stop processes', help: 'AtlasOS cannot tell which ones belong to the task.', level: 'ask' },
  { id: 'remote', label: 'Work on other machines', help: 'ssh, scp, rsync and the like.', level: 'ask' },
  { id: 'install', label: 'Install programs', help: 'Software for the whole computer or your user account.', level: 'ask' },
  { id: 'readOther', label: 'Read other projects', help: 'Places that are “on request” stay closed.', level: 'ask' },
  { id: 'tools', label: 'Use other tools', help: 'Tools AtlasOS does not know, such as those of MCP servers.', level: 'ask' },
  { id: 'unknown', label: 'Run commands AtlasOS cannot judge', help: 'Unknown programs and commands put together at run time.', level: 'ask' },
];

/** What no general rule opens: the owner allows it from a question, for the rest of that one run. */
export const RUN_ACTIONS: readonly FreeAction[] = [
  { id: 'readOutside', label: 'Read outside the project', help: 'Other projects and folders AtlasOS has no place for. Keys and places that are “on request” stay closed.', level: 'ask' },
  { id: 'writeOutside', label: 'Write outside the project', help: 'The harness, settings, keys and the code that checks the rules stay yours.', level: 'ask' },
];

/** A rule for single commands. ask and never hold for everything that begins with `match`; allow for exactly this
 *  command, or for all that begins with it when it ends with *. */
export interface FreeCommand { match: string; do: FreeLevel }

export interface FreeRules {
  /** by id of FREE_ACTIONS */
  rules?: Record<string, FreeLevel>;
  commands?: FreeCommand[];
}

/** On a session: the owner gave this run a free hand. */
export interface FreeHand {
  since: number;
  /** what the owner allowed or excluded for this run only */
  rules?: Record<string, FreeLevel>;
}
