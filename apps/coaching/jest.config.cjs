const preset = require('../../jest.preset.cjs');

module.exports = {
  ...preset,
  // Full class and coursework flows (many requests each) can pass Jest's 5 s default on a busy
  // machine while every service's tests run together.
  testTimeout: 30_000,
  // Entry points only wire things together; table definitions are declarative.
  collectCoverageFrom: [
    ...preset.collectCoverageFrom,
    '!src/main.ts',
    '!src/migrate.ts',
    '!src/db/schema.ts',
    '!src/test/**',
  ],
};
