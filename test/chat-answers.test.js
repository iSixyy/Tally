'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanStyle, cleanRule, answersText, RULE_MAX } = require('../src/core/chat/answers');

test('the style is one of three, and anything else is Normal', () => {
  assert.equal(cleanStyle('brief'), 'brief');
  assert.equal(cleanStyle('thorough'), 'thorough');
  assert.equal(cleanStyle('__proto__'), 'normal');
  assert.equal(cleanStyle('toString'), 'normal');
  assert.equal(cleanStyle(undefined), 'normal', 'chats saved before this option have no style');
});

test('a rule is one line, trimmed and capped', () => {
  assert.equal(cleanRule('  refactor it,\n\n but   never touch the API  '), 'refactor it, but never touch the API');
  assert.equal(cleanRule('x'.repeat(RULE_MAX + 50)).length, RULE_MAX);
  assert.equal(cleanRule(null), '');
});

test('Normal adds nothing; Brief asks for diffs and filtered output', () => {
  assert.equal(answersText({ answers: 'normal', engine: 'cli' }), '');
  const brief = answersText({ answers: 'brief', engine: 'api' });
  assert.match(brief, /diff/);
  assert.match(brief, /grep|tail/);
});

test('only Claude Code gets the subagent hint in Brief', () => {
  assert.match(answersText({ answers: 'brief', engine: 'cli' }), /subagent/);
  assert.doesNotMatch(answersText({ answers: 'brief', engine: 'api' }), /subagent/);
  assert.doesNotMatch(answersText({ answers: 'thorough', engine: 'cli' }), /subagent/);
});

test('the user rule comes last and says it takes priority', () => {
  const text = answersText({ answers: 'brief', rule: 'Add tests for every change, but do not touch the database layer', engine: 'cli' });
  const lines = text.split('\n');
  assert.match(lines[lines.length - 1], /takes priority over the lines above: Add tests for every change, but do not touch the database layer$/);
  assert.match(answersText({ answers: 'normal', rule: 'Answer in Spanish', engine: 'api' }), /Answer in Spanish/, 'a rule works with Normal too');
});
