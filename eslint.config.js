'use strict';
const js = require('@eslint/js');
const globals = require('globals');

// Page-global helpers from app.js that feature scripts loaded after it may use.
const APP_GLOBALS = ['Fmt', 'tally', 'TallyExt', 'ANIM', 'state', 'main', '$', 'E', 'acc', 'avatar', 'toast', 'ICONS',
  'go', 'render', 'setHTML', 'tipHtml', 'tipAttr', 'sessionTitle', 'folderName'];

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
    languageOptions: { globals: { Fmt: 'readonly', tally: 'readonly' } },
  },
  {
    // Feature scripts share app.js's page-global helpers.
    files: ['src/renderer/v13.js'],
    languageOptions: { globals: Object.fromEntries(APP_GLOBALS.map((g) => [g, 'readonly'])) },
  },
];
