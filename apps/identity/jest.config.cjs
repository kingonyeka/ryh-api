const preset = require('../../jest.preset.cjs');

module.exports = {
  ...preset,
  // Entry points only wire things together and run against real infrastructure; the table
  // definitions are declarative. Their behaviour is covered by the app tests instead.
  collectCoverageFrom: [
    ...preset.collectCoverageFrom,
    '!src/main.ts',
    '!src/migrate.ts',
    '!src/db/schema.ts',
    '!src/test/**',
  ],
};
