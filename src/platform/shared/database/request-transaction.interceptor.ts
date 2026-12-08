import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { from, lastValueFrom, type Observable } from 'rxjs';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { DatabaseService } from './database.service';

/**
 * One database transaction per authenticated request, with the caller's RLS
 * context. Handlers and services reach it through currentTx(); they never open
 * their own transactions, so the change, its outbox events and its idempotency
 * record commit or roll back together.
 */
@Injectable()
export class RequestTransactionInterceptor implements NestInterceptor {
  constructor(private readonly db: DatabaseService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const p = req.principal;
    if (!p) return next.handle();
    const requestId = (req.headers['x-request-id'] as string | undefined)?.slice(0, 100);
    return from(
      this.db.transaction(
        'rw',
        { tenantId: p.tenantId, userId: p.userId, companyIds: p.companyIds, groupIds: p.groupIds, roles: p.roles, requestId },
        () => lastValueFrom(next.handle(), { defaultValue: undefined }),
      ),
    );
  }
}
