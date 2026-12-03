import { and, eq, lt } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Request } from 'express';
import { AppError, badRequest, conflict } from '@ryh/http';
import { idempotencyKeys, type CommerceSchema } from '../db/schema';
import { sha256 } from '../payments/crypto';

/** A request still "in progress" after this long is assumed to have crashed, and may rerun. */
const STALE_MS = 60_000;
/** Answers are kept this long; after that a key can be used again. */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/** JSON with sorted keys, so { a, b } and { b, a } count as the same request. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** The Idempotency-Key header: required on every request that charges or refunds money. */
export function idempotencyKeyOf(req: Request): string {
  const key = req.header('idempotency-key')?.trim();
  if (!key || key.length < 8 || key.length > 255 || !/^[\w.:-]+$/.test(key)) {
    throw badRequest(
      'Send an Idempotency-Key header (8–255 letters, digits, - _ . :), e.g. a new UUID per click',
      undefined,
      'idempotency_key_required',
    );
  }
  return key;
}

export interface StoredResponse {
  status: number;
  body: unknown;
}

/**
 * Runs `work` once per (scope, key). A repeat with the same body gets the saved answer; a
 * repeat with a different body is refused (422); a repeat while the first is still running
 * gets 409. If `work` fails, the key is released so the request can be retried.
 */
export async function withIdempotency(
  db: NodePgDatabase<CommerceSchema>,
  input: { scope: string; key: string; body: unknown },
  work: () => Promise<StoredResponse>,
): Promise<StoredResponse> {
  const requestHash = sha256(stableJson(input.body ?? {}));
  const where = and(eq(idempotencyKeys.scope, input.scope), eq(idempotencyKeys.key, input.key));

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const [claimed] = await db
      .insert(idempotencyKeys)
      .values({ scope: input.scope, key: input.key, requestHash })
      .onConflictDoNothing()
      .returning({ id: idempotencyKeys.id });

    if (claimed) {
      try {
        const response = await work();
        await db
          .update(idempotencyKeys)
          .set({
            status: 'completed',
            responseStatus: response.status,
            responseBody: response.body,
          })
          .where(eq(idempotencyKeys.id, claimed.id));
        return response;
      } catch (err) {
        await db.delete(idempotencyKeys).where(eq(idempotencyKeys.id, claimed.id));
        throw err;
      }
    }

    const existing = await db.query.idempotencyKeys.findFirst({ where });
    if (!existing) continue; // released a moment ago: try to claim it again
    if (existing.requestHash !== requestHash) {
      throw new AppError(
        422,
        'idempotency_key_reused',
        'This Idempotency-Key was already used for a different request',
      );
    }
    if (existing.status === 'completed') {
      return { status: existing.responseStatus ?? 200, body: existing.responseBody };
    }
    if (existing.createdAt.getTime() > Date.now() - STALE_MS) {
      throw conflict('The same request is still being processed', 'request_in_progress');
    }
    // A crashed attempt: take it over.
    await db
      .delete(idempotencyKeys)
      .where(and(where, lt(idempotencyKeys.createdAt, new Date(Date.now() - STALE_MS))));
  }
  throw conflict('The same request is still being processed', 'request_in_progress');
}
