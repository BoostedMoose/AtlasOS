// GitHub through its REST API: pull requests, checks and workflow runs of the repository a project's remote points to.
// The token is asked for at every call and goes only into the Authorization header; what is sent beside it is exactly
// what the action names. Failures come back as sentences the owner can act on.
import type { CheckState, GithubCheck, GithubChecks, GithubPull, GithubPullDetail, GithubRun, GithubStatus } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';

const API = 'https://api.github.com';
const TIMEOUT_MS = 20_000;

export interface Slug { owner: string; repo: string }

/** owner and name from the address of a remote on github.com, in any of the forms git takes; undefined: it is elsewhere */
export function slugOf(url: string | undefined): Slug | undefined {
  const m = /^(?:(?:https?|git):\/\/(?:[^/@\s]+@)?(?:www\.)?github\.com\/|ssh:\/\/(?:[^/@\s]+@)?(?:ssh\.)?github\.com(?::\d+)?\/|(?:[^/@\s]+@)?github\.com:\/?)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(url?.trim() ?? '');
  return m && m[2] !== '.' && m[2] !== '..' ? { owner: m[1], repo: m[2] } : undefined;
}

export const NO_TOKEN = 'There is no GitHub token yet. Add one in the Git panel under Pull requests.';

type Obj = Record<string, any>;
interface Answer { status: number; body: any }

