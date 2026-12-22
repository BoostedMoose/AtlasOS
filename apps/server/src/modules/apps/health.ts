// Health checks: one short HTTP request per app, a TCP connect per remote machine. Never throws, never waits long.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';

export interface Probe {
  /** something answered at the address (any HTTP status, or a non-HTTP reply) */
  answered: boolean;
  /** HTTP status, when the answer was HTTP */
  status?: number;
  ms: number;
  /** error code when nothing (or no HTTP) answered: ECONNREFUSED, ETIMEDOUT, ENOTFOUND, NOT_HTTP, BAD_URL … */
  code?: string;
  target: string;
  at: number;
}

export type Health = 'up' | 'down' | 'unknown';

/** up: answered below 500; down: no answer, a 5xx (still loading) or not HTTP. */
export const healthOf = (p: Probe | undefined): Health =>
  !p ? 'unknown' : p.answered && p.status !== undefined && p.status < 500 ? 'up' : 'down';

/** url + health path; the path replaces the url's own path only when it starts with "/". */
export function healthTarget(url: string, path?: string): string {
  if (!path || path === '/') return url;
  try {
    return new URL(path, url.endsWith('/') ? url : url + '/').href;
  } catch {
    return url;
  }
}

export function probe(target: string, timeoutMs = 2500): Promise<Probe> {
  const t0 = Date.now();
  const done = (p: Omit<Probe, 'ms' | 'target' | 'at'>): Probe => ({ ...p, ms: Date.now() - t0, target, at: Date.now() });
  let u: URL;
  try {
    u = new URL(target);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
  } catch {
    return Promise.resolve(done({ answered: false, code: 'BAD_URL' }));
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (p: Probe) => { if (!settled) { settled = true; clearTimeout(timer); resolve(p); } };
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, {
      method: 'GET', agent: false, rejectUnauthorized: false,
      headers: { 'user-agent': 'AtlasOS health check', accept: '*/*', connection: 'close' },
    }, (res) => {
      finish(done({ answered: true, status: res.statusCode }));
      res.resume();
      res.destroy();
    });
    const timer = setTimeout(() => { finish(done({ answered: false, code: 'ETIMEDOUT' })); req.destroy(); }, timeoutMs);
    req.on('error', (e: NodeJS.ErrnoException) => {
      const code = e.code ?? 'ERROR';
      // a reply that is not HTTP still means a process is listening
      if (code.startsWith('HPE_')) return finish(done({ answered: true, code: 'NOT_HTTP' }));
      if (code === 'ECONNRESET' && Date.now() - t0 < timeoutMs) return finish(done({ answered: true, code: 'ECONNRESET' }));
      finish(done({ answered: false, code }));
    });
    req.end();
  });
}

/** TCP reachability of a host. A refused connection still proves the host is there. */
export function tcpReach(host: string, port: number, timeoutMs = 2000): Promise<{ reachable: boolean; code?: string }> {
  return new Promise((resolve) => {
    const sock = connect({ host, port });
    let settled = false;
    const finish = (r: { reachable: boolean; code?: string }) => { if (!settled) { settled = true; clearTimeout(timer); sock.destroy(); resolve(r); } };
    const timer = setTimeout(() => finish({ reachable: false, code: 'ETIMEDOUT' }), timeoutMs);
    sock.on('connect', () => finish({ reachable: true }));
    sock.on('error', (e: NodeJS.ErrnoException) => finish(e.code === 'ECONNREFUSED' ? { reachable: true, code: e.code } : { reachable: false, code: e.code }));
  });
}

/** Is a remote machine up? host may be a name, an address, host:port or a URL. */
export async function machineReachable(host: string): Promise<{ reachable: boolean; how: string }> {
  if (/^https?:\/\//i.test(host)) {
    const p = await probe(host, 3000);
    return { reachable: p.answered, how: p.answered ? `HTTP ${p.status ?? 'reply'}` : p.code ?? 'no answer' };
  }
  const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(host.trim());
  const name = m?.[1] ?? host;
  const ports = m?.[2] && !name.includes(':') ? [Number(m[2])] : [22, 80, 443, 445];
  const results = await Promise.all(ports.map((p) => tcpReach(name, p, 2500)));
  const hit = results.find((r) => r.reachable);
  return { reachable: !!hit, how: hit ? 'answers' : results[0]?.code ?? 'no answer' };
}

let ownNames: Set<string> | undefined;
/** Names and addresses under which this machine reaches itself. */
function own(): Set<string> {
  if (ownNames) return ownNames;
  const s = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::', hostname().toLowerCase()]);
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) s.add(a.address.toLowerCase());
  return (ownNames = s);
}

/** Loopback only: a remote browser cannot reach this address and must replace the host. */
export function isLoopbackUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return h === 'localhost' || h === '0.0.0.0' || h === '::' || h === '::1' || h.startsWith('127.') || h.endsWith('.localhost');
  } catch {
    return false;
  }
}

/** The address points at this machine (loopback, its name or one of its addresses). */
export function isThisMachine(url: string): boolean {
  if (isLoopbackUrl(url)) return true;
  try {
    return own().has(new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase());
  } catch {
    return false;
  }
}

export function portOf(url: string): number | undefined {
  try {
    const u = new URL(url);
    return Number(u.port) || (u.protocol === 'https:' ? 443 : u.protocol === 'http:' ? 80 : undefined);
  } catch {
    return undefined;
  }
}

/** One plain sentence about a probe, for the Settings "Test" button. */
export function explain(name: string, p: Probe): string {
  let host = p.target;
  try { const u = new URL(p.target); host = u.host; } catch { /* keep */ }
  if (p.code === 'BAD_URL') return `${name}: "${p.target}" is not a valid http:// or https:// address. Correct the URL in Settings → Apps.`;
  if (p.answered && p.status !== undefined) {
    if (p.status < 300) return `${name} answers at ${p.target}: HTTP ${p.status} in ${p.ms} ms. It is up.`;
    if (p.status < 400) return `${name} answers at ${p.target} with a redirect (HTTP ${p.status}) in ${p.ms} ms. It is up.`;
    if (p.status === 404) return `${name} answers at ${host}, but ${new URL(p.target).pathname} was not found (HTTP 404). It counts as up; set the health path to an address it serves if you want a stricter check.`;
    if (p.status < 500) return `${name} answers at ${host} with HTTP ${p.status} (it wants a login or refuses the request). It counts as up.`;
    if (p.status === 503) return `${name} answers at ${host} but says it is not ready yet (HTTP 503). It may still be loading; test again in a moment.`;
    return `${name} answers at ${host} but reports an error (HTTP ${p.status}). Look at its log.`;
  }
  if (p.answered) return `Something is listening at ${host}, but it does not answer like a web server. Check that the URL and port belong to ${name}.`;
  switch (p.code) {
    case 'ECONNREFUSED': return `Nothing is listening at ${host}. ${name} is not running, or the port in its URL is wrong.`;
    case 'ETIMEDOUT': return `No answer from ${host} within a few seconds. The machine may be off, a firewall may block the port, or ${name} is busy.`;
    case 'ENOTFOUND': case 'EAI_AGAIN': return `The name in ${p.target} could not be resolved. Check the host name, or use the machine's IP address.`;
    case 'EHOSTUNREACH': case 'ENETUNREACH': return `The machine at ${host} cannot be reached from here. It may be off or on another network.`;
    default: return `${name} could not be reached at ${host} (${p.code ?? 'no answer'}).`;
  }
}
