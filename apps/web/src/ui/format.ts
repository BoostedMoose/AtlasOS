// Small formatters shared by the shell and the panels. Times are epoch milliseconds.

export function fmtDur(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

export function fmtAgo(ts: number | undefined | null, now = Date.now()): string {
  if (!ts) return '–';
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 20) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** time until ts, e.g. "1h 12m" */
export function fmtIn(ts: number | undefined, now = Date.now()): string {
  if (!ts) return '–';
  const s = Math.max(0, Math.floor((ts - now) / 1000));
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

export function fmtSize(bytes: number | undefined | null): string {
  if (bytes == null || !Number.isFinite(bytes)) return '–';
  if (bytes < 1024) return `${bytes} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let b = bytes;
  let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
  return `${b >= 100 ? Math.round(b) : b.toFixed(1)} ${u[i]}`;
}

export function fmtGb(gb: number | undefined | null): string {
  if (gb == null || !Number.isFinite(gb)) return '–';
  if (gb >= 1000) return `${(gb / 1000).toFixed(2).replace(/\.?0+$/, '')} TB`;
  if (gb >= 100) return `${Math.round(gb)} GB`;
  return `${gb.toFixed(1)} GB`;
}

export function fmtTok(n: number | undefined | null): string {
  if (!n) return '0';
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}

export const hms = (ts: number) => new Date(ts).toTimeString().slice(0, 8);

export function fmtDate(ts: number | undefined | null, now = Date.now()): string {
  if (!ts) return '–';
  const d = new Date(ts);
  const today = new Date(now);
  const hm = d.toTimeString().slice(0, 5);
  if (d.toDateString() === today.toDateString()) return `today ${hm}`;
  const y = new Date(now - 86400000);
  if (d.toDateString() === y.toDateString()) return `yesterday ${hm}`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export const pct = (v: number | null | undefined) => (v == null ? '–' : `${Math.round(v)}%`);

const EXT: Record<string, string> = {
  c: 'C source', h: 'C header', cpp: 'C++ source', hpp: 'C++ header', ts: 'TypeScript', tsx: 'TypeScript JSX', js: 'JavaScript', mjs: 'JavaScript',
  py: 'Python', rs: 'Rust', go: 'Go', dts: 'Devicetree', overlay: 'DT overlay', conf: 'Kconfig', md: 'Markdown', json: 'JSON', yaml: 'YAML',
  yml: 'YAML', toml: 'TOML', sql: 'SQL', css: 'CSS', html: 'HTML', sh: 'Shell script', ps1: 'PowerShell', txt: 'Text', log: 'Log',
  jpg: 'JPEG image', jpeg: 'JPEG image', png: 'PNG image', gif: 'GIF image', webp: 'WebP image', svg: 'SVG image', pdf: 'PDF document',
  mp4: 'MP4 video', mov: 'QuickTime video', mkv: 'MKV video', mp3: 'MP3 audio', flac: 'FLAC audio', wav: 'WAV audio', zip: 'ZIP archive',
  docx: 'Word document', xlsx: 'Excel sheet', bin: 'Binary', hex: 'Intel HEX', dbc: 'CAN database', cmake: 'CMake',
};

export const extOf = (name: string) => /\.([a-z_0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
export const typeOf = (name: string, dir?: boolean) => (dir ? 'Folder' : EXT[extOf(name)] ?? `${(extOf(name) || 'file').toUpperCase()} file`);

export type FileKind = 'dir' | 'img' | 'vid' | 'aud' | 'pdf' | 'doc' | 'bin' | 'code';
export function fileKind(name: string, dir?: boolean): FileKind {
  if (dir) return 'dir';
  const e = extOf(name);
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(e)) return 'img';
  if (['mp4', 'mov', 'mkv', 'webm'].includes(e)) return 'vid';
  if (['mp3', 'flac', 'wav', 'ogg', 'm4a'].includes(e)) return 'aud';
  if (e === 'pdf') return 'pdf';
  if (['docx', 'xlsx', 'pptx', 'odt'].includes(e)) return 'doc';
  if (['bin', 'hex', 'exe', 'dll', 'so', 'zip', '7z', 'gz', 'iso', 'elf'].includes(e)) return 'bin';
  return 'code';
}

/** last path segment, for both separators */
export const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

/** files that hold keys or passwords by their name: never shown before the owner opens them */
export const isSecret = (name: string) => /^\.env(\.|$)|^\.(npmrc|netrc|pgpass|git-credentials)$|^id_(rsa|dsa|ecdsa|ed25519)|\.(env|pem|key|p12|pfx|ppk|jks|kdbx?|ovpn|gpg|asc)$|secret|passw(ord|ort|ö|oe)|credential|(^|[-_.])tokens?\.(json|txt|ya?ml)$/i.test(name);
