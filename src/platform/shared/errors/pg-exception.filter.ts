import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { DatabaseError } from 'pg';

/** Maps PostgreSQL errors to HTTP without leaking SQL details. */
const MAP: Record<string, { status: number; title: string }> = {
  '23505': { status: HttpStatus.CONFLICT, title: 'Duplicate value' },
  '23503': { status: HttpStatus.UNPROCESSABLE_ENTITY, title: 'Referenced record does not exist or is not accessible' },
  '23514': { status: HttpStatus.UNPROCESSABLE_ENTITY, title: 'Rule violated' },
  '23502': { status: HttpStatus.UNPROCESSABLE_ENTITY, title: 'Required value missing' },
  '22P02': { status: HttpStatus.BAD_REQUEST, title: 'Invalid value' },
  '42501': { status: HttpStatus.FORBIDDEN, title: 'Not allowed' },
  '40001': { status: HttpStatus.CONFLICT, title: 'Concurrent update, retry' },
  '40P01': { status: HttpStatus.CONFLICT, title: 'Concurrent update, retry' },
  '55P03': { status: HttpStatus.CONFLICT, title: 'Record is locked, retry' },
  '57014': { status: HttpStatus.SERVICE_UNAVAILABLE, title: 'Query took too long' },
};

@Catch(DatabaseError)
export class PgExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PgExceptionFilter.name);

  catch(err: DatabaseError, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const mapped = MAP[err.code ?? ''];
    if (!mapped) {
      this.logger.error(`unmapped database error ${err.code}: ${err.message}`);
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ statusCode: 500, error: 'Internal error' });
      return;
    }
    // Constraint names are part of the API contract (stable, documented); messages are not.
    res.status(mapped.status).json({ statusCode: mapped.status, error: mapped.title, constraint: err.constraint ?? undefined });
  }
}

export function isHttpException(e: unknown): e is HttpException {
  return e instanceof HttpException;
}
