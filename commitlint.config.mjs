/** @type {import('@commitlint/types').UserConfig} */
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [
      2,
      'always',
      [
        'identity',
        'consultation',
        'commerce',
        'coaching',
        'comms',
        'platform',
        'video',
        'shared',
        'gateway',
        'infra',
        'ci',
        'docs',
        'deps',
        'repo',
      ],
    ],
    'body-max-line-length': [2, 'always', 100],
  },
};
