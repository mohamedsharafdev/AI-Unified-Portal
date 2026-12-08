import { ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

/** Engine errors map to HTTP status codes but carry a stable machine-readable code. */
export const notFound = (what: string): NotFoundException => new NotFoundException({ code: 'not_found', message: `${what} not found` });
export const conflict = (code: string, message: string): ConflictException => new ConflictException({ code, message });
export const forbidden = (code: string, message: string): ForbiddenException => new ForbiddenException({ code, message });
export const invalid = (code: string, message: string, details?: unknown): UnprocessableEntityException =>
  new UnprocessableEntityException({ code, message, details });
