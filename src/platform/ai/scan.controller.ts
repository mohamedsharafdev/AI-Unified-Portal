import { Body, Controller, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { invalid } from '../shared/errors/domain-error';
import { SCAN_MAX_BYTES, ScanService } from './scan.service';

async function readDocument(req: Request): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > SCAN_MAX_BYTES) throw invalid('scan_too_large', 'The document must be 10 MB or smaller');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Scan to fill: the per-service setting, and reading a document for a new request. */
@Controller()
export class ScanController {
  constructor(private readonly scans: ScanService) {}

  @Get('catalog/services/:code/scan')
  settings(@Param('code') code: string) {
    return this.scans.settings(code);
  }

  @Put('studio/services/:code/scan')
  set(@Param('code') code: string, @Body() body: unknown) {
    return this.scans.setSettings(code, body);
  }

  /** Body: the document itself (PDF or image), with its Content-Type. */
  @Post('catalog/services/:code/scan')
  @HttpCode(200)
  async scan(@Param('code') code: string, @Req() req: Request) {
    const lang = String(req.headers['accept-language'] ?? 'en').startsWith('ar') ? 'ar' : 'en';
    return this.scans.scan(code, req.headers['content-type'], await readDocument(req), lang);
  }
}
