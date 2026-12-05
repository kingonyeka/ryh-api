import 'reflect-metadata';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ProblemDetailsFilter } from '@ryh/errors';
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';
import request from 'supertest';

import { AuthModule } from './auth.module';
import { AllowKinds, CurrentPrincipal, Public, RequirePermissions } from './decorators';
import { Permissions, type Principal } from './principal';
import { JwtTokenVerifier } from './token-verifier';

const ISSUER = 'https://identity.ryh.test';
const AUDIENCE = 'ryh-api';

@Controller()
class TestController {
  @Get('public')
  @Public()
  open() {
    return { ok: true };
  }

  @Get('me')
  me(@CurrentPrincipal() principal: Principal) {
    return principal;
  }

  @Get('patients-only')
  @AllowKinds('patient')
  patientsOnly() {
    return { ok: true };
  }

  @Get('refunds')
  @RequirePermissions(Permissions.RefundsIssue)
  refunds() {
    return { ok: true };
  }
}

describe('AuthModule', () => {
  let app: INestApplication;
  let sign: (
    claims: Record<string, unknown>,
    opts?: { exp?: string; iss?: string; alg?: string },
  ) => Promise<string>;

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
    const verifier = new JwtTokenVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      jwks: createLocalJWKSet({ keys: [jwk] }),
    });

    sign = (claims, opts = {}) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(opts.iss ?? ISSUER)
        .setAudience(AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(opts.exp ?? '15m')
        .sign(privateKey);

    const moduleRef = await Test.createTestingModule({
      imports: [AuthModule.withVerifier(verifier)],
      controllers: [TestController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const get = (path: string, token?: string) => {
    const req = request(app.getHttpServer()).get(path);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };

  it('allows @Public() routes without a token', async () => {
    await get('/public').expect(200);
  });

  it('denies by default when no token is sent', async () => {
    const res = await get('/me').expect(401);
    expect(res.body.code).toBe('unauthenticated');
  });

  it('accepts a valid token and exposes the principal', async () => {
    const token = await sign({
      sub: 'usr_1',
      kind: 'patient',
      roles: ['patient'],
      permissions: [],
      sid: 'ses_1',
    });
    const res = await get('/me', token).expect(200);
    expect(res.body).toEqual({
      sub: 'usr_1',
      kind: 'patient',
      roles: ['patient'],
      permissions: [],
      sessionId: 'ses_1',
    });
  });

  it('rejects an expired token', async () => {
    const token = await sign({ sub: 'usr_1', kind: 'patient' }, { exp: '-1m' });
    await get('/me', token).expect(401);
  });

  it('rejects a token from another issuer', async () => {
    const token = await sign({ sub: 'usr_1', kind: 'patient' }, { iss: 'https://evil.example' });
    await get('/me', token).expect(401);
  });

  it('rejects a token without a valid kind', async () => {
    const token = await sign({ sub: 'usr_1', kind: 'admin' });
    await get('/me', token).expect(401);
  });

  it('rejects an unsigned (alg none) token', async () => {
    const unsigned = `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${Buffer.from(
      JSON.stringify({ sub: 'usr_1', kind: 'staff', iss: ISSUER, aud: AUDIENCE }),
    ).toString('base64url')}.`;
    await get('/me', unsigned).expect(401);
  });

  it('enforces caller kind', async () => {
    const staff = await sign({ sub: 'stf_1', kind: 'staff', permissions: [] });
    await get('/patients-only', staff).expect(403);
  });

  it('enforces permissions and names the missing ones', async () => {
    const support = await sign({ sub: 'stf_2', kind: 'staff', permissions: ['patients:message'] });
    const res = await get('/refunds', support).expect(403);
    expect(res.body.errors).toEqual({ missing: ['refunds:issue'] });

    const finance = await sign({ sub: 'stf_3', kind: 'staff', permissions: ['refunds:issue'] });
    await get('/refunds', finance).expect(200);
  });
});
