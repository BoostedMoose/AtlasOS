// Protection against foreign pages: the host allow-list (DNS rebinding), the same-origin check and the
// security headers. Pure functions and one small class, so they can be tested without a server.
//
// Missing Origin, decided deliberately: AtlasOS can start processes and agents, so a forged writing
// request would be serious. Browsers send Origin on every POST/PUT/PATCH/DELETE and on every WebSocket
// handshake, and modern ones add Sec-Fetch-Site as well. A request without any of these browser signals
// therefore did not come from a web page, so it cannot be cross-site request forgery, and it is let
// through to the next gate: it still needs a valid session cookie, which a script only has if the
// owner gave it one. Exceptions are the public sign-in routes (rate-limited by the lockout) and
// localOnly hook routes (loopback only, i.e. a program already running on this machine).
// Any browser signal that points elsewhere (a foreign or "null" Origin, a foreign Referer,
// Sec-Fetch-Site other than same-origin/none) is refused.
import { hostname, networkInterfaces } from 'node:os';
import { isIP } from 'node:net';

export interface HostPart {
  /** lower case, no trailing dot; IPv6 canonical and without brackets */
  host: string;
  /** '' when the header has none */
  port: string;
}

const NAME_RE = /^[a-z0-9_](?:[a-z0-9_-]{0,62})(?:\.[a-z0-9_](?:[a-z0-9_-]{0,62}))*$/;

function canonicalIPv6(v: string): string | null {
  const plain = v.split('%')[0];
  if (isIP(plain) !== 6) return null;
  try {
    return new URL(`http://[${plain}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
}

/** Host header (or an allowed-hosts entry) → host and port. null when malformed. */
export function parseHost(value: string | undefined | null): HostPart | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (!v || v.length > 300 || /[\s/\\?#@,]/.test(v)) return null;
  let host: string;
  let port = '';
  if (v.startsWith('[')) {
    const end = v.indexOf(']');
    if (end < 0) return null;
    host = v.slice(1, end);
    const rest = v.slice(end + 1);
    if (rest) {
      if (!rest.startsWith(':')) return null;
      port = rest.slice(1);
    }
    const six = canonicalIPv6(host);
    if (!six) return null;
    host = six;
  } else {
    const first = v.indexOf(':');
    if (first >= 0 && first !== v.lastIndexOf(':')) {
      const six = canonicalIPv6(v);
      if (!six) return null;
      return { host: six, port: '' };
    }
    host = first >= 0 ? v.slice(0, first) : v;
    port = first >= 0 ? v.slice(first + 1) : '';
    host = host.replace(/\.$/, '');
    if (!host || host.length > 253) return null;
    if (isIP(host) !== 4 && !NAME_RE.test(host)) return null;
  }
  if (port && !/^\d{1,5}$/.test(port)) return null;
  return { host, port };
}

/** The host part as it appears in a URL: IPv6 in brackets. */
export const urlHost = (h: HostPart) => (h.host.includes(':') ? `[${h.host}]` : h.host) + (h.port ? `:${h.port}` : '');

export function isLoopback(host: string): boolean {
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (host === '::1') return true;
  // IPv4-mapped loopback, canonical form ::ffff:7fxx:xxxx
  return /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(host) || /^::ffff:127\./.test(host);
}

/** Addresses of this machine's network interfaces (LAN, VPN, WSL …), canonical. */
export function interfaceAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      const addr = a.family === 'IPv6' || String(a.family) === '6' ? canonicalIPv6(a.address) : a.address;
      if (addr) out.push(addr);
    }
  }
  return out;
}

/**
 * Names and addresses AtlasOS answers under. IP literals cannot be used for DNS rebinding, but only this
 * machine's own addresses are accepted, so a request that was forwarded from somewhere else is noticed.
 */
export class HostList {
  private names = new Set<string>();
  private suffixes: string[] = [];
  private configured = new Set<string>();
  private interfaces = new Set<string>();
  private scannedAt = 0;
  private scan: () => string[];
  private now: () => number;

  constructor(opts: { scan?: () => string[]; now?: () => number } = {}) {
    this.scan = opts.scan ?? interfaceAddresses;
    this.now = opts.now ?? Date.now;
  }

  /** Re-read the names: this machine's name, the configured machine name and server.allowedHosts. */
  configure(allowedHosts: unknown, machineNames: string[] = [hostname()]) {
    this.names = new Set();
    this.suffixes = [];
    this.configured = new Set();
    for (const raw of machineNames) {
      const n = parseHost(raw);
      if (!n) continue;
      this.names.add(n.host);
      if (!n.host.includes('.') && isIP(n.host) === 0) this.names.add(`${n.host}.local`);
    }
    for (const raw of Array.isArray(allowedHosts) ? allowedHosts : []) {
      let text = String(raw ?? '').trim().toLowerCase();
      if (!text) continue;
      if (text.includes('://')) {
        try { text = new URL(text).host; } catch { continue; }
      }
      text = text.replace(/\/.*$/, '');
      if (text.startsWith('*.')) {
        const s = parseHost(text.slice(2));
        if (s && isIP(s.host) === 0) this.suffixes.push(`.${s.host}`);
        continue;
      }
      const h = parseHost(text);
      if (!h) continue;
      if (isIP(h.host)) this.configured.add(h.host);
      else this.names.add(h.host);
    }
    this.refresh(true);
  }

  private refresh(force = false) {
    if (!force && this.now() - this.scannedAt < 5000) return;
    this.scannedAt = this.now();
    try {
      this.interfaces = new Set(this.scan());
    } catch {
      /* keep the last known addresses */
    }
  }

  allows(h: HostPart | null): boolean {
    if (!h) return false;
    const host = h.host;
    if (isIP(host)) {
      if (isLoopback(host) || this.configured.has(host) || this.interfaces.has(host)) return true;
      // a VPN or network may have come up since the last look
      this.refresh();
      return this.interfaces.has(host);
    }
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    if (this.names.has(host)) return true;
    return this.suffixes.some((s) => host.endsWith(s));
  }
}

/** The plain message for a refused host. Only harmless characters of the name are shown. */
export function hostRefusal(raw: string | undefined): string {
  const shown = String(raw ?? '').replace(/[^a-zA-Z0-9.:\-[\]_]/g, '').slice(0, 80);
  if (!shown) return 'AtlasOS needs a Host header. Open it through its address in the browser.';
  const name = parseHost(shown)?.host ?? shown;
  return `AtlasOS does not answer under the address "${shown}". This protects it against foreign web pages (DNS rebinding). `
    + `If this is your address for AtlasOS, open it once through this machine's IP address and add "${name}" in Settings → Access.`;
}

const defaultPort = (scheme: string) => (scheme === 'https:' || scheme === 'wss:' ? '443' : '80');

/** Is the URL (an Origin or Referer value) on the same host and port as the Host header? */
export function sameOrigin(source: string, hostHeader: string | undefined): boolean {
  if (source === 'null') return false;
  let u: URL;
  try { u = new URL(source); } catch { return false; }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) || !u.hostname) return false;
  const host = parseHost(hostHeader);
  const from = parseHost(u.host);
  if (!host || !from) return false;
  const port = defaultPort(u.protocol);
  return from.host === host.host && (from.port || port) === (host.port || port);
}

