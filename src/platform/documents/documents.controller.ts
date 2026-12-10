import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query, Req, StreamableFile } from '@nestjs/common';
import type { Request } from 'express';
import { invalid } from '../shared/errors/domain-error';
import { DOCX_MAX_BYTES, DOCX_TYPE, DocumentsService, IMAGE_MAX_BYTES } from './documents.service';

/** Reads a file sent as the request body itself (not JSON), refusing anything over the limit. */
async function readBody(req: Request, max: number, message: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw invalid('file_too_large', message);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const image = (img: { contentType: string; data: Buffer | Uint8Array }) =>
  new StreamableFile(Buffer.from(img.data), { type: img.contentType, disposition: 'inline' });
const word = (f: { fileName: string; data: Buffer }) =>
  new StreamableFile(f.data, { type: DOCX_TYPE, disposition: `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}` });

/** A person's own signatures (/api/v1/me/signatures). */
@Controller('me/signatures')
export class SignatureController {
  constructor(private readonly documents: DocumentsService) {}

  @Get()
  list() {
    return this.documents.mySignatures();
  }

  /** Body: the PNG or JPEG itself. ?source=drawn|uploaded */
  @Put(':locale')
  async set(@Param('locale') locale: string, @Query('source') source: string | undefined, @Req() req: Request) {
    return this.documents.setMySignature(locale, source, await readBody(req, IMAGE_MAX_BYTES, 'The image must be 256 KB or smaller'));
  }

  @Delete(':locale')
  @HttpCode(204)
  async remove(@Param('locale') locale: string) {
    await this.documents.removeMySignature(locale);
  }

  @Get(':locale/image')
  @Header('Cache-Control', 'private, no-store')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async image(@Param('locale') locale: string) {
    return image(await this.documents.mySignatureImage(locale));
  }
}

/** Studio: Word templates of a service, department stamps, people's signatures (/api/v1/studio/documents). */
@Controller('studio')
export class StudioDocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get('apps/:app/services/:code/documents')
  templates(@Param('app') app: string, @Param('code') code: string) {
    return this.documents.templates(app, code);
  }

  @Post('apps/:app/services/:code/documents')
  create(@Param('app') app: string, @Param('code') code: string, @Body() body: unknown) {
    return this.documents.createTemplate(app, code, body);
  }

  @Get('documents/templates/:id')
  template(@Param('id') id: string) {
    return this.documents.template(id);
  }

  /** Body: the .docx itself. ?fileName=... (&locale=ar|en) */
  @Put('documents/templates/:id/draft/file')
  async upload(@Param('id') id: string, @Query('fileName') fileName: string, @Query('locale') locale: string | undefined, @Req() req: Request) {
    return this.documents.uploadDraft(id, fileName, await readBody(req, DOCX_MAX_BYTES, 'The Word file must be 2 MB or smaller'), locale);
  }

  @Post('documents/templates/:id/draft')
  @HttpCode(200)
  startDraft(@Param('id') id: string) {
    return this.documents.startDraft(id);
  }

  @Put('documents/templates/:id/draft')
  update(@Param('id') id: string, @Body() body: unknown) {
    return this.documents.updateDraft(id, body);
  }

  @Delete('documents/templates/:id/draft')
  discard(@Param('id') id: string) {
    return this.documents.discardDraft(id);
  }

  @Post('documents/templates/:id/publish')
  @HttpCode(200)
  publish(@Param('id') id: string) {
    return this.documents.publish(id);
  }

  @Put('documents/templates/:id/active')
  active(@Param('id') id: string, @Body() body: { active?: unknown }) {
    return this.documents.setActive(id, body?.active);
  }

  @Get('documents/versions/:id/file')
  async file(@Param('id') id: string) {
    return word(await this.documents.versionFile(id));
  }

  /** The template filled with sample answers, to check the mapping before publishing. */
  @Get('documents/versions/:id/sample')
  @Header('Cache-Control', 'private, no-store')
  async sample(@Param('id') id: string) {
    return word(await this.documents.sample(id));
  }

  @Get('documents/stamps')
  stamps() {
    return this.documents.stamps();
  }

  /** Body: the PNG or JPEG itself. ?source=generated|uploaded */
  @Put('documents/stamps/:unitId')
  async setStamp(@Param('unitId') unitId: string, @Query('source') source: string | undefined, @Req() req: Request) {
    return this.documents.setStamp(unitId, source, await readBody(req, IMAGE_MAX_BYTES, 'The image must be 256 KB or smaller'));
  }

  @Delete('documents/stamps/:unitId')
  @HttpCode(204)
  async removeStamp(@Param('unitId') unitId: string) {
    await this.documents.removeStamp(unitId);
  }

  @Get('documents/stamps/:unitId/image')
  @Header('Cache-Control', 'private, no-store')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async stampImage(@Param('unitId') unitId: string) {
    return image(await this.documents.stampImage(unitId));
  }

  @Get('people/:userId/signatures')
  signaturesOf(@Param('userId') userId: string) {
    return this.documents.signaturesOf(userId);
  }

  @Delete('people/:userId/signatures/:locale')
  @HttpCode(204)
  async removeSignatureOf(@Param('userId') userId: string, @Param('locale') locale: string) {
    await this.documents.removeSignatureOf(userId, locale);
  }
}

/** A request's generated documents (/api/v1/documents). */
@Controller('documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get('tasks/:taskId')
  forTask(@Param('taskId') taskId: string) {
    return this.documents.forTask(taskId);
  }

  @Get(':id/file')
  @Header('Cache-Control', 'private, no-store')
  async download(@Param('id') id: string) {
    return word(await this.documents.download(id));
  }
}