export class GithubError extends ActionError {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** What went wrong, for a person. GitHub's own words are kept short and never hold the token (it is not in any body). */
function reason(a: Answer, headers: Headers): string {
  const own = [a.body?.message, ...(Array.isArray(a.body?.errors) ? a.body.errors.map((e: Obj | string) => (typeof e === 'string' ? e : e?.message)) : [])].filter((x) => typeof x === 'string').join('. ').slice(0, 400);
  if (a.status === 401) return 'GitHub does not accept the token. It may have expired or been revoked: add a new one in the Git panel under Pull requests.';
  if ((a.status === 403 || a.status === 429) && (headers.get('x-ratelimit-remaining') === '0' || headers.get('retry-after') || /rate limit/i.test(own))) return 'GitHub takes no more requests for now (its limit is used up). Try again later.';
  if (a.status === 403) return `The token may not do this. ${own}`.trim();
  if (a.status === 404) return 'GitHub does not find this. It does not exist, or the token does not cover this repository.';
  if (a.status === 405) return `GitHub does not allow this merge now. ${own}`.trim();
  if (a.status === 409) return `It has changed since you looked. ${own}`.trim();
  if (a.status === 422) return `GitHub refused it: ${own || 'something in it does not fit'}.`;
  if (a.status >= 500) return `GitHub has a problem of its own right now (${a.status}). Try again later.`;
  return `GitHub answered with ${a.status}. ${own}`.trim();
}

const time = (s: unknown) => (typeof s === 'string' ? Date.parse(s) || 0 : 0);
const str = (s: unknown) => (typeof s === 'string' ? s : '');
/** links go to the browser: only web addresses */
const link = (s: unknown) => (/^https?:\/\//.test(str(s)) ? { url: str(s) } : {});

/** state of a check run or a workflow run */
export function stateOfRun(status: unknown, conclusion: unknown): CheckState {
  if (status !== 'completed') return 'running';
  if (conclusion === 'success') return 'passed';
  if (conclusion === 'neutral' || conclusion === 'skipped' || conclusion === 'stale') return 'neutral';
  return 'failed'; // failure, cancelled, timed_out, action_required, and whatever comes later
}

export function overall(checks: GithubCheck[]): CheckState {
  if (!checks.length) return 'none';
  if (checks.some((c) => c.state === 'failed')) return 'failed';
  if (checks.some((c) => c.state === 'running')) return 'running';
  return checks.some((c) => c.state === 'passed') ? 'passed' : 'neutral';
}

const pullOf = (p: Obj): GithubPull => ({
  number: Number(p.number), title: str(p.title), state: p.merged_at || p.merged ? 'merged' : p.state === 'closed' ? 'closed' : 'open', draft: !!p.draft,
  author: str(p.user?.login), head: str(p.head?.ref), base: str(p.base?.ref), updatedAt: time(p.updated_at), url: link(p.html_url).url ?? '',
});

const runOf = (r: Obj): GithubRun => ({
  id: Number(r.id), name: str(r.name), title: str(r.display_title), branch: str(r.head_branch), event: str(r.event), state: stateOfRun(r.status, r.conclusion), at: time(r.run_started_at ?? r.created_at), url: link(r.html_url).url ?? '',
});

export class Github {
  private token: () => string | undefined;
  private fetch: typeof fetch;

  constructor(token: () => string | undefined, http: typeof fetch = fetch) {
    this.token = token;
    this.fetch = http;
  }

  private async request(method: string, path: string, body?: Obj): Promise<any> {
    const token = this.token();
    if (!token) throw new ActionError(NO_TOKEN);
    let res: Response;
    try {
      res = await this.fetch(`${API}${path}`, {
        method, signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'AtlasOS', Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      throw new ActionError((e as Error).name === 'TimeoutError' ? 'GitHub did not answer in time.' : 'GitHub cannot be reached. Is this computer online?');
    }
    const text = await res.text().catch(() => '');
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* an error page */ }
    const answer: Answer = { status: res.status, body: json };
    if (!res.ok) throw new GithubError(reason(answer, res.headers), res.status);
    return json;
  }

  private at = (s: Slug, rest = '') => `/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}${rest}`;

  async status(s: Slug | undefined): Promise<GithubStatus> {
    const hasToken = !!this.token();
    if (!s) return { hasToken, works: false, reason: 'The remote of this project is not on github.com.' };
    const repo = `${s.owner}/${s.repo}`;
    if (!hasToken) return { repo, hasToken, works: false, reason: NO_TOKEN };
    try {
      const r = await this.request('GET', this.at(s));
      const visibility = r.visibility === 'public' || r.visibility === 'internal' ? r.visibility : r.private === false ? 'public' : 'private';
      return { repo, hasToken, works: true, visibility, defaultBranch: str(r.default_branch) || undefined, ...(r.permissions ? { canPush: !!r.permissions.push } : {}) };
    } catch (e) {
      return { repo, hasToken, works: false, reason: (e as Error).message };
    }
  }

  async pulls(s: Slug, state: 'open' | 'closed' | 'all' = 'open'): Promise<GithubPull[]> {
    return ((await this.request('GET', this.at(s, `/pulls?state=${state}&sort=updated&direction=desc&per_page=50`))) as Obj[]).map(pullOf);
  }

  async pull(s: Slug, number: number): Promise<GithubPullDetail> {
    const p = await this.request('GET', this.at(s, `/pulls/${number}`));
    const headSha = str(p.head?.sha);
    return {
      ...pullOf(p), body: str(p.body), headSha, mergeable: typeof p.mergeable === 'boolean' ? p.mergeable : null, ...(p.mergeable_state ? { mergeState: str(p.mergeable_state) } : {}),
      commits: Number(p.commits) || 0, files: Number(p.changed_files) || 0, added: Number(p.additions) || 0, deleted: Number(p.deletions) || 0,
      checks: await this.checks(s, headSha).catch((e: Error): GithubChecks => ({ ref: headSha, state: 'none', checks: [], note: e.message })),
    };
  }

  async create(s: Slug, p: { title: string; body: string; head: string; base: string; draft: boolean }): Promise<GithubPull> {
    return pullOf(await this.request('POST', this.at(s, '/pulls'), { title: p.title, body: p.body, head: p.head, base: p.base, draft: p.draft }));
  }

  /** `sha`: merge only while this is the last commit of the pull request, so nothing unseen goes along */
  async merge(s: Slug, number: number, method: 'merge' | 'squash' | 'rebase', sha: string): Promise<{ merged: boolean; sha: string }> {
    const r = await this.request('PUT', this.at(s, `/pulls/${number}/merge`), { merge_method: method, sha });
    return { merged: r?.merged === true, sha: str(r?.sha) };
  }

  /** Both kinds GitHub knows: check runs (Actions and apps) and the older commit statuses. */
  async checks(s: Slug, ref: string): Promise<GithubChecks> {
    const at = encodeURIComponent(ref);
    const notes: string[] = [];
    let partial = false;
    const part = async (what: string, get: () => Promise<GithubCheck[]>): Promise<GithubCheck[]> => {
      try { return await get(); } catch (e) {
        if (!(e instanceof GithubError) || e.status !== 403) throw e;
        partial = true;
        notes.push(`The token may not read ${what}.`);
        return [];
      }
    };
    const runs = await part('workflow runs (Actions)', async () => {
      try {
        const r = await this.request('GET', this.at(s, `/commits/${at}/check-runs?per_page=100`));
        if (Number(r.total_count) > 100) notes.push(`Only 100 of ${Number(r.total_count)} checks are listed.`);
        return (r.check_runs as Obj[]).map((c) => ({ name: str(c.name), state: stateOfRun(c.status, c.conclusion), detail: str(c.output?.title) || str(c.conclusion) || str(c.status), ...link(c.html_url ?? c.details_url) }));
      } catch (e) {
        // fine-grained tokens cannot be given the right to read checks; the workflow runs of the commit say nearly the same
        if (!(e instanceof GithubError) || e.status !== 403) throw e;
        const sha = /^[0-9a-f]{40}$/.test(ref) ? ref : str((await this.request('GET', this.at(s, `/commits/${at}`))).sha);
        const r = await this.request('GET', this.at(s, `/actions/runs?head_sha=${sha}&per_page=100`));
        notes.push('Checks of other apps than GitHub Actions cannot be read with this token.');
        return (r.workflow_runs as Obj[]).map((c) => ({ name: str(c.name), state: stateOfRun(c.status, c.conclusion), detail: str(c.conclusion) || str(c.status), ...link(c.html_url) }));
      }
    });
    const statuses = await part('commit statuses', async () => ((await this.request('GET', this.at(s, `/commits/${at}/status?per_page=100`))).statuses as Obj[]).map((c) => ({
      name: str(c.context), state: c.state === 'success' ? 'passed' as const : c.state === 'pending' ? 'running' as const : 'failed' as const, detail: str(c.description), ...link(c.target_url),
    })));
    const checks = [...runs, ...statuses], state = overall(checks);
    // with a part missing, "passed" would promise more than is known
    return { ref, checks, state: partial && state === 'passed' ? 'neutral' : state, ...(notes.length ? { note: notes.join(' ') } : {}) };
  }

  async runs(s: Slug, branch?: string): Promise<GithubRun[]> {
    return ((await this.request('GET', this.at(s, `/actions/runs?per_page=30${branch ? `&branch=${encodeURIComponent(branch)}` : ''}`))).workflow_runs as Obj[]).map(runOf);
  }
}
