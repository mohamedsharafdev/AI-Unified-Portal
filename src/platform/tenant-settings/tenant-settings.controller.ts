import { Body, Controller, Delete, Get, Header, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Req, StreamableFile } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Public } from '../shared/auth/public.decorator';
import { invalid } from '../shared/errors/domain-error';
import { parseBody } from '../shared/http/validation';
import { LOGO_MAX_BYTES, TenantSettingsService } from './tenant-settings.service';

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/);
const host = z.string().toLowerCase().max(253).regex(/^[a-z0-9.-]+$/);

/** Reads an image body (sent as the file itself, not JSON), refusing anything over the logo limit. */
async function readImage(req: Request): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > LOGO_MAX_BYTES) throw invalid('logo_too_large', 'The logo must be 256 KB or smaller');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Organisation settings in the Studio (/api/v1/studio/settings). */
@Controller('studio/settings')
export class TenantSettingsController {
  constructor(private readonly settings: TenantSettingsService) {}

  @Get()
  get() {
    return this.settings.get();
  }

  @Put('branding')
  branding(@Body() body: unknown) {
    return this.settings.setBranding(body);
  }

  /** Body: the image itself, with its Content-Type (image/png, image/jpeg or image/webp). */
  @Put('logo')
  async logo(@Req() req: Request) {
    return this.settings.setLogo(req.headers['content-type'], await readImage(req));
  }

  @Delete('logo')
  removeLogo() {
    return this.settings.removeLogo();
  }

  @Put('domain')
  domain(@Body() body: unknown) {
    return this.settings.setDomain(body);
  }

  @Post('domain/verify')
  @HttpCode(200)
  verify() {
    return this.settings.verifyDomain();
  }

  @Put('calendar')
  calendar(@Body() body: unknown) {
    return this.settings.setCalendar(body);
  }

  @Put('holidays')
  holiday(@Body() body: unknown) {
    return this.settings.setHoliday(body);
  }

  @Delete('holidays/:day')
  removeHoliday(@Param('day') day: string) {
    return this.settings.removeHoliday(day);
  }

  /** Other working hours, given to departments or people. */
  @Get('signin')
  signIn() {
    return this.settings.signIn();
  }

  /** Checks a provider answers: { issuer } -> its keys address and how many keys it publishes. */
  @Post('signin/test')
  @HttpCode(200)
  testSignIn(@Body() body: unknown) {
    return this.settings.testSignIn(body);
  }

  @Put('signin')
  saveSignIn(@Body() body: unknown) {
    return this.settings.saveSignIn(body);
  }

  @Get('calendars')
  calendars() {
    return this.settings.otherCalendars();
  }

  @Post('calendars')
  @HttpCode(200)
  addCalendar(@Body() body: unknown) {
    return this.settings.saveOtherCalendar(null, body);
  }

  @Put('calendars/:id')
  saveCalendar(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.settings.saveOtherCalendar(id, body);
  }

  @Delete('calendars/:id')
  removeCalendar(@Param('id', ParseUUIDPipe) id: string) {
    return this.settings.removeOtherCalendar(id);
  }
}

/** Branding before sign-in: name, colour and logo of an organisation, and the organisation behind a custom domain. */
@Controller('public')
export class PublicBrandingController {
  constructor(private readonly settings: TenantSettingsService) {}

  @Public()
  @Get('branding')
  @Header('Cache-Control', 'public, max-age=60')
  async branding(@Query('tenant') tenant: unknown) {
    const b = await this.settings.publicBranding(parseBody(slug, tenant));
    if (!b) throw new NotFoundException({ code: 'not_found', message: 'Unknown organisation' });
    return b;
  }

  /** The logo; the URL carries ?v=<logoVersion>, so it can be cached for a long time. */
  @Public()
  @Get('logo')
  @Header('Cache-Control', 'public, max-age=86400')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async logo(@Query('tenant') tenant: unknown) {
    const l = await this.settings.publicLogo(parseBody(slug, tenant));
    if (!l) throw new NotFoundException({ code: 'not_found', message: 'No logo' });
    return new StreamableFile(l.data, { type: l.contentType, length: l.data.length });
  }

  @Public()
  @Get('tenant-for-host')
  @Header('Cache-Control', 'public, max-age=300')
  async tenantForHost(@Query('host') h: unknown) {
    const s = await this.settings.slugForHost(parseBody(host, h));
    if (!s) throw new NotFoundException({ code: 'not_found', message: 'No organisation uses this domain' });
    return { tenant: s };
  }
}
