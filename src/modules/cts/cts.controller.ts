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

  /** Outgoing: how an external party's copy went out { partyId, method, note?, at? }. */
  @Post('letters/:id/dispatch')
  @HttpCode(200)
  dispatch(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.memos.dispatch(id, body);
  }

  /** The incoming mail clerk registers a letter from an external party; it is sent on at once. */
  @Post('incoming')
  registerIncoming(@Body() body: unknown) {
    return this.memos.registerIncoming(body);
  }

  @Put('letters/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.memos.update(id, body);
  }

  /** The memo as it will be sent (details filled in, approvals so far), as a PDF. ?version=n */
  @Get('letters/:id/route')
  route(@Param('id', ParseUUIDPipe) id: string, @Query('workflow') workflow?: string) {
    return this.memos.route(id, workflow && /^[0-9a-f-]{36}$/i.test(workflow) ? workflow : undefined);
  }

  /** The approval workflows the author can pick for this memo (Studio flows and the service's own). */
  @Get('letters/:id/workflows')
  workflows(@Param('id', ParseUUIDPipe) id: string) {
    return this.memos.workflows(id);
  }

  /** Transfer without an approval workflow: { people, cc, purpose, comment }; the memo is sent to them at once. */
  @Post('letters/:id/transfer')
  @HttpCode(200)
  transfer(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.memos.transfer(id, body);
  }

  /** Memos and cases to link, found by any part of their number, reference or title. */
  /** The memo's whole record, for its tracking. */
  @Get('letters/:id/history')
  history(@Param('id', ParseUUIDPipe) id: string) {
    return this.memos.history(id);
  }

  /** A copy, a reminder, a question, or one's own part completed { kind, people?, note?, stageKey? }. */
  @Post('letters/:id/actions')
  @HttpCode(200)
  act(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.memos.act(id, body);
  }

  @Get('link-search')
  linkSearch(@Query('q') q?: string, @Query('memo') memo?: string) {
    return this.memos.linkSearch(q ?? '', memo && /^[0-9a-f-]{36}$/i.test(memo) ? memo : undefined);
  }

  /** Memos and cases linked to the memo (both ways); link one; remove a link made here. */
  @Get('letters/:id/links')
  links(@Param('id', ParseUUIDPipe) id: string) {
    return this.memos.links(id);
  }

  @Post('letters/:id/links')
  @HttpCode(200)
  addLink(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.memos.addLink(id, body);
  }

  @Delete('letters/:id/links/:taskId')
  removeLink(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) taskId: string) {
    return this.memos.removeLink(id, taskId);
  }

  /** The memo's verification QR code and the page it opens, once it is sent. */
  @Get('letters/:id/qr')
  qr(@Param('id', ParseUUIDPipe) id: string) {
    return this.memos.qr(id);
  }

  @Get('letters/:id/preview')
  async preview(@Param('id', ParseUUIDPipe) id: string, @Query('version') version?: string) {
    const pdf = await this.memos.preview(id, versionNo(version));
    if (!pdf)
      throw new ServiceUnavailableException({
        code: 'preview_unavailable',
        message: 'The preview cannot be made right now',
      });
    return new StreamableFile(pdf, {
      type: 'application/pdf',
      disposition: 'inline',
    });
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

  @Get('parties/admin')
  partyList() {
    return this.cts.partyList();
  }

  @Post('parties')
  createParty(@Body() body: unknown) {
    return this.cts.saveParty(null, body);
  }

  @Put('parties/:id')
  updateParty(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.cts.saveParty(id, body);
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

  /** Memo templates (Studio > Memo templates): the list, a file, add one (the .docx as the body; ?name=&nameAr=&fileName=), change, replace the file, remove. */
  @Get('memo-templates')
  templates() {
    return this.word.templates();
  }

  @Get('memo-templates/:tid/file')
  async templateFile(@Param('tid', ParseUUIDPipe) tid: string) {
    const f = await this.word.templateFile(tid);
    return new StreamableFile(f.data, {
      type: DOCX_TYPE,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
    });
  }

  /** The template's bookmarks (with their labels and likely fields) and marks, and how they are mapped. */
  @Get('memo-templates/:tid/places')
  templatePlaces(@Param('tid', ParseUUIDPipe) tid: string) {
    return this.word.templatePlaces(tid);
  }

  /** The template as a PDF with the mapping being edited written in (?map= the mapping as JSON, &focus= a bookmark, &lang=ar|en). */
  @Get('memo-templates/:tid/preview')
  async templatePreview(@Param('tid', ParseUUIDPipe) tid: string, @Query('map') map?: string, @Query('focus') focus?: string, @Query('lang') lang?: string) {
    let fieldMap: unknown;
    try {
      fieldMap = map ? JSON.parse(map) : {};
    } catch {
      fieldMap = null;
    }
    const pdf = await this.memos.templatePreview(tid, {
      fieldMap,
      focus: focus || undefined,
      lang: lang === 'ar' ? 'ar' : 'en',
    });
    if (!pdf)
      throw new ServiceUnavailableException({
        code: 'preview_unavailable',
        message: 'The preview cannot be made right now',
      });
    return new StreamableFile(pdf, { type: 'application/pdf' });
  }

  @Post('memo-templates')
  async createTemplate(@Req() req: Request, @Query('name') name?: string, @Query('nameAr') nameAr?: string, @Query('fileName') fileName?: string) {
    return this.word.createTemplate({ name, nameAr, fileName }, await readBody(req));
  }

  @Put('memo-templates/:tid')
  updateTemplate(@Param('tid', ParseUUIDPipe) tid: string, @Body() body: unknown) {
    return this.word.updateTemplate(tid, body);
  }

  @Put('memo-templates/:tid/file')
  async replaceTemplateFile(@Param('tid', ParseUUIDPipe) tid: string, @Req() req: Request, @Query('fileName') fileName?: string) {
    return this.word.replaceTemplateFile(tid, fileName, await readBody(req));
  }

  @Delete('memo-templates/:tid')
  @HttpCode(204)
  async deleteTemplate(@Param('tid', ParseUUIDPipe) tid: string) {
    await this.word.deleteTemplate(tid);
  }

  /** The templates a memo may use and the one it uses; picking one while nothing is written yet. */
  @Get('letters/:id/templates')
  letterTemplates(@Param('id', ParseUUIDPipe) id: string) {
    return this.word.templatesFor(id);
  }

  @Post('letters/:id/sign')
  @HttpCode(200)
  sign(@Param('id', ParseUUIDPipe) id: string) {
    return this.word.sign(id);
  }

  @Put('letters/:id/template')
  setLetterTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.word.setLetterTemplate(id, body);
  }

  @Post('letters/:id/versions/:no/restore')
  @HttpCode(200)
  restore(@Param('id', ParseUUIDPipe) id: string, @Param('no') no: string) {
    return this.word.restore(id, versionNo(no)!);
  }
}
