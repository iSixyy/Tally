'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const router = require('../src/core/router');

test('suggests the cheapest model that fits, with a reason', () => {
  const s = (text, history) => router.suggest({ text, folder: 'D:/x', history }, router.DEFAULTS);
  assert.equal(s('fix the typo in the README').model, 'haiku');
  assert.equal(s('write a commit message for these changes').model, 'haiku');
  assert.equal(s('Design the architecture for a plugin system with sandboxing').model, 'opus');
  assert.equal(s('There is a race condition when two tabs save at once').model, 'opus');
  assert.equal(s('implement the login form validation and its tests').model, 'sonnet');
  assert.equal(s('x'.repeat(4000)).model, 'opus');
  assert.equal(s('still the same error after your change', 50).model, 'opus');
  assert.ok(s('hello').reason.length > 5);
});

test('is safe with no input and respects the settings', () => {
  assert.deepEqual(Object.keys(router.suggest()).sort(), ['effort', 'model', 'reason']);
  assert.deepEqual([router.suggest({ text: 'fix typo' }).model, router.suggest({ text: 'fix typo' }).effort], ['haiku', null], 'Haiku has no effort setting');
  assert.equal(router.suggest({ text: 'design the architecture of the billing service' }).effort, 'high', 'a hard task gets a higher effort with Opus');
  assert.equal(router.suggest({ text: 'fix typo' }, { ...router.DEFAULTS, enabled: false, defaultModel: 'opus' }).model, 'opus');
  router.setSettings({ defaultModel: 'haiku' });
  assert.equal(router.suggest({ text: 'implement feature X with tests please' }).model, 'sonnet', 'a coding task never drops to Haiku just because it is the default');
  router.setSettings({});
  const clean = router.cleanSettings({ haikuMaxChars: 'abc', opusMinChars: 999999, defaultModel: 'gpt', enabled: 0 });
  assert.equal(clean.haikuMaxChars, router.DEFAULTS.haikuMaxChars);
  assert.equal(clean.opusMinChars, 50000);
  assert.equal(clean.defaultModel, 'sonnet');
  assert.equal(clean.enabled, false);
});

test('asks a local model only when enabled and the rules are unsure', async () => {
  const ollama = { url: 'u', model: 'm', chat: async () => 'hard' };
  const base = { ...router.DEFAULTS, useLocalClassifier: true };
  assert.equal((await router.suggestWithLocal({ text: 'implement caching for the API client' }, base, { ollama })).model, 'opus');
  assert.equal((await router.suggestWithLocal({ text: 'fix typo' }, base, { ollama })).model, 'haiku', 'clear cases skip the local model');
  const broken = { url: 'u', model: 'm', chat: async () => { throw new Error('down'); } };
  assert.equal((await router.suggestWithLocal({ text: 'implement caching for the API client' }, base, { ollama: broken })).model, 'sonnet');
});

// The same request in both languages, and what it has to get.
const REQUESTS = [
  ['opus', 'Design the architecture for a plugin system', 'Diseña la arquitectura de un sistema de plugins'],
  ['opus', 'refactor the whole project', 'refactoriza todo el proyecto'],
  ['opus', 'migrate the checkout to the new API', 'migra el checkout a la API nueva'],
  ['opus', 'there is a race condition when two tabs save at once', 'hay una condición de carrera cuando guardan dos pestañas a la vez'],
  ['opus', 'do a security review of the login', 'haz una revisión de seguridad del login'],
  ['opus', 'why does the server crash at night?', '¿Por qué se cae el servidor por la noche?'],
  ['opus', 'find the root cause of the crash', 'busca la causa raíz de la caída'],
  ['opus', 'performance is bad here, optimize it', 'el rendimiento aquí es malo, optimízalo'],
  ['opus', 'it has to scale to a million users', 'necesito que escale a un millón de usuarios'],
  ['opus', 'write a plan to implement the export', 'escribe un plan para implementar la exportación'],
  ['haiku', 'fix the typo in the README', 'corrige la errata del README'],
  ['haiku', 'rename this variable', 'renombra esta variable'],
  ['haiku', 'write a commit message for these changes', 'escribe un mensaje de commit para estos cambios'],
  ['haiku', 'translate this text into French', 'traduce este texto al francés'],
  ['haiku', 'summarize this document', 'resume este documento'],
  ['haiku', 'a regex for phone numbers', 'una expresión regular para teléfonos'],
  ['haiku', 'write the docstring of this function', 'documenta esta función'],
  ['haiku', 'what is a closure?', '¿Qué es un closure?'],
  ['sonnet', 'implement the validation of the login form', 'implementa la validación del formulario de login'],
  ['sonnet', 'fix the save button', 'arregla el botón de guardar'],
  ['sonnet', 'run the test of the cart', 'pasa las pruebas del carrito'],
  ['opus', 'still the same error after your change', 'sigue saliendo el mismo error después de tu cambio', 50],
];

test('a request gets the same suggestion in Spanish as in English', () => {
  const s = (text, history) => router.suggest({ text, history }, router.DEFAULTS);
  const bare = (text) => text.normalize('NFD').replace(/[\u0300-\u036f¿]/g, '');
  for (const [model, english, spanish, history] of REQUESTS) {
    assert.equal(s(english, history).model, model, english);
    for (const text of [spanish, bare(spanish), spanish.toUpperCase()]) assert.deepEqual(s(text, history), s(english, history), text);
  }
});

test('words that mean something else in the other language, or in the middle of a sentence', () => {
  const s = (text) => router.suggest({ text }, router.DEFAULTS).model;
  assert.equal(s('implement it so that users can resume the paused download'), 'sonnet');
  assert.equal(s('arregla la función que es llamada desde el menú'), 'sonnet', 'not the question "¿qué es…?"');
  assert.equal(s('arregla el botón porque falla al guardar'), 'sonnet', '"porque" is not "por qué"');
});
