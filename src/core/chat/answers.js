'use strict';
// How long and how detailed Claude's answers are in one chat: a style (Normal, Brief or
// Thorough) and an optional rule the user writes ("refactor it, but do not touch the API").
// The text becomes part of the instructions the chat starts with, so it costs nothing per
// message beyond those few lines, and it is cached with the rest of the prompt.

const { mark } = require('../i18n');

const STYLES = {
  normal: { label: mark('Normal'), sub: mark('Claude decides how much to write') },
  brief: { label: mark('Brief'), sub: mark('Short answers, diffs instead of whole files, filtered command output') },
  thorough: { label: mark('Thorough'), sub: mark('The reasoning and trade-offs, and whole changed files') },
};
const RULE_MAX = 500;

const LINES = {
  brief: [
    'Answer briefly. Lead with the result; do not restate the question or open with a preamble.',
    'When you change code, show only the changed lines as a diff, not the whole file.',
    'Keep command and test output short: filter it first (grep, Select-String, tail, or only the failures) instead of printing everything.',
  ],
  thorough: [
    'Answer in full. Explain the reasoning and the trade-offs of the options you considered.',
    'When you change code, show the complete functions or files that changed, so the user can review them whole.',
  ],
};
// Only Claude Code has subagents; the API engine has no such tool.
const SUBAGENTS = 'For a broad search across many files, hand it to a subagent and use only the short answer it returns.';

function cleanStyle(value) {
  return Object.prototype.hasOwnProperty.call(STYLES, value) ? value : 'normal';
}

function cleanRule(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, RULE_MAX);
}

// The instruction lines for a chat: its style, then the user's rule, which takes priority.
function answersText({ answers, rule, engine } = {}) {
  const style = cleanStyle(answers);
  const lines = [...(LINES[style] || [])];
  if (style === 'brief' && engine !== 'api') lines.push(SUBAGENTS);
  const own = cleanRule(rule);
  if (own) lines.push(`The user's own rule for this chat, which takes priority over the lines above: ${own}`);
  return lines.join('\n');
}

module.exports = { STYLES, RULE_MAX, cleanStyle, cleanRule, answersText };
