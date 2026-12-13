import { All, Controller, HttpException, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../../platform/shared/auth/public.decorator';
import { CtsMemoService } from './cts-memo.service';
import { DOCX_MAX_BYTES, DOCX_TYPE, CtsWordService, type DavSession } from './cts-word.service';

const ALLOW = 'OPTIONS, GET, HEAD, PUT, PROPFIND, LOCK, UNLOCK';
interface Reply {
  status: number;
  headers?: Record<string, string>;
  body?: Buffer | string;
}
const XML = { 'Content-Type': 'application/xml; charset=utf-8' };
const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function readBody(req: Request, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * The WebDAV end Word talks to when a person presses "Edit in Word": open (GET), save with
 * Ctrl S (PUT), and keep the file locked while it is open (LOCK / UNLOCK). Word cannot send the
 * portal's sign-in, so the address carries a short-lived secret instead (see CtsWordService).
 * Everything after the secret runs as that person, under their own row-level security.
 */
@Controller('cts/dav')
export class CtsDavController {
  constructor(
    private readonly word: CtsWordService,
    private readonly memos: CtsMemoService,
  ) {}

  @Public()
  @All([':token', ':token/:file'])
  async handle(@Req() req: Request, @Res() res: Response): Promise<void> {
    const token = String(req.params.token ?? '');
    const isFile = !!req.params.file;
    res.setHeader('DAV', '1, 2');
    res.setHeader('MS-Author-Via', 'DAV');
    res.setHeader('Allow', ALLOW);
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }
    // Read the body before the transaction opens, so a slow upload never holds a connection.
    let body: Buffer | null = null;
    if (req.method === 'PUT') {
      body = await readBody(req, DOCX_MAX_BYTES);
      if (!body) {
        res.status(413).end();
        return;
      }
    } else if (req.method === 'LOCK' || req.method === 'PROPFIND') {
      await readBody(req, 64 * 1024);
    }
    try {
      // The answer is written only after the transaction commits, so Word never hears "saved"
      // for a version that did not make it.
      const reply = await this.word.asSession(token, (s) => this.dispatch(req, s, isFile, body));
      if (reply === null) {
        res.status(404).end();
        return;
      }
      res.status(reply.status);
      for (const [k, v] of Object.entries(reply.headers ?? {})) res.setHeader(k, v);
      if (req.method === 'HEAD' || reply.body === undefined) res.end();
      else res.end(reply.body);
    } catch (e) {
      const code = e instanceof HttpException ? ((e.getResponse() as { code?: string }).code ?? '') : '';
      if (res.headersSent) return;
      res
        .status(code === 'cts_locked' ? 423 : code === 'cts_not_editable' || code === 'cts_not_author' ? 403 : e instanceof HttpException ? e.getStatus() : 500)
        .end();
    }
  }

  private async dispatch(req: Request, s: DavSession, isFile: boolean, body: Buffer | null): Promise<Reply> {
    switch (req.method) {
      case 'GET':
      case 'HEAD': {
        const f = await this.memos.wordFile(s.correspondenceId);
        return {
          status: 200,
          headers: {
            'Content-Type': DOCX_TYPE,
            'Content-Length': String(f.data.length),
            ETag: `"${f.sha256}"`,
            'Last-Modified': f.createdAt.toUTCString(),
          },
          body: f.data,
        };
      }
      case 'PROPFIND': {
        const f = await this.memos.wordFile(s.correspondenceId);
        const href = req.originalUrl.split('?')[0]!;
        const fileEntry = (h: string) =>
          `<d:response><d:href>${xmlEscape(h)}</d:href><d:propstat><d:prop>` +
          `<d:displayname>${xmlEscape(f.fileName)}</d:displayname><d:resourcetype/>` +
          `<d:getcontenttype>${DOCX_TYPE}</d:getcontenttype><d:getcontentlength>${f.data.length}</d:getcontentlength>` +
          `<d:getlastmodified>${f.createdAt.toUTCString()}</d:getlastmodified><d:getetag>"${f.sha256}"</d:getetag>` +
          `<d:supportedlock><d:lockentry><d:lockscope><d:exclusive/></d:lockscope><d:locktype><d:write/></d:locktype></d:lockentry></d:supportedlock>` +
          `</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
        const folderEntry = (h: string) =>
          `<d:response><d:href>${xmlEscape(h)}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop>` +
          `<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
        const entries = isFile
          ? fileEntry(href)
          : folderEntry(href.endsWith('/') ? href : `${href}/`) +
            (req.headers.depth === '0' ? '' : fileEntry(`${href.replace(/\/$/, '')}/${encodeURIComponent(f.fileName)}`));
        return {
          status: 207,
          headers: XML,
          body: `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${entries}</d:multistatus>`,
        };
      }
      case 'LOCK': {
        const expires = await this.word.refresh(s);
        const seconds = Math.max(60, Math.round((expires.getTime() - Date.now()) / 1000));
        const lockToken = `opaquelocktoken:${s.sessionId}`;
        return {
          status: 200,
          headers: { ...XML, 'Lock-Token': `<${lockToken}>` },
          body:
            `<?xml version="1.0" encoding="utf-8"?><d:prop xmlns:d="DAV:"><d:lockdiscovery><d:activelock>` +
            `<d:locktype><d:write/></d:locktype><d:lockscope><d:exclusive/></d:lockscope><d:depth>0</d:depth>` +
            `<d:timeout>Second-${seconds}</d:timeout><d:locktoken><d:href>${lockToken}</d:href></d:locktoken>` +
            `</d:activelock></d:lockdiscovery></d:prop>`,
        };
      }
      case 'UNLOCK':
        await this.word.closeFromWord(s);
        return { status: 204 };
      case 'PUT':
        await this.word.saveFromWord(s, body ?? Buffer.alloc(0));
        return { status: 204 };
      default:
        return { status: 405 };
    }
  }
}
