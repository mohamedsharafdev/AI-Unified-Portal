import { createHash } from 'node:crypto';
import {
  BadRequestException,
  type CallHandler,
  ConflictException,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  type NestInterceptor,
  UnprocessableEntityException,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { from, lastValueFrom, type Observable } from 'rxjs';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { currentTx } from '../database/request-context';

const KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,255}$/;

/** Stable JSON: object keys sorted, so the same request always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

interface StoredKey {
  request_hash: string;
  response_status: number;
  response_body: unknown;
}

/**
 * Idempotency-Key for every POST. Runs inside the request transaction:
 *   - first request: the key row is inserted, the handler runs, the response is
 *     stored, and all of it commits together;
 *   - retry after commit: the stored response is replayed, the handler is skipped;
 *   - concurrent duplicate: blocks on the key until the first commits, then replays;
 *   - same key, different payload: 422.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (req.method !== 'POST' || !req.principal) return next.handle();
    const res = context.switchToHttp().getResponse<Response>();

    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
      throw new BadRequestException('Idempotency-Key header (8-255 characters of A-Z a-z 0-9 _ . : -) is required on POST');
    }
    const path = req.originalUrl.split('?')[0] ?? req.originalUrl;
    const requestHash = createHash('sha256').update(`${req.method}\n${path}\n${canonicalJson(req.body ?? null)}`).digest('hex');
    const status = this.reflector.get<number | undefined>(HTTP_CODE_METADATA, context.getHandler()) ?? HttpStatus.CREATED;
    const { tenantId, userId } = req.principal;

    return from(
      (async () => {
        const tx = currentTx();
        let inserted: number | null;
        try {
          ({ rowCount: inserted } = await tx.query(
            `INSERT INTO app.idempotency_key (tenant_id, user_id, key, method, path, request_hash)
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
            [tenantId, userId, key, req.method, path, requestHash],
          ));
        } catch (err) {
          if ((err as { code?: string }).code === '55P03') {
            throw new ConflictException('A request with this Idempotency-Key is still in progress');
          }
          throw err;
        }

        if (inserted === 0) {
          const { rows } = await tx.query<StoredKey>(
            `SELECT request_hash, response_status, response_body FROM app.idempotency_key
              WHERE tenant_id = $1 AND user_id = $2 AND key = $3`,
            [tenantId, userId, key],
          );
          const stored = rows[0];
          if (!stored) throw new ConflictException('Idempotency-Key expired during the request; retry');
          if (stored.request_hash !== requestHash) {
            throw new UnprocessableEntityException('Idempotency-Key was already used with a different request');
          }
          res.setHeader('Idempotent-Replayed', 'true');
          return stored.response_body;
        }

        const body = await lastValueFrom(next.handle(), { defaultValue: null });
        await tx.query(
          `UPDATE app.idempotency_key SET response_status = $4, response_body = $5
            WHERE tenant_id = $1 AND user_id = $2 AND key = $3`,
          [tenantId, userId, key, status, JSON.stringify(body ?? null)],
        );
        return body;
      })(),
    );
  }
}
