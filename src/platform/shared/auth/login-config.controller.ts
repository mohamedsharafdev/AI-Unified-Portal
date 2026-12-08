import { Controller, Get, Header, NotFoundException, Query } from '@nestjs/common';
import { z } from 'zod';
import { DatabaseService } from '../database/database.service';
import { parseBody } from '../http/validation';
import { Public } from './public.decorator';

export interface LoginConfig {
  tenantName: string;
  /** OIDC authority (the IdP issuer); the browser reads its discovery document from here. */
  authority: string;
  clientId: string;
  scope: string;
}

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/);

/**
 * What the portal's sign-in page needs to start an OIDC sign-in with the
 * tenant's own IdP. Public by necessity (it runs before sign-in); it returns
 * only values the IdP itself publishes, and 404 for unknown tenants, suspended
 * tenants and tenants without portal sign-in alike.
 */
@Controller('public')
export class LoginConfigController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get('login-config')
  @Header('Cache-Control', 'public, max-age=300')
  async loginConfig(@Query('tenant') tenant: unknown): Promise<LoginConfig> {
    const s = parseBody(slug, tenant);
    const { rows } = await this.db.query<{ tenant_name: string; authority: string; client_id: string; scope: string }>(
      'rw',
      'SELECT * FROM app.public_login_config($1)',
      [s],
    );
    const r = rows[0];
    if (!r) throw new NotFoundException({ code: 'not_found', message: 'Sign-in is not configured for this organisation' });
    return { tenantName: r.tenant_name, authority: r.authority, clientId: r.client_id, scope: r.scope };
  }
}
