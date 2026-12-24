'use strict';
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/**', 'dist/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs', globals: { ...globals.node } },
    rules: {
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['src/renderer/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser } },
  },
  {
    files: ['src/renderer/app.js'],
    languageOptions: { globals: { Fmt: 'readonly', tally: 'readonly', Hub: 'readonly' } },
  },
  {
    // hub.js runs after app.js in the same page and uses its helpers.
    files: ['src/renderer/hub.js'],
    languageOptions: {
      globals: {
        Fmt: 'readonly', tally: 'readonly', state: 'readonly', main: 'readonly', E: 'readonly', ICONS: 'readonly',
        ANIM: 'readonly', setHTML: 'readonly', toast: 'readonly', tipHtml: 'readonly', tipAttr: 'readonly', bar: 'readonly',
        fillTimes: 'readonly', $: 'readonly', go: 'readonly', sess: 'readonly', renderSessionList: 'readonly',
      },
    },
  },
];
