import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query, Req, StreamableFile } from '@nestjs/common';
import type { Request } from 'express';
import { invalid } from '../shared/errors/domain-error';
import { DOCX_MAX_BYTES, DOCX_TYPE, DocumentsService } from './documents.service';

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

const file = (f: { fileName: string; data: Buffer; type?: string }) =>
  new StreamableFile(f.data, { type: f.type ?? DOCX_TYPE, disposition: `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}` });

/** Studio: Word templates of a service (/api/v1/studio/...). */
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
    return file(await this.documents.versionFile(id));
  }

  /** The template filled with sample answers, to check the mapping before publishing. */
  @Get('documents/versions/:id/sample')
  @Header('Cache-Control', 'private, no-store')
  async sample(@Param('id') id: string) {
    return file(await this.documents.sample(id));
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

  /** ?format=docx (default) or pdf. */
  @Get(':id/file')
  @Header('Cache-Control', 'private, no-store')
  async download(@Param('id') id: string, @Query('format') format: string | undefined) {
    return file(await this.documents.download(id, format));
  }
}
