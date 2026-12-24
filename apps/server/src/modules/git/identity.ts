// "Before every commit and push, look at what goes out" (charter): whose name and address a commit carries, and
// whether its lines hold something that must not leave this computer. Reads git's settings, never writes them.
import { homedir } from 'node:os';
import type { GitStatus } from '@atlas/protocol';
import { withoutSignIn } from './run.ts';
import type { Git } from './run.ts';

/** addresses that are made to be public: nobody is reached by them */
const NOREPLY = /^(?:noreply|no-reply)@|@(?:[\w-]+\.)*noreply\.[\w.-]+$/i;

export const isNoreply = (email: string) => NOREPLY.test(email.trim());

export interface PublicSide {
  /** the project is on GitHub, which offers an address of its own for this */
  github: boolean;
  /** addresses the remote's history already shows */
  shown: Set<string>;
}

/** Where the commits of a repository can be seen, and which addresses are there already. */
export async function publicSide(git: Git, dir: string): Promise<PublicSide> {
  const remotes = (await git.ask(dir, ['config', '--get-regexp', '^remote\\..*\\.url$'])) ?? '';
  const shown = new Set(((await git.ask(dir, ['log', '--remotes', '--max-count=20000', '--format=%ae%n%ce'], { timeoutMs: 60_000 })) ?? '').split('\n').filter(Boolean).map((e) => e.toLowerCase()));
  return { github: /github\.com[/:]/i.test(remotes), shown };
}

/** On GitHub only its noreply addresses count as public; elsewhere also an address the remote already shows. */
export const isPublic = (email: string, side: PublicSide) => isNoreply(email) || (!side.github && side.shown.has(email.trim().toLowerCase()));

export interface Identity { name?: string; email?: string; state: GitStatus['identity']['state'] }

/** Who a commit made now would name, as git itself puts it together (settings and environment). */
export async function identityOf(git: Git, dir: string): Promise<Identity> {
  const read = async (who: string) => /^(.*) <(.*)> \d+ [+-]\d+$/.exec((await git.ask(dir, ['-c', 'user.useConfigOnly=true', 'var', who])) ?? '');
  const [author, committer] = [await read('GIT_AUTHOR_IDENT'), await read('GIT_COMMITTER_IDENT')];
  if (!author?.[2] || !committer?.[2]) return { state: 'missing' };
  const side = await publicSide(git, dir);
  return { name: author[1], email: author[2], state: isPublic(author[2], side) && isPublic(committer[2], side) ? 'public' : 'private' };
}

export const MISSING = 'This repository has no name and address for commits (user.name, user.email). AtlasOS does not write git settings: set them for this project yourself, for GitHub with your noreply address.';
export const PRIVATE = 'The address set for commits here is not a public one (for GitHub: your noreply address), so it would be visible to everybody who sees the commit.';

// ── what the lines hold ──

const KEYS: [string, RegExp][] = [
  ['a private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/],
  ['an API key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/],
  ['an AWS key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['a Slack token', /\bxox[abprs]-[A-Za-z0-9-]{20,}/],
  ['a Google key', /\bAIza[A-Za-z0-9_-]{35}\b/],
  ['sign-in data in an address', /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@'"`$<{]+:[^/\s@'"`$<{]{6,}@[\w.-]+/i],
];

/** Finds what must not go out in text that is about to. Says what and where, never the thing itself. */
export class Finder {
  private found = new Map<string, Set<string>>();
  private own: [string, RegExp][];

  /** `privateEmails`: addresses that belong to the owner and are not public */
  constructor(privateEmails: string[] = [], home = homedir()) {
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const parts = home.split(/[\\/]+/).filter(Boolean);
    this.own = [
      // C:\Users\name, C:/Users/name, C:\\Users\\name and /c/Users/name; short homes such as /root say nothing
      ...(parts.length > 1 ? [['a path in your home folder', new RegExp(`${esc(parts.at(-2)!)}[\\\\/]+${esc(parts.at(-1)!)}(?![\\w-])`, 'i')] as [string, RegExp]] : []),
      ...privateEmails.filter(Boolean).map((e): [string, RegExp] => ['your private e-mail address', new RegExp(`(?<![\\w.+-])${esc(e)}`, 'i')]),
    ];
  }

  look(line: string, where: string) {
    const text = line.length > 20_000 ? line.slice(0, 20_000) : line;
    for (const [what, re] of [...KEYS, ...this.own]) if (re.test(text)) (this.found.get(what) ?? this.found.set(what, new Set()).get(what)!).add(where);
  }

  /** The lines a patch adds. */
  patch(text: string, commit?: string) {
    let file = '';
    for (const line of text.split('\n')) {
      if (line.startsWith('+++ ')) file = line.slice(4).replace(/^"?b\//, '').replace(/"?\t?$/, '');
      else if (line.startsWith('+')) this.look(line.slice(1), `${file}${commit ? ` (${commit})` : ''}`);
    }
  }

  warnings(): string[] {
    return [...this.found].map(([what, at]) => {
      const list = [...at];
      return `It holds ${what}: ${list.slice(0, 4).join(', ')}${list.length > 4 ? ` and ${list.length - 4} more places` : ''}.`;
    });
  }
}

export const cleanUrl = (url: string) => withoutSignIn(url.trim());
