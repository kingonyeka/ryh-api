import 'reflect-metadata';
import {
  BadRequestException,
  Controller,
  Get,
  HttpException,
  type INestApplication,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import {
  ConflictError,
  ForbiddenError,
  IdempotencyKeyReusedError,
  NotFoundError,
  RateLimitedError,
  UnauthenticatedError,
  UpstreamUnavailableError,
  ValidationFailedError,
} from './domain-errors';
import { ProblemDetailsFilter, toProblem } from './problem-details.filter';

describe('toProblem', () => {
  it('maps a domain error to problem details with its stable code', () => {
    const problem = toProblem(
      new ConflictError('That time was just booked', 'slot_taken'),
      '/v1/holds',
      'req-1',
    );

    expect(problem).toEqual({
      type: 'https://docs.reclaimyourhealth.dev/errors/slot_taken',
      title: 'Conflict',
      status: 409,
      code: 'slot_taken',
      detail: 'That time was just booked',
      instance: '/v1/holds',
      correlationId: 'req-1',
    });
  });

  it('includes structured details when the error carries them', () => {
    const problem = toProblem(new NotFoundError('Booking not found', { bookingId: 'b_1' }));
    expect(problem.errors).toEqual({ bookingId: 'b_1' });
  });

  it('maps Nest validation errors to validation_failed with the field messages', () => {
    const problem = toProblem(new BadRequestException(['email must be an email']));
    expect(problem).toMatchObject({
      status: 400,
      code: 'validation_failed',
      errors: ['email must be an email'],
    });
  });

  it('hides internal details of unknown errors', () => {
    const problem = toProblem(new Error('relation "users" does not exist'));

    expect(problem.status).toBe(500);
    expect(problem.code).toBe('internal_error');
    expect(JSON.stringify(problem)).not.toContain('does not exist');
  });

  it.each([
    [new ValidationFailedError('bad'), 400, 'validation_failed'],
    [new UnauthenticatedError('sign in'), 401, 'unauthenticated'],
    [new ForbiddenError('no'), 403, 'forbidden'],
    [new NotFoundError('gone'), 404, 'not_found'],
    [new ConflictError('busy'), 409, 'conflict'],
    [new IdempotencyKeyReusedError('reused'), 422, 'idempotency_key_reused'],
    [new RateLimitedError('slow down'), 429, 'rate_limited'],
    [new UpstreamUnavailableError('stripe down'), 503, 'upstream_unavailable'],
  ])('maps %p to %i %s', (error, status, code) => {
    expect(toProblem(error)).toMatchObject({ status, code, title: expect.any(String) });
  });

  it('maps other Nest HTTP exceptions by status', () => {
    expect(toProblem(new NotFoundException())).toMatchObject({
      status: 404,
      code: 'http_404',
      title: 'Not Found',
    });
    expect(toProblem(new HttpException('teapot', 418))).toMatchObject({ status: 418, code: 'http_418' });
  });
});

@Controller()
class FailingController {
  @Get('reused')
  reused() {
    throw new IdempotencyKeyReusedError('Idempotency-Key was used with a different request');
  }
  @Get('boom')
  boom() {
    throw new Error('secret stack detail');
  }
}

describe('ProblemDetailsFilter (HTTP)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [FailingController] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('responds with application/problem+json and the error status', async () => {
    const res = await request(app.getHttpServer()).get('/reused').expect(422);

    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({ code: 'idempotency_key_reused', instance: '/reused' });
  });

  it('returns a generic 500 without leaking the original message', async () => {
    const res = await request(app.getHttpServer()).get('/boom').expect(500);
    expect(JSON.stringify(res.body)).not.toContain('secret stack detail');
  });
});
