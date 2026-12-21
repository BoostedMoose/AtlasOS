// The git steps of a proposal: what changed on its branch, merging it into the owner's branch, cleaning up.
// Every call is a child process without a shell; failures come back as plain sentences.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FileChange } from './proposal.ts';

export interface GitResult { ok: boolean; out: string; err: string; code: number | null }

export class Git {
  private path: () => string;
  constructor(path: () => string) {
    this.path = path;
  }

  run(cwd: string, args: string[], timeoutMs = 60_000): GitResult {
    const r = spawnSync(this.path() || 'git', args, {
      cwd, windowsHide: true, encoding: 'utf8', timeout: timeoutMs,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' },
    });
    if (r.error) return { ok: false, out: '', err: r.error.message, code: null };
    return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim(), code: r.status };
  }

  out(cwd: string, args: string[]): string | undefined {
    const r = this.run(cwd, args);
    return r.ok ? r.out : undefined;
  }

  head(cwd: string, ref = 'HEAD') {
    return this.out(cwd, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
  }

  /** a repository with at least one commit */
  isRepo(cwd: string) {
    return existsSync(cwd) && !!this.out(cwd, ['rev-parse', '--show-toplevel']) && !!this.head(cwd);
  }

  branchExists(cwd: string, branch: string) {
    return this.run(cwd, ['show-ref', '--verify', '-q', `refs/heads/${branch}`]).ok;
  }

  currentBranch(cwd: string) {
    return this.out(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']);
  }

  isAncestor(cwd: string, a: string, b: string) {
    return this.run(cwd, ['merge-base', '--is-ancestor', a, b]).ok;
  }

  commits(cwd: string, base: string, head: string): string[] {
    return (this.out(cwd, ['log', '--oneline', '--no-decorate', `${base}..${head}`]) ?? '').split('\n').filter(Boolean).slice(0, 50);
  }

  /** per file: status letter, lines added and deleted */
  changes(cwd: string, base: string, head: string): FileChange[] {
    const status = new Map<string, string>();
    for (const line of (this.out(cwd, ['diff', '--name-status', '-M', base, head]) ?? '').split('\n').filter(Boolean)) {
      const parts = line.split('\t');
      status.set(parts[parts.length - 1], parts[0].replace(/\d+$/, ''));
    }
    const out: FileChange[] = [];
    for (const line of (this.out(cwd, ['diff', '--numstat', '-M', base, head]) ?? '').split('\n').filter(Boolean)) {
      const [a, d, ...rest] = line.split('\t');
      const file = rest.join('\t').replace(/\{[^}]* => ([^}]*)\}/, '$1').replace(/^.* => /, '').replace(/\/\//g, '/');
      out.push({ file, status: status.get(file) ?? 'M', added: Number(a) || 0, deleted: Number(d) || 0 });
    }
    return out;
  }

  /** whether a folder existed at a commit */
  existedAt(cwd: string, rev: string, path: string) {
    return this.run(cwd, ['cat-file', '-e', `${rev}:${path}`]).ok;
  }

  /**
   * Merge `branch` into the branch checked out at `repo`: a fast-forward when possible, else a merge commit.
   * A merge that would conflict or touch the owner's uncommitted changes is not started (or is undone), so the
   * checkout stays exactly as it was. Returns how it went in plain words.
   */
  merge(repo: string, branch: string, message: string): { ok: true; how: 'fast-forward' | 'merge commit' | 'already merged'; commit: string; into: string } | { ok: false; reason: string } {
    const into = this.currentBranch(repo);
    if (!into) return { ok: false, reason: `The AtlasOS checkout (${repo}) is not on a branch (detached HEAD). Check out the branch you work on, then accept again.` };
    if (existsSync(join(this.out(repo, ['rev-parse', '--absolute-git-dir']) ?? join(repo, '.git'), 'MERGE_HEAD'))) {
      return { ok: false, reason: `A merge is already in progress in ${repo}. Finish or abort it first (git merge --abort), then accept again.` };
    }
    const before = this.head(repo);
    const theirs = this.head(repo, branch);
    if (!before || !theirs) return { ok: false, reason: `The branch ${branch} was not found in ${repo}.` };
    if (this.isAncestor(repo, theirs, before)) return { ok: true, how: 'already merged', commit: before, into };

    const who = this.out(repo, ['config', '--get', 'user.email']) ? [] : ['-c', 'user.name=AtlasOS', '-c', 'user.email=atlas@localhost'];
    let how: 'fast-forward' | 'merge commit' = 'fast-forward';
    let r: GitResult;
    if (this.isAncestor(repo, before, theirs)) {
      r = this.run(repo, ['merge', '--ff-only', '--no-edit', branch]);
    } else {
      how = 'merge commit';
      const probe = this.run(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', before, theirs]);
      if (probe.code === 1) {
        const files = probe.out.split('\n').slice(1).filter(Boolean);
        return { ok: false, reason: `The branch does not merge cleanly into ${into}: ${files.length ? `both sides changed ${files.slice(0, 6).join(', ')}${files.length > 6 ? ', …' : ''}` : 'git reports conflicts'}. Nothing was changed. Ask the agent to rebuild on top of the current code, or merge it by hand.` };
      }
      r = this.run(repo, [...who, 'merge', '--no-ff', '--no-edit', '-m', message, branch]);
    }
    if (!r.ok) {
      const gitDir = this.out(repo, ['rev-parse', '--absolute-git-dir']) ?? join(repo, '.git');
      if (existsSync(join(gitDir, 'MERGE_HEAD'))) this.run(repo, ['merge', '--abort']);
      const after = this.head(repo);
      const text = `${r.err}\n${r.out}`;
      const local = /would be overwritten by merge|local changes/i.test(text);
      const files = text.split('\n').filter((l) => /^\s+\S/.test(l)).map((l) => l.trim()).slice(0, 6);
      const why = local
        ? `the merge would overwrite uncommitted changes in your checkout${files.length ? ` (${files.join(', ')})` : ''}. Commit or stash them, then accept again`
        : `git refused: ${(r.err || r.out).split('\n')[0]}`;
      return { ok: false, reason: `The branch was not merged: ${why}.${after === before ? ' Nothing was changed.' : ` Careful: HEAD moved from ${before.slice(0, 10)} to ${(after ?? '?').slice(0, 10)}.`}` };
    }
    return { ok: true, how, commit: this.head(repo) ?? theirs, into };
  }

  /** remove a worktree folder; the branch stays */
  removeWorktree(repo: string, worktree: string, force: boolean): GitResult {
    const r = this.run(repo, ['worktree', 'remove', ...(force ? ['--force'] : []), worktree]);
    if (r.ok || !existsSync(worktree)) this.run(repo, ['worktree', 'prune']);
    return r;
  }

  deleteBranch(repo: string, branch: string): GitResult {
    return this.run(repo, ['branch', '-D', branch]);
  }
}
