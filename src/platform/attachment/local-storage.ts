import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Controller, Get, HttpCode, Inject, Injectable, NotFoundException, Param, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../shared/auth/public.decorator';
import { APP_CONFIG, type AppConfig } from '../shared/config/config';
import type { ObjectStorage } from './object-storage';
import type { ScanResult, VirusScanner } from './virus-scanner';

/**
 * Local stand-ins for object storage and the virus scanner, so attachments work in the
 * local Docker stack without S3 or ClamAV. Never used in production (config refuses it).
 * Signed links point at this API (/api/v1/dev-storage/...), signed with a secret that
 * lives only in this process, so they behave like short-lived S3 presigned URLs.
 */
const SECRET = randomBytes(32);
const MAX_BYTES = 104_857_600;

interface Grant {
  k: string; // storage key
  m: 'put' | 'get';
  t: string; // content type (put) or file name (get)
  e: number; // expiry, epoch seconds
}

function sign(g: Grant): string {
  const body = Buffer.from(JSON.stringify(g)).toString('base64url');
  return `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`;
}

function verify(token: string, mode: Grant['m']): Grant {
  const [body, mac] = token.split('.');
  if (!body || !mac) throw new NotFoundException();
  const want = createHmac('sha256', SECRET).update(body).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new NotFoundException();
  const g = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Grant;
  if (g.m !== mode || g.e < Date.now() / 1000) throw new NotFoundException();
  return g;
}

@Injectable()
export class LocalObjectStorage implements ObjectStorage {
  private readonly root: string;
  private readonly base: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.root = path.resolve(config.LOCAL_STORAGE_DIR);
    this.base = '/api/v1/dev-storage';
  }

  /** Storage keys are opaque (tenant/task/uuid); anything else is refused, so a key never leaves the root. */
  file(key: string): string {
    if (!/^(quarantine\/)?[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key)) throw new NotFoundException();
    return path.join(this.root, key);
  }

  async presignPut(key: string, contentType: string, ttlSeconds: number): Promise<string> {
    this.file(key);
    return `${this.base}/${sign({ k: key, m: 'put', t: contentType, e: Math.floor(Date.now() / 1000) + ttlSeconds })}`;
  }

  async presignGet(key: string, fileName: string, ttlSeconds: number): Promise<string> {
    return `${this.base}/${sign({ k: key, m: 'get', t: fileName, e: Math.floor(Date.now() / 1000) + ttlSeconds })}`;
  }

  async head(key: string): Promise<{ size: number } | null> {
    try {
      return { size: (await stat(this.file(key))).size };
    } catch {
      return null;
    }
  }

  async read(key: string): Promise<Readable> {
    return createReadStream(this.file(key));
  }

  async move(fromKey: string, toKey: string): Promise<void> {
    const to = this.file(toKey);
    await mkdir(path.dirname(to), { recursive: true });
    await rename(this.file(fromKey), to);
  }

  async write(key: string, body: Readable): Promise<void> {
    const to = this.file(key);
    await mkdir(path.dirname(to), { recursive: true });
    let size = 0;
    body.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BYTES) body.destroy(new Error('too large'));
    });
    await pipeline(body, createWriteStream(to));
  }
}

/** Stand-in scanner: flags the EICAR test file (so the infected path can be tried), passes the rest. */
@Injectable()
export class LocalScanner implements VirusScanner {
  async scan(stream: Readable): Promise<ScanResult> {
    const hash = createHash('sha256');
    let size = 0;
    let head = '';
    for await (const chunk of stream) {
      const b = chunk as Buffer;
      hash.update(b);
      size += b.length;
      if (head.length < 256) head += b.toString('latin1', 0, Math.min(b.length, 256));
    }
    const infected = head.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE');
    return infected ? { verdict: 'infected', signature: 'Eicar-Test-Signature', sha256: hash.digest('hex'), size } : { verdict: 'clean', sha256: hash.digest('hex'), size };
  }
}

/** Upload and download for signed local links (public: the signature is the permission, as with S3). */
@Controller('dev-storage')
export class DevStorageController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly storage: LocalObjectStorage,
  ) {}

  @Public()
  @Put(':token')
  @HttpCode(200)
  async put(@Param('token') token: string, @Req() req: Request): Promise<{ ok: true }> {
    if (this.config.STORAGE_DRIVER !== 'local') throw new NotFoundException();
    const g = verify(token, 'put');
    await this.storage.write(g.k, req);
    return { ok: true };
  }

  @Public()
  @Get(':token')
  async get(@Param('token') token: string, @Res() res: Response): Promise<void> {
    if (this.config.STORAGE_DRIVER !== 'local') throw new NotFoundException();
    const g = verify(token, 'get');
    // A file whose bytes are gone (say, the container was recreated) answers 404, not a dropped connection.
    if (!(await this.storage.head(g.k))) throw new NotFoundException();
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(g.t)}`);
    res.setHeader('Content-Type', 'application/octet-stream');
    await pipeline(await this.storage.read(g.k), res);
  }
}
