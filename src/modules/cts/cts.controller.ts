import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import type { Request } from 'express';
import { invalid } from '../../platform/shared/errors/domain-error';
import { CtsMemoService } from './cts-memo.service';
import { CtsService } from './cts.service';
import { DOCX_MAX_BYTES, DOCX_TYPE, CtsWordService } from './cts-word.service';

async function readBody(req: Request): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > DOCX_MAX_BYTES) throw invalid('file_too_large', 'The Word file must be 10 MB or smaller');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const versionNo = (v?: string) => {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw invalid('invalid_version', 'version must be a positive whole number');
  return n;
};

@Controller('cts')
export class CtsController {
  constructor(
    private readonly cts: CtsService,
    private readonly word: CtsWordService,
    private readonly memos: CtsMemoService,
  ) {}

  /** The memo page: details, recipients, who has it open in Word, and the current version. */
  @Get('letters/:id')
  memo(@Param('id', ParseUUIDPipe) id: string) {
    return this.memos.view(id);
  }

  /** A recipient opened the memo (a CC copy ends here). */
  @Post('letters/:id/read')
  @HttpCode(200)
  read(@Param('id', ParseUUIDPipe) id: string) {
    return this.memos.markRead(id);
  }

  /** A recipient for action has dealt with the memo. */
  @Post('letters/:id/done')
  @HttpCode(200)
  done(@Param('id', ParseUUIDPipe) id: string) {
    return this.memos.markDone(id);
  }

  @Put('letters/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.memos.update(id, body);
  }

  /** The memo as it will be sent (details filled in, approvals so far), as a PDF. ?version=n */
  @Get('letters/:id/preview')
  async preview(@Param('id', ParseUUIDPipe) id: string, @Query('version') version?: string) {
    const pdf = await this.memos.preview(id, versionNo(version));
    if (!pdf) throw new ServiceUnavailableException({ code: 'preview_unavailable', message: 'The preview cannot be made right now' });
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: 'inline' });
  }

  /** ?ids=a,b,c: for each letter or delivery task the caller can see, what the inbox shows (reference, purpose...). */
  @Get('summaries')
  summaries(@Query('ids') ids?: string) {
    return this.cts.summaries(
      (ids ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }

  /** ?ids=a,b,c: the direction of each letter (or delivery task) the caller can see. */
  @Get('directions')
  directions(@Query('ids') ids?: string) {
    return this.cts.directions(
      (ids ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }

  @Get('units')
  units() {
    return this.cts.units();
  }

  @Get('parties')
  parties() {
    return this.cts.parties();
  }

  /** Opens the memo in Word on the person's computer: the address for Word, and the lock. */
  @Post('letters/:id/word')
  @HttpCode(200)
  startEdit(@Param('id', ParseUUIDPipe) id: string) {
    return this.word.startEdit(id);
  }

  @Delete('letters/:id/word')
  @HttpCode(204)
  async endEdit(@Param('id', ParseUUIDPipe) id: string) {
    await this.word.endEdit(id);
  }

  @Get('letters/:id/word')
  async lock(@Param('id', ParseUUIDPipe) id: string) {
    return { lock: await this.word.lock(id) };
  }

  @Get('letters/:id/versions')
  versions(@Param('id', ParseUUIDPipe) id: string) {
    return this.word.versions(id);
  }

  /** ?version=n for an older one; the current file otherwise. */
  @Get('letters/:id/file')
  async file(@Param('id', ParseUUIDPipe) id: string, @Query('version') version?: string) {
    const f = await this.word.file(id, versionNo(version));
    return new StreamableFile(f.data, {
      type: DOCX_TYPE,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
    });
  }

  /** The fallback to Word's own save: the .docx as the request body becomes the next version. */
  @Put('letters/:id/file')
  async upload(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.word.upload(id, await readBody(req));
  }

  @Post('letters/:id/versions/:no/restore')
  @HttpCode(200)
  restore(@Param('id', ParseUUIDPipe) id: string, @Param('no') no: string) {
    return this.word.restore(id, versionNo(no)!);
  }
}
