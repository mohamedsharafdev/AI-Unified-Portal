import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import type { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../shared/config/config';

export interface ScanResult {
  verdict: 'clean' | 'infected';
  signature?: string;
  sha256: string;
  size: number;
}

export interface VirusScanner {
  scan(stream: Readable): Promise<ScanResult>;
}

export const VIRUS_SCANNER = Symbol('VIRUS_SCANNER');

const CHUNK = 64 * 1024;

/**
 * ClamAV over the clamd INSTREAM protocol. Streams the file in chunks (never
 * buffers it whole) and computes its SHA-256 on the way, so the stored
 * checksum is verified by the same pass.
 */
@Injectable()
export class ClamdScanner implements VirusScanner {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  scan(stream: Readable): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      const socket = new Socket();
      const hash = createHash('sha256');
      let size = 0;
      let reply = '';
      let settled = false;
      const fail = (e: Error) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        stream.destroy();
        reject(e);
      };
      socket.setTimeout(120_000, () => fail(new Error('clamd timed out')));
      socket.on('error', fail);
      socket.on('data', (d) => (reply += d.toString('utf8')));
      socket.on('end', () => {
        if (settled) return;
        settled = true;
        const text = reply.replace(/\0/g, '').trim();
        const found = /^stream: (.+) FOUND$/.exec(text);
        if (found) resolve({ verdict: 'infected', signature: found[1], sha256: hash.digest('hex'), size });
        else if (text === 'stream: OK') resolve({ verdict: 'clean', sha256: hash.digest('hex'), size });
        else reject(new Error(`clamd: ${text || 'no reply'}`));
      });
      socket.connect(this.config.CLAMD_PORT, this.config.CLAMD_HOST, async () => {
        try {
          socket.write('zINSTREAM\0');
          for await (const piece of stream) {
            const buf = Buffer.isBuffer(piece) ? piece : Buffer.from(piece as Uint8Array);
            hash.update(buf);
            size += buf.length;
            for (let o = 0; o < buf.length; o += CHUNK) {
              const part = buf.subarray(o, o + CHUNK);
              const len = Buffer.alloc(4);
              len.writeUInt32BE(part.length);
              if (!socket.write(Buffer.concat([len, part]))) await new Promise((r) => socket.once('drain', r));
            }
          }
          socket.end(Buffer.alloc(4)); // zero-length chunk ends the stream
        } catch (e) {
          fail(e as Error);
        }
      });
    });
  }
}
