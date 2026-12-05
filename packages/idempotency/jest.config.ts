import type { Config } from 'jest';

const config: Config = {
  displayName: '@ryh/idempotency',
  testEnvironment: 'node',
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.json' }] },
  collectCoverageFrom: ['**/*.ts', '!**/index.ts', '!**/*.spec.ts'],
  coverageDirectory: '../coverage',
  coverageThreshold: { global: { branches: 80, functions: 80, lines: 80, statements: 80 } },
};

export default config;
