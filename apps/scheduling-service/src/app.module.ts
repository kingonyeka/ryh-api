import { type DynamicModule, Module } from '@nestjs/common';
import { AuthModule, type TokenVerifier } from '@ryh/auth';
import { HealthModule } from '@ryh/health';
import { RyhLoggerModule } from '@ryh/logger';

import { type AppConfig } from './config';
import { MetaController } from './meta/meta.controller';
import { SERVICE_INFO, type ServiceInfo } from './meta/service-info';

export interface AppModuleOverrides {
  /** Tests inject a verifier backed by a local key pair instead of the remote JWKS. */
  tokenVerifier?: TokenVerifier;
}

@Module({})
export class AppModule {
  static forRoot(config: AppConfig, overrides: AppModuleOverrides = {}): DynamicModule {
    const info: ServiceInfo = { service: config.SERVICE_NAME, title: 'Scheduling & Booking', phase: 1 };
    return {
      module: AppModule,
      imports: [
        RyhLoggerModule.forRoot({ service: config.SERVICE_NAME, level: config.LOG_LEVEL }),
        // Dependency checks (postgres, redis, rabbitmq) are registered here as each is wired in.
        HealthModule.forRoot(),
        overrides.tokenVerifier
          ? AuthModule.withVerifier(overrides.tokenVerifier)
          : AuthModule.forRoot({
              issuer: config.AUTH_ISSUER,
              audience: config.AUTH_AUDIENCE,
              jwks: config.AUTH_JWKS_URL,
            }),
      ],
      controllers: [MetaController],
      providers: [{ provide: SERVICE_INFO, useValue: info }],
    };
  }
}
