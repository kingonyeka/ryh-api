import { type z, type ZodTypeAny } from 'zod';

export class ConfigValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigValidationError';
  }
}

/** Keys whose values are never echoed back in error messages. */
const SECRET_KEY_PATTERN = /(SECRET|PASSWORD|TOKEN|KEY|URL)$/i;

/**
 * Validate `env` against `schema` and return a frozen, typed config object.
 * Throws ConfigValidationError listing every problem at once, so a bad deploy
 * fails on boot (twelve-factor: config in the environment, validated at start).
 */
export function loadConfig<S extends ZodTypeAny>(
  schema: S,
  env: Record<string, string | undefined> = process.env,
): Readonly<z.infer<S>> {
  // An empty value (`KEY=` in .env) means "not set", so optional keys fall back to defaults.
  const defined = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const result = schema.safeParse(defined);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const key = issue.path.join('.');
      const hint = SECRET_KEY_PATTERN.test(key) ? '(value hidden)' : '';
      return `${key}: ${issue.message} ${hint}`.trim();
    });
    throw new ConfigValidationError(issues);
  }
  return Object.freeze(result.data) as Readonly<z.infer<S>>;
}