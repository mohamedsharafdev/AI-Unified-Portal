import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../shared/http/validation';
import { CatalogService } from './catalog.service';

/** Locale from Accept-Language: Arabic when preferred, English otherwise. */
export function localeOf(acceptLanguage?: string): 'ar' | 'en' {
  return /^\s*ar\b/i.test(acceptLanguage ?? '') ? 'ar' : 'en';
}

@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('services')
  list(@Headers('accept-language') lang?: string, @Query('category') category?: string) {
    return this.catalog.listVisible(localeOf(lang), category);
  }

  @Get('services/:code')
  get(@Param('code') code: string, @Headers('accept-language') lang?: string) {
    return this.catalog.getVisible(code, localeOf(lang));
  }
}

const activeBody = z.object({ active: z.boolean() });

@Controller('admin/catalog')
export class CatalogAdminController {
  constructor(private readonly catalog: CatalogService) {}

  @Post('forms')
  createForm(@Body() body: unknown) {
    return this.catalog.createFormVersion(body);
  }

  @Post('forms/versions/:id/publish')
  @HttpCode(200)
  async publishForm(@Param('id', ParseUUIDPipe) id: string) {
    await this.catalog.publishFormVersion(id);
    return { published: true };
  }

  @Post('services')
  createService(@Body() body: unknown) {
    return this.catalog.createServiceVersion(body);
  }

  @Post('services/versions/:id/publish')
  @HttpCode(200)
  async publishService(@Param('id', ParseUUIDPipe) id: string) {
    await this.catalog.publishServiceVersion(id);
    return { published: true };
  }

  @Put('services/:code/audience')
  async audience(@Param('code') code: string, @Body() body: unknown) {
    await this.catalog.setAudience(code, body);
    return { updated: true };
  }

  @Put('services/:code/active')
  async active(@Param('code') code: string, @Body() body: unknown) {
    await this.catalog.setActive(code, parseBody(activeBody, body).active);
    return { updated: true };
  }
}
