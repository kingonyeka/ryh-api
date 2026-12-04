/**
 * Removes secrets and personal details from URLs before they are logged or traced.
 * Kept free of other imports: @ryh/observability loads it before pino is instrumented.
 */

/** Path parts that are secrets themselves, e.g. the private calendar feed link. */
const SECRET_PATHS: readonly RegExp[] = [/^(\/v1\/calendar\/)[^/?#]+/];

/** Query values never kept: tokens and codes, and searches (they are often emails or names). */
const SECRET_QUERY_KEYS =
  /^(q|search|email|phone|token|code|otp|key|secret|signature|sig|password|state|access_token|refresh_token|id_token)$/i;

export const REDACTED = '[redacted]';

/** "/v1/calendar/abc?q=lee@x.com&page=2" → "/v1/calendar/[redacted]?q=[redacted]&page=2" */
export function scrubUrl(url: string): string {
  const queryStart = url.indexOf('?');
  let path = queryStart === -1 ? url : url.slice(0, queryStart);
  const query = queryStart === -1 ? '' : url.slice(queryStart + 1);

  for (const pattern of SECRET_PATHS) path = path.replace(pattern, `$1${REDACTED}`);
  if (!query) return path;

  const parts = query.split('&').map((part) => {
    const index = part.indexOf('=');
    const key = index === -1 ? part : part.slice(0, index);
    let name = key;
    try {
      name = decodeURIComponent(key);
    } catch {
      // keep the raw key
    }
    return index !== -1 && SECRET_QUERY_KEYS.test(name) ? `${key}=${REDACTED}` : part;
  });
  return `${path}?${parts.join('&')}`;
}
