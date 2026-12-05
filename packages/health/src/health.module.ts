import { type DynamicModule, Module, type Provider } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';

import { DEPENDENCY_CHECKS, type DependencyCheck } from './dependency-check';
import { HealthController } from './health.controller';

export interface HealthModuleOptions {
  /** Providers (classes or factories) that resolve to DependencyCheck. */
  checks?: Provider<DependencyCheck>[];
  /** Tokens of the providers above, in the order they should be checked. */
  inject?: (string | symbol | (new (...args: never[]) => DependencyCheck))[];
}

@Module({})
export class HealthModule {
  static forRoot({ checks = [], inject = [] }: HealthModuleOptions = {}): DynamicModule {
    return {
      module: HealthModule,
      imports: [TerminusModule.forRoot({ errorLogStyle: 'json', gracefulShutdownTimeoutMs: 0 })],
      controllers: [HealthController],
      providers: [
        ...checks,
        {
          provide: DEPENDENCY_CHECKS,
          useFactory: (...deps: DependencyCheck[]) => deps,
          inject,
        },
      ],
    };
  }
}
