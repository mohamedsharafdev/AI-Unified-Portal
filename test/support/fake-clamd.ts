import { createServer, type Server } from 'node:net';

/** EICAR test signature: every real AV product flags it; it is harmless. */
export const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/**
 * Minimal clamd speaking the INSTREAM protocol the scanner uses: reads
 * length-prefixed chunks until a zero-length chunk, then answers OK or FOUND.
 * Only for tests; CI also runs the real ClamAV image.
 */
export async function startFakeClamd(opts: { failNext?: () => boolean } = {}): Promise<{ port: number; close(): Promise<void> }> {
  const server: Server = createServer((sock) => {
    let buf = Buffer.alloc(0);
    let commandRead = false;
    const data: Buffer[] = [];
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, Buffer.isBuffer(d) ? d : Buffer.from(d)]);
      if (!commandRead) {
        const nul = buf.indexOf(0);
        if (nul < 0) return;
        if (buf.subarray(0, nul).toString() !== 'zINSTREAM') return void sock.end('UNKNOWN COMMAND\0');
        buf = buf.subarray(nul + 1);
        commandRead = true;
      }
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len === 0) {
          if (opts.failNext?.()) return void sock.destroy();
          const content = Buffer.concat(data).toString('latin1');
          sock.end(content.includes(EICAR) ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
          return;
        }
        if (buf.length < 4 + len) return;
        data.push(buf.subarray(4, 4 + len));
        buf = buf.subarray(4 + len);
      }
    });
    sock.on('error', () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return { port, close: () => new Promise((r) => server.close(() => r())) };
}
