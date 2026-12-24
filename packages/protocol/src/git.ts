// What the git actions answer (modules/git) and the Git panel shows.

// ── a diff ──

export interface DiffRow {
  type: 'add' | 'del' | 'context';
  text: string;
  /** line number before and after the change */
  old?: number;
  new?: number;
  /** the file ends here without a line break */
  noEol?: true;
  /** the line is longer than what is shown */
  cut?: true;
}

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  /** the function or section git names beside the line numbers */
  header?: string;
  lines: DiffRow[];
}

export type FileState = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'conflict';

export interface FileDiff {
  /** in the repository, with forward slashes */
  path: string;
  /** renamed or copied from */
  oldPath?: string;
  state: FileState;
  /** counted in full, also where lines are left out */
  added: number;
  deleted: number;
  binary?: true;
  /** not known to git yet */
  untracked?: true;
  hunks: DiffHunk[];
  /** lines are left out here; ask for this file alone to see more */
  truncated?: true;
  /** what the lines do not say: another file mode, other line endings, why nothing is shown */
  note?: string;
}

export interface GitDiff {
  files: FileDiff[];
  added: number;
  deleted: number;
  /** something is left out: lines of a file (see the file) or whole files (`more`) */
  truncated: boolean;
  /** changed files beyond the ones listed */
  more?: number;
}

// ── the state of a repository ──

export interface StatusFile {
  path: string;
  oldPath?: string;
  /** M modified, A added, D deleted, R renamed, C copied, T other type, U conflict, ? not known to git */
  letter: string;
  added?: number;
  deleted?: number;
}

export type InProgress = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';

export interface GitStatus {
  project: string;
  name: string;
  /** null: no branch is checked out */
  branch: string | null;
  /** the commit that is checked out; null: there is none yet */
  head: string | null;
  upstream?: string;
  /** the upstream is set but not there (any more) */
  upstreamGone?: true;
  ahead: number;
  behind: number;
  staged: StatusFile[];
  unstaged: StatusFile[];
  untracked: StatusFile[];
  conflicts: StatusFile[];
  /** files beyond the ones listed */
  more?: number;
  inProgress?: InProgress;
  stashes: { ref: string; subject: string; at: number }[];
  /** agents at work in this folder now */
  agents: { session: string; title: string }[];
  /** false: this place may only be read */
  writable: boolean;
  identity: { name?: string; state: 'public' | 'private' | 'missing' };
  remotes: string[];
}

export interface GitCommit {
  hash: string;
  short: string;
  author: string;
  at: number;
  subject: string;
  /** branches and tags that point at it */
  refs: string[];
  parents: number;
  /** on no remote yet, as far as the last fetch says */
  unpushed?: true;
}

export interface GitCommitDetail extends GitCommit {
  /** the message below the subject */
  body?: string;
  diff: GitDiff;
}

export interface GitBranch {
  name: string;
  /** of a remote, e.g. origin/main */
  remote?: true;
  current?: true;
  upstream?: string;
  ahead?: number;
  behind?: number;
  /** its upstream was deleted */
  gone?: true;
  /** everything in it is in the current branch */
  merged?: true;
  short: string;
  subject: string;
  at: number;
  /** folder of another worktree it is checked out in */
  worktree?: string;
}

export interface GitWorktree {
  path: string;
  branch?: string;
  short?: string;
  /** the project's own folder */
  main?: true;
  /** the folder is gone */
  missing?: true;
  mandate?: { id: string; state: string; session?: string; title?: string; review?: string; endReason?: string; parked: number };
}

// ── what goes out ──

export interface GitPerson { name: string; email?: string; /** the address is one the repository may show */ public: boolean }

export interface OutgoingCommit { hash: string; short: string; at: number; subject: string; author: GitPerson; committer: GitPerson }

export interface GitOutgoing {
  project: string;
  branch: string;
  /** the commit that would be sent; hand it back as `seen` */
  head: string;
  remote: string;
  /** address of the remote, without sign-in data */
  url: string;
  /** branch there */
  target: string;
  newBranch: boolean;
  /** false: the remote did not answer, so this counts from the last fetch */
  fresh: boolean;
  commits: OutgoingCommit[];
  total: number;
  files: { path: string; state: FileState; added: number; deleted: number }[];
  /** private addresses, keys, private paths: these need a yes of their own */
  warnings: string[];
  /** why it cannot be pushed as it is */
  blocked?: string;
  hasUpstream: boolean;
}

// ── a run ──

export interface RunFile extends FileDiff {
  /** why part of this may not come from the run */
  doubt?: string;
}

export interface RunChanges {
  session: string;
  project: string;
  /** `worktree`: it worked in a copy of its own, so everything there is its work */
  place: 'folder' | 'worktree' | 'branch';
  branch?: string;
  base: { hash: string; short: string; how: 'recorded' | 'branch' | 'time' } | null;
  /** its commits, newest first */
  commits: GitCommit[];
  committed: { files: RunFile[]; added: number; deleted: number; truncated: boolean };
  uncommitted: { files: RunFile[]; added: number; deleted: number; truncated: boolean };
  /** changed since it began, but not surely by it */
  others: { commits: GitCommit[]; files: string[] };
  /** in plain sentences: what is not certain here */
  notes: string[];
  revert: { commits: boolean; files: string[]; /** why something cannot be taken back */ why?: string };
}

export interface RunReverted {
  reverted: GitCommit[];
  discarded: string[];
  /** left as they are, with the reason */
  kept: { path: string; why: string }[];
  problem?: string;
}

// ── GitHub ──

export type CheckState = 'passed' | 'failed' | 'running' | 'neutral' | 'none';

export interface GithubCheck { name: string; state: CheckState; detail?: string; url?: string }
export interface GithubChecks { ref: string; state: CheckState; checks: GithubCheck[]; note?: string }

export interface GithubStatus {
  /** owner/name, when the project's remote is on GitHub */
  repo?: string;
  hasToken: boolean;
  works: boolean;
  visibility?: 'public' | 'private' | 'internal';
  defaultBranch?: string;
  canPush?: boolean;
  /** what is missing and what to do */
  reason?: string;
}

export interface GithubPull {
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  author: string;
  head: string;
  base: string;
  updatedAt: number;
  url: string;
}

export interface GithubPullDetail extends GithubPull {
  body: string;
  headSha: string;
  /** null: GitHub is still working it out */
  mergeable: boolean | null;
  mergeState?: string;
  commits: number;
  files: number;
  added: number;
  deleted: number;
  checks: GithubChecks;
}

export interface GithubRun { id: number; name: string; title: string; branch: string; event: string; state: CheckState; at: number; url: string }
