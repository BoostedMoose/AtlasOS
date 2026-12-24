// One port, two kinds of connection. AtlasOS answers http on one port and https on another; what arrives there as the
// other kind goes to a second server. For the browser that is another origin (the scheme differs), so pages served
// there are kept apart from AtlasOS, and no further port has to be opened in the firewall.
import type { Server, Socket } from 'node:net';

/** a TLS connection opens with a handshake record, whose first byte is 22; no http request does */
const TLS = 22;
const SILENT_MS = 60_000;

/**
 * From now on `server` keeps the connections of its own kind and hands the others to `other`.
 * `sockets` holds the ones handed over: whoever closes `server` has to end them, it waits for them otherwise.
 */
export function split(server: Server, kind: 'http' | 'https', other: Server, sockets: Set<Socket>) {
  const own = server.listeners('connection') as ((s: Socket) => void)[];
  server.removeAllListeners('connection');
  server.on('connection', (socket: Socket) => {
    const drop = () => socket.destroy();
    const timer = setTimeout(drop, SILENT_MS);
    const done = () => clearTimeout(timer);
    socket.on('error', drop);
    socket.once('close', done);
    // closed without a word (the keeper looks whether the port answers): nobody else would end it, and a stop would wait for it
    socket.once('end', drop);
    socket.once('data', (first: Buffer) => {
      done();
      socket.off('close', done);
      socket.off('end', drop);
      socket.pause();
      socket.unshift(first);
      if ((first[0] === TLS) === (kind === 'https')) for (const l of own) l.call(server, socket);
      else {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
        other.emit('connection', socket);
      }
      process.nextTick(() => socket.resume());
    });
  });
}
