import type { z } from 'zod';
import { badRequest, type FieldError } from './errors';

/** Turns Zod issues into { field, message } pairs the frontend can show under each input. */
export function toFieldErrors(error: z.ZodError): FieldError[] {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || '(root)',
    message: issue.message,
  }));
}

/**
 * Validates untrusted input (body, query or params) and returns typed data.
 * Throws a 400 problem response listing every invalid field.
 *
 *   const input = parse(signInSchema, req.body);
 */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw badRequest('Some fields are invalid', toFieldErrors(result.error), 'validation_failed');
  }
  return result.data;
}
