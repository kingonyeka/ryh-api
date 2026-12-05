import { type DynamicModule, Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { AuthGuard } from './auth.guard';
import {
  JwtTokenVerifier,
  type JwtVerifierOptions,
  TOKEN_VERIFIER,
  type TokenVerifier,
} from './token-verifier';

@Global()
@Module({})
export class AuthModule {
  /** Production wiring: verify tokens against the Identity service's JWKS. */
  static forRoot(options: JwtVerifierOptions): DynamicModule {
    return AuthModule.withVerifier(new JwtTokenVerifier(options));
  }

  /** Test wiring, or a custom verifier. */
  static withVerifier(verifier: TokenVerifier): DynamicModule {
    return {
      module: AuthModule,
      providers: [
        { provide: TOKEN_VERIFIER, useValue: verifier },
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
      exports: [TOKEN_VERIFIER],
    };
  }
}
