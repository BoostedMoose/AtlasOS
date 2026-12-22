// Streams a file with its content type and byte-range support (previews of text, images and PDF).
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';

const TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  ico: 'image/x-icon', avif: 'image/avif', svg: 'image/svg+xml', pdf: 'application/pdf',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4', mkv: 'video/x-matroska', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  json: 'application/json; charset=utf-8', csv: 'text/csv; charset=utf-8', xml: 'text/xml; charset=utf-8',
  md: 'text/markdown; charset=utf-8', zip: 'application/zip',
  // pages are shown as source, never run inside AtlasOS
  html: 'text/plain; charset=utf-8', htm: 'text/plain; charset=utf-8', js: 'text/plain; charset=utf-8', mjs: 'text/plain; charset=utf-8',
};

export async function contentType(file: string): Promise<string> {
  const ext = extname(file).slice(1).toLowerCase();
  if (TYPES[ext]) return TYPES[ext];
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(buf, 0, 4096, 0);
    return buf.subarray(0, bytesRead).includes(0) ? 'application/octet-stream' : 'text/plain; charset=utf-8';
  } finally {
    await fh.close();
  }
}

/** Parse `bytes=a-b`, `bytes=a-`, `bytes=-n`. null: not satisfiable. */
export function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number;
  let end: number;
  if (m[1] === '') {
    const n = Number(m[2]);
    start = Math.max(size - n, 0);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return null;
  return { start, end };
}

export async function sendFile(req: FastifyRequest, reply: FastifyReply, file: string) {
  const st = await stat(file);
  if (!st.isFile()) return reply.code(400).send({ ok: false, error: 'That is a folder, not a file.' });
  const type = await contentType(file);
  reply.header('Content-Type', type)
    .header('Accept-Ranges', 'bytes')
    .header('X-Content-Type-Options', 'nosniff')
    // the browser's own PDF view does not start in a sandbox; a PDF cannot act on this page either way
    .header('Content-Security-Policy', type === 'application/pdf' ? "frame-ancestors 'self'" : "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'")
    .header('X-Frame-Options', 'SAMEORIGIN')
    .header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(basename(file)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`)
    .header('Last-Modified', st.mtime.toUTCString())
    .header('Cache-Control', 'private, no-cache');
  const header = req.headers.range;
  if (header) {
    const r = parseRange(header, st.size);
    if (!r) return reply.code(416).header('Content-Range', `bytes */${st.size}`).send();
    return reply.code(206)
      .header('Content-Range', `bytes ${r.start}-${r.end}/${st.size}`)
      .header('Content-Length', r.end - r.start + 1)
      .send(createReadStream(file, { start: r.start, end: r.end }));
  }
  return reply.header('Content-Length', st.size).send(createReadStream(file));
}
