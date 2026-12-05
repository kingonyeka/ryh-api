import 'reflect-metadata';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Logger } from 'nestjs-pino';
import request from 'supertest';

import { RyhLoggerModule } from './logger.module';

@Controller()
class PingController {
  @Get('ping')
  ping() {
    return { ok: true };
  }
  @Get('health/live')
  live() {
    return { status: 'ok' };
  }
}

describe('RyhLoggerModule', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [RyhLoggerModule.forRoot({ service: 'test-service', level: 'silent' })],
      controllers: [PingController],
    }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    app.useLogger(app.get(Logger));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('echoes a valid incoming x-request-id so logs join up across services', async () => {
    const res = await request(app.getHttpServer())
      .get('/ping')
      .set('x-request-id', 'req-abcdef12')
      .expect(200);
    expect(res.headers['x-request-id']).toBe('req-abcdef12');
  });

  it('mints a request ID when none is sent', async () => {
    const res = await request(app.getHttpServer()).get('/ping').expect(200);
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('serves health probes (which are excluded from request logs)', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });
});
