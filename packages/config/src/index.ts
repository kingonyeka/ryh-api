import { z } from 'zod';

/**
 * Settings every service needs. Each service extends this with its own keys:
 *   const schema = baseEnvSchema.extend({ DATABASE_URL: z.url() });
 */
export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  PORT: z.coerce.number().int().min(1).max(65535),
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;

/**
 * Validates environment variables once at startup and fails fast with a readable list of
 * problems. Values are never printed, only the variable names, so secrets stay out of logs.
 */
export function loadConfig<T extends z.ZodType>(
  schema: T,
  env: NodeJS.ProcessEnv = process.env,
): Readonly<z.infer<T>> {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return Object.freeze(result.data);
}

export { z };