export interface OriginInput {
  origin?: string;
  referer?: string;
  secFetchSite?: string;
  host?: string;
  /** how the request came in, and on which port: the same port also serves the apps, by the other scheme */
  secure?: boolean;
  port?: number;
}

/** Is this the origin of the apps behind AtlasOS: this host and port, but https where AtlasOS speaks http, or the reverse? */
function isGuest(source: string, h: OriginInput): boolean {
  if (h.port === undefined || h.secure === undefined) return false;
  try {
    const u = new URL(source);
    // a proxy in front that adds https comes from another port and stays allowed
    return Number(u.port) === h.port && (u.protocol === 'https:') !== h.secure;
  } catch {
    return false;
  }
}

/** null = acceptable; otherwise the plain reason for refusing. See the note at the top for missing Origin. */
export function originProblem(h: OriginInput): string | null {
  const foreign = 'Refused: this request came from a different web page than AtlasOS itself.';
  const same = (source: string) => sameOrigin(source, h.host) && !isGuest(source, h);
  if (h.origin !== undefined) return same(h.origin) ? null : foreign;
  if (h.referer !== undefined && h.referer !== '') return same(h.referer) ? null : foreign;
  if (h.secFetchSite !== undefined && !['same-origin', 'none'].includes(h.secFetchSite)) return foreign;
  return null;
}

/** The same for a request to an app behind AtlasOS: from the app's own pages, or a page opened by the owner. */
export function guestProblem(h: { origin?: string; secFetchSite?: string; secFetchMode?: string; host?: string; secure: boolean }): string | null {
  const foreign = 'Refused: this request came from a different web page than the app itself.';
  if (h.origin !== undefined) return h.origin.startsWith(h.secure ? 'https://' : 'http://') && sameOrigin(h.origin, h.host) ? null : foreign;
  if (h.secFetchSite !== undefined && !['same-origin', 'none'].includes(h.secFetchSite) && h.secFetchMode !== 'navigate') return foreign;
  return null;
}

/**
 * Where the apps behind AtlasOS are for a page opened at this host: the other port, by the same scheme (kernel/bothways.ts).
 * undefined without that port: a page over http never frames one over https, whose certificate the browser may refuse.
 */
export function guestOrigin(host: HostPart | null, secure: boolean, ports: { port: number; httpsPort: number | null }): string | undefined {
  if (!host || !ports.httpsPort) return undefined;
  return `${secure ? 'https' : 'http'}://${urlHost({ host: host.host, port: String(secure ? ports.port : ports.httpsPort) })}`;
}

/** Headers for every response. `host` is the validated host the request came in under (for ws/wss in connect-src), `apps`
 *  the origin of the apps, which may be shown in a frame over the map. */
export function securityHeaders(host: HostPart | null, apps?: string): Record<string, string> {
  const sockets = host ? ` ws://${urlHost(host)} wss://${urlHost(host)}` : '';
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${sockets}`,
    `frame-src 'self'${apps ? ` ${apps}` : ''}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  return {
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()',
  };
}
