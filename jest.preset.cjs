/** Shared Jest settings. Each package/service extends this in its own jest.config.cjs. */
/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.test.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }],
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.test.ts'],
  coverageThreshold: {
    global: { branches: 80, functions: 80, lines: 80, statements: 80 },
  },
  clearMocks: true,
  // Exit as soon as the tests finish, even if a library left a socket or timer open (e.g. an
  // HTTP keep-alive connection). Without this, one stray handle makes `pnpm test` hang forever
  // locally and in CI.
  forceExit: true,
};
