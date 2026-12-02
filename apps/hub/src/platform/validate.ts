import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { z } from 'zod';
import { AppError } from './errors.ts';

// Input is checked once, at the route, so use-cases get parsed data (as in faclother-be): an invalid field answers
// INVALID naming it, a body that is not JSON is `body is invalid`.
export function parseInput<S extends z.ZodType>(schema: S, raw: unknown, name: string): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new AppError('INVALID', parsed.error.issues[0]?.path.join('.') || name);
  return parsed.data;
}

const sources = {
  query: (c: Context) => c.req.query(),
  param: (c: Context) => c.req.param(),
  json: (c: Context) => c.req.json().catch(() => null),
};
type Source = keyof typeof sources;

// The parsed input is left in the context under the source's name: `c.get('json')`…
export const validate = <F extends Source, S extends z.ZodType>(
  from: F,
  schema: S,
  name = from === 'json' ? 'body' : from,
) =>
  createMiddleware<{ Variables: { [K in F]: z.output<S> } }>(async (c, next) => {
    c.set(from, parseInput(schema, await sources[from](c), name) as never);
    await next();
  });
