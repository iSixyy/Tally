'use strict';
const js = require('@eslint/js');
const globals = require('globals');

// Page-global helpers from app.js that feature scripts loaded after it may use.
const APP_GLOBALS = ['Fmt', 'tally', 'TallyExt', 'ANIM', 'state', 'main', '$', 'E', 'acc', 'avatar', 'toast', 'ICONS', 'Pixel',
  'go', 'render', 'setHTML', 'tipHtml', 'tipAttr', 'sessionTitle', 'folderName', 'askUser', 'switchHtml', 'nameSwitches'];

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
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, I18N: 'readonly', tr: 'readonly', trn: 'readonly', mark: 'readonly' } },
  },
  {
    // The page loads them too, with script tags.
    files: ['src/core/i18n.js', 'src/i18n/*.js'],
    languageOptions: { sourceType: 'script' },
  },
  {
    files: ['src/i18n/*.js'],
    languageOptions: { globals: { I18N: 'readonly' } },
  },
  {
    files: ['src/renderer/app.js'],
    languageOptions: { globals: { Pixel: 'readonly', Fmt: 'readonly', tally: 'readonly', Hub: 'readonly', SavingsUI: 'readonly' } },
  },
  {
    // hub.js runs after app.js in the same page and uses its helpers.
    files: ['src/renderer/hub.js'],
    languageOptions: {
      globals: {
        Fmt: 'readonly', tally: 'readonly', state: 'readonly', main: 'readonly', E: 'readonly', ICONS: 'readonly',
        Pixel: 'readonly', ANIM: 'readonly', setHTML: 'readonly', toast: 'readonly', askUser: 'readonly', tipHtml: 'readonly', tipAttr: 'readonly', bar: 'readonly',
        fillTimes: 'readonly', $: 'readonly', go: 'readonly', sess: 'readonly', renderSessionList: 'readonly',
      },
    },
  },
  {
    // Feature scripts share app.js's page-global helpers.
    files: ['src/renderer/v13.js'],
    languageOptions: { globals: Object.fromEntries(APP_GLOBALS.map((g) => [g, 'readonly'])) },
  },
  {
    // Token-saving brain UI (src/renderer/brain.js) also uses app.js helpers.
    files: ['src/renderer/brain.js'],
    languageOptions: { globals: Object.fromEntries([...APP_GLOBALS, 'fillTimes'].map((g) => [g, 'readonly'])) },
  },
  {
    // Runs on Cloudflare, not in the app: ES modules and the globals of a Worker.
    files: ['server/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { Response: 'readonly', URL: 'readonly', WebSocket: 'readonly', WebSocketPair: 'readonly', WebSocketRequestResponsePair: 'readonly' },
    },
  },
];
