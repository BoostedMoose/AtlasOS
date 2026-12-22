// Getting a page from the internet without ever reaching into the owner's own network: only http(s) on the usual
// ports, and every address a name resolves to is checked when the connection is made, on every redirect too.
import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import { pipeline } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { ActionError } from '../../kernel/actions.ts';

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15_000;
const AGENT = 'Mozilla/5.0 (compatible; personal-assistant/1.0)';

const closed = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) closed.addSubnet(net, bits, 'ipv4');
const open6 = new BlockList();
open6.addSubnet('2000::', 3, 'ipv6');
// ranges inside 2000::/3 that lead to an IPv4 address or nowhere: 6to4, Teredo, documentation
for (const [net, bits] of [['2002::', 16], ['2001::', 32], ['2001:db8::', 32]] as const) closed.addSubnet(net, bits, 'ipv6');

/** Whether an IP address is one of the public internet. */
export function isPublic(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return !closed.check(ip, 'ipv4');
  return kind === 6 && !/%/.test(ip) && open6.check(ip, 'ipv6') && !closed.check(ip, 'ipv6');
}

const INSIDE = 'is an address inside a private network. The web tools reach the public internet only; services at home are connected under Settings → Connections.';

/** The address as it may be fetched, or an ActionError in plain words. */
export function checkUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`); } catch { throw new ActionError(`"${raw.slice(0, 100)}" is not a web address.`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ActionError('Only http and https addresses can be read.');
  if (u.username || u.password) throw new ActionError('Addresses with a user name or password in them are not read.');
  if (u.port) throw new ActionError('Only the usual web ports are read.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) ? !isPublic(host) : (!host.includes('.') || /\.(local|localhost|lan|home|internal|intranet|fritz\.box|home\.arpa)\.?$/i.test(host) || /^fritz\.box\.?$/i.test(host))) throw new ActionError(`${host} ${INSIDE}`);
  u.hash = '';
  return u;
}

/** Name lookup for one connection: fails when any address of the name is not public, so a name cannot lead home. */
const guardedLookup: LookupFunction = (host, options, done) => {
  dnsLookup(host, { ...options, all: true }, (err, list) => {
    if (err) return done(err, '', 0);
    if (!list.length || list.some((a) => !isPublic(a.address))) return done(Object.assign(new Error(`${host} ${INSIDE}`), { code: 'EPRIVATE' }), '', 0);
    if ((options as { all?: boolean }).all) return (done as unknown as (e: null, l: typeof list) => void)(null, list);
    done(null, list[0].address, list[0].family);
  });
};

export interface Page { url: string; status: number; type: string; body: string }

function plain(e: NodeJS.ErrnoException, host: string): ActionError {
  if (e instanceof ActionError) return e;
  if (e.code === 'EPRIVATE') return new ActionError(e.message);
  if (e.code === 'ENOTFOUND') return new ActionError(`There is no site "${host}".`);
  if (e.code === 'EAI_AGAIN' || e.code === 'ENETUNREACH' || e.code === 'EHOSTUNREACH') return new ActionError('There is no internet connection.');
  if (e.name === 'AbortError' || e.name === 'TimeoutError') return new ActionError(`${host} did not answer in time.`);
  return new ActionError(`${host} could not be read (${e.code ?? e.message}).`);
}

function decode(buf: Buffer, type: string): string {
  const named = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(buf.subarray(0, 4096).toString('latin1'))?.[1];
  try { return new TextDecoder(named ?? 'utf-8').decode(buf); } catch { return buf.toString('utf8'); }
}

function once(u: URL, headers: Record<string, string>, signal: AbortSignal): Promise<{ res: IncomingMessage; body: () => Promise<Buffer> }> {
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, {
      headers: { 'User-Agent': AGENT, Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5', 'Accept-Encoding': 'gzip, deflate, br', ...headers },
      lookup: guardedLookup, signal, agent: false,
    }, (res) => {
      const body = () => new Promise<Buffer>((ok, fail) => {
        const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
        const unpack = enc === 'gzip' ? createGunzip() : enc === 'br' ? createBrotliDecompress() : enc === 'deflate' ? createInflate() : undefined;
        const out = unpack ? pipeline(res, unpack, (e) => { if (e) fail(e); }) : res;
        const parts: Buffer[] = [];
        let size = 0;
        // counted after unpacking; what lies beyond the limit is not needed
        out.on('data', (d: Buffer) => { parts.push(d); size += d.length; if (size > MAX_BYTES) { ok(Buffer.concat(parts).subarray(0, MAX_BYTES)); req.destroy(); } });
        out.on('end', () => ok(Buffer.concat(parts)));
        out.on('error', fail);
      });
      resolve({ res, body });
    });
    req.on('error', reject);
    req.end();
  });
}

/** Read a public page as text. */
export async function getPage(raw: string, headers: Record<string, string> = {}): Promise<Page> {
  let u = checkUrl(raw);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; ; hop++) {
    try {
      const { res, body } = await once(u, headers, signal);
      const status = res.statusCode ?? 0;
      const to = res.headers.location;
      if (status >= 300 && status < 400 && to) {
        res.destroy();
        if (hop >= MAX_REDIRECTS) throw new ActionError(`${u.hostname} redirects too often.`);
        u = checkUrl(new URL(to, u).href);
        continue;
      }
      const type = String(res.headers['content-type'] ?? '');
      if (type && !/^\s*(text\/|application\/(xhtml|json|xml|[\w.-]+\+(json|xml)))/i.test(type)) {
        res.destroy();
        throw new ActionError(`${u.href.slice(0, 200)} is not a text page (${type.split(';')[0]}) and cannot be read.`);
      }
      return { url: u.href, status, type, body: decode(await body(), type) };
    } catch (e) {
      throw plain(e as NodeJS.ErrnoException, u.hostname);
    }
  }
}
