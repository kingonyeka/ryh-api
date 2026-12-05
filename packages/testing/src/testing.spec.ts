import 'reflect-metadata';
import { Controller, Get } from '@nestjs/common';
import { AuthModule, CurrentPrincipal, type Principal } from '@ryh/auth';
import request from 'supertest';

import { createTestApp } from './create-test-app';
import { createTestTokens } from './test-tokens';

@Controller('me')
class MeController {
  @Get()
  me(@CurrentPrincipal() p: Principal) {
    return p;
  }
}

describe('test helpers', () => {
  it('issue() produces tokens the real verifier accepts', async () => {
    const tokens = await createTestTokens();
    const app = await createTestApp({
      imports: [AuthModule.withVerifier(tokens.verifier)],
      controllers: [MeController],
    });

    const token = await tokens.issue({ sub: 'stf_1', kind: 'staff', permissions: ['audit:read'] });
    const res = await request(app.getHttpServer())
      .get('/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(res.body).toMatchObject({ sub: 'stf_1', kind: 'staff', permissions: ['audit:read'] });
    await app.close();
  });

  it('issue() defaults to a patient and carries the session ID when given', async () => {
    const tokens = await createTestTokens();
    await expect(tokens.verifier.verify(await tokens.issue())).resolves.toMatchObject({
      sub: 'usr_test',
      kind: 'patient',
      roles: [],
      permissions: [],
    });
    await expect(tokens.verifier.verify(await tokens.issue({ sessionId: 'ses_9' }))).resolves.toMatchObject({
      sessionId: 'ses_9',
    });
  });

  it('createTestApp returns problem details for errors', async () => {
    const tokens = await createTestTokens();
    const app = await createTestApp({
      imports: [AuthModule.withVerifier(tokens.verifier)],
      controllers: [MeController],
    });

    const res = await request(app.getHttpServer()).get('/me').expect(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
    await app.close();
  });
});
