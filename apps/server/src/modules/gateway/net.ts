// Who may reach the service routes: only addresses of a private network or a VPN, even when the server is reachable
// otherwise (the owner's rule: VPN only, never a forwarded port).
import { BlockList, isIP } from 'node:net';

const own = new BlockList();
for (const [net, bits] of [
  ['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16],
  ['100.64.0.0', 10], // mesh VPNs (Tailscale)
] as const) own.addSubnet(net, bits, 'ipv4');
own.addAddress('::1', 'ipv6');
own.addSubnet('fc00::', 7, 'ipv6');
own.addSubnet('fe80::', 10, 'ipv6');

/** "::ffff:192.168.1.5" → "192.168.1.5"; zone ids and brackets removed */
export function plainIp(ip: string): string {
  return ip.trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
}

export function isPrivateAddress(ip: string): boolean {
  const a = plainIp(ip);
  const kind = isIP(a);
  return kind !== 0 && own.check(a, kind === 6 ? 'ipv6' : 'ipv4');
}

/** What a proxy or tunnel in front of AtlasOS says about where a request really came from. */
const FORWARD = ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip'];

/** null: comes from the private network; otherwise the address (or header) that does not. */
export function outsider(ip: string, headers: Record<string, string | string[] | undefined>): string | null {
  if (!isPrivateAddress(ip)) return ip;
  // a tunnel program on this machine would make everybody look local
  for (const name of FORWARD) {
    const v = headers[name];
    if (v === undefined) continue;
    for (const part of String(v).split(',')) {
      const a = part.trim().replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1');
      if (!isPrivateAddress(a)) return a.slice(0, 60) || name;
    }
  }
  if (headers.forwarded !== undefined) {
    for (const m of String(headers.forwarded).matchAll(/for=("?)(\[[^\]]*\]|[^;,"\s]*)/gi)) {
      const a = m[2].replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1');
      if (!isPrivateAddress(a)) return a.slice(0, 60) || 'forwarded';
    }
  }
  return null;
}

/** Order for showing this machine's addresses: home network, VPN, then virtual networks (Docker, WSL). */
export function addressRank(ip: string): number {
  if (/^192\.168\./.test(ip)) return 0;
  if (/^10\./.test(ip)) return 1;
  if (/^100\./.test(ip)) return 2;
  return 3;
}
