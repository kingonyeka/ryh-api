const preset = require('../../jest.preset.cjs');

module.exports = {
  ...preset,
  // Entry points only wire things together; table definitions are declarative.
  collectCoverageFrom: [
    ...preset.collectCoverageFrom,
    '!src/main.ts',
    '!src/migrate.ts',
    '!src/seed.ts',
    '!src/db/schema.ts',
    '!src/test/**',
  ],
};
