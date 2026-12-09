import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ZodError, type ZodTypeAny, type z } from 'zod';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what = 'Not found') => new HttpError(404, what);
export const forbidden = (what = 'You do not have permission to do this') => new HttpError(403, what);
export const conflict = (what: string) => new HttpError(409, what);

export function parse<S extends ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  return schema.parse(value);
}

export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.status).send({ error: err.message, details: err.details });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: 'Invalid input', details: err.flatten() });
    }
    // Unique-constraint violations from Postgres.
    if (pgCode(err) === '23505') {
      return reply.status(409).send({ error: 'That value already exists' });
    }
    app.log.error(err);
    return reply.status(500).send({ error: 'Something went wrong' });
  });
}

export type Req = FastifyRequest;

/** Postgres error code, also when the driver or ORM wraps the error. */
function pgCode(err: unknown): string | undefined {
  let e = err as { code?: unknown; cause?: unknown } | undefined;
  for (let i = 0; e && i < 5; i++) {
    if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
    e = e.cause as typeof e;
  }
  return undefined;
}
