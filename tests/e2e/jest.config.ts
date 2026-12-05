import type { Config } from 'jest';

/**
 * Flow tests. `it.todo` entries are the agreed scenarios for flows whose services are not
 * built yet; they show in every report so progress is visible, and become real tests in
 * the pull request that implements the flow.
 */
const config: Config = {
  displayName: 'e2e',
  rootDir: __dirname,
  testEnvironment: 'node',
  testRegex: 'src/.*\\.e2e-spec\\.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }] },
  testTimeout: 60_000,
  reporters: ['default'],
};

export default config;
