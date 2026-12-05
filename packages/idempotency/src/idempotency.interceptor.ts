import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConflictError, IdempotencyKeyReusedError, ValidationFailedError } from '@ryh/errors';
import { from, type Observable, of, throwError } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';

import { requestFingerprint } from './hash';
import { IDEMPOTENCY_STORE, type IdempotencyStore } from './store';

export const IDEMPOTENCY_HEADER = 'idempotency-key';
export const REPLAYED_HEADER = 'Idempotent-Replayed';
const IDEMPOTENT_ROUTE = 'ryh:idempotent';
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const KEY_FORMAT = /^[A-Za-z0-9_-]{16,128}$/;

export interface IdempotentOptions {
  ttlMs?: number;
}

/** Mark a POST/PATCH route as requiring an Idempotency-Key header. */
export const Idempotent = (options: IdempotentOptions = {}) => SetMetadata(IDEMPOTENT_ROUTE, options);

interface HttpReq {
  method: string;
  route?: { path?: string };
  path: string;
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
  user?: { sub?: string };
}
interface HttpRes {
  statusCode: number;
  status(code: number): HttpRes;
  setHeader(name: string, value: string): void;
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    @Inject(IDEMPOTENCY_STORE) private readonly store: IdempotencyStore,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const options = this.reflector.get<IdempotentOptions | undefined>(IDEMPOTENT_ROUTE, context.getHandler());
    if (!options) return next.handle();

    const http = context.switchToHttp();
    const req = http.getRequest<HttpReq>();
    const res = http.getResponse<HttpRes>();
    const header = req.headers[IDEMPOTENCY_HEADER];
    const key = Array.isArray(header) ? header[0] : header;

    if (!key || !KEY_FORMAT.test(key)) {
      return throwError(
        () =>
          new ValidationFailedError(
            'Idempotency-Key header is required (16–128 chars: letters, digits, - or _)',
          ),
      );
    }

    const ttl = options.ttlMs ?? DEFAULT_TTL_MS;
    const route = req.route?.path ?? req.path;
    // Scope by caller and route so two users can never collide on the same key.
    const scopedKey = `${req.user?.sub ?? 'anonymous'}:${req.method}:${route}:${key}`;
    const hash = requestFingerprint(req.method, route, req.body);

    return from(this.store.begin(scopedKey, hash, ttl)).pipe(
      mergeMap((result) => {
        switch (result.state) {
          case 'mismatch':
            return throwError(
              () =>
                new IdempotencyKeyReusedError(
                  'This Idempotency-Key was already used with a different request',
                ),
            );
          case 'in_progress':
            res.setHeader('Retry-After', '1');
            return throwError(
              () =>
                new ConflictError(
                  'A request with this Idempotency-Key is still in progress',
                  'request_in_progress',
                ),
            );
          case 'completed':
            res.setHeader(REPLAYED_HEADER, 'true');
            res.status(result.response.statusCode);
            return of(result.response.body);
          case 'new':
            return next.handle().pipe(
              mergeMap((body) =>
                from(this.store.complete(scopedKey, hash, { statusCode: res.statusCode, body }, ttl)).pipe(
                  mergeMap(() => of(body)),
                ),
              ),
              catchError((error: unknown) =>
                from(this.store.release(scopedKey)).pipe(mergeMap(() => throwError(() => error))),
              ),
            );
        }
      }),
    );
  }
}
