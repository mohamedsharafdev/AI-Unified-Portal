import { BadRequestException } from '@nestjs/common';
import type { z } from 'zod';

/** Validates a request body against a zod schema; 400 with field paths on failure. */
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    throw new BadRequestException({
      code: 'invalid_body',
      message: 'Request body is not valid',
      details: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}
