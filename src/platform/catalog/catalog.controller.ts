import { Body, type CanActivate, Controller, type ExecutionContext, ForbiddenException, Get, Headers, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import type { AuthenticatedRequest } from '../shared/auth/auth.guard';
import { z } from 'zod';
import { currentDbContext } from '../shared/database/request-context';
import { localeOf } from '../shared/http/locale';
import { parseBody } from '../shared/http/validation';
import { CATALOG_ADMIN, CatalogService } from './catalog.service';

@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('services')
  list(@Headers('accept-language') lang?: string, @Query('category') category?: string) {
    return this.catalog.listVisible(localeOf(lang), category);
  }

  @Get('services/popular')
  popular(@Headers('accept-language') lang?: string) {
    return this.catalog.popular(localeOf(lang));
  }

  @Get('services/:code')
  async get(@Param('code') code: string, @Headers('accept-language') lang?: string) {
    return this.catalog.getVisible(code, localeOf(lang), await this.catalog.prefillFor(currentDbContext().userId));
  }
}

const activeBody = z.object({ active: z.boolean() });

/**
 * The platform admin API is for run-time catalog administrators only. Studio roles also
 * write the catalog, but only through the Studio, which adds app/service scope, change
 * requests and maker-checker; a Studio designer must not bypass that here.
 */
@Injectable()
export class CatalogAdminOnly implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.principal?.roles.includes(CATALOG_ADMIN)) throw new ForbiddenException({ code: 'catalog_admin_required', message: 'Only catalog administrators can use the admin catalog API' });
    return true;
  }
}

@Controller('admin/catalog')
@UseGuards(CatalogAdminOnly)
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
