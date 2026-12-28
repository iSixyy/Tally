#!/usr/bin/env node
'use strict';
// Claude Code status line: the plan and limits of this session's account, from Tally.
// Claude Code sends session info as JSON on stdin and shows the first line we print.
// If the account had its own status line, it can be chained: its output comes first.

const { spawnSync } = require('child_process');
const { readSnapshot, currentAccount, duration, live } = require('./integration-data');

const ANSI = { dim: '\x1b[2m', warn: '\x1b[33m', crit: '\x1b[31m', reset: '\x1b[0m' };

function color(pct, text, useColor) {
  if (!useColor) return text;
  if (pct >= 90) return ANSI.crit + text + ANSI.reset;
  if (pct >= 75) return ANSI.warn + text + ANSI.reset;
  return text;
}

// Returns the line to show. `input` is the JSON Claude Code sent (may be empty).
function render(snap, input = {}, { env = process.env, now = Date.now(), useColor = true } = {}) {
  const acc = currentAccount(snap, { env, transcriptPath: input.transcript_path || null });
  const say = (text) => (snap.words && snap.words[text]) || text; // in the language of Tally
  const parts = [];
  if (input.model && input.model.display_name) parts.push(input.model.display_name);
  if (!acc) {
    parts.push(`Tally: ${say('account not tracked')}`);
    return parts.join(' · ');
  }
  parts.push(acc.plan ? `${acc.label} (${acc.plan})` : acc.label);
  if (acc.status === 'signed_out' || acc.status === 'expired') {
    parts.push(say('sign in needed'));
    return parts.join(' · ');
  }
  const s = live(acc.session, now);
  const w = live(acc.weekly, now);
  if (s) parts.push(color(s.percent, `${say('session')} ${Math.round(s.percent)}%` + (s.resetsAt ? ` (${duration(Date.parse(s.resetsAt) - now)})` : ''), useColor));
  if (w) parts.push(color(w.percent, `${say('week')} ${Math.round(w.percent)}%`, useColor));
  if (!s && !w) parts.push(say('no limit data yet'));
  const age = now - (snap.generatedAt || 0);
  if (age > 15 * 60 * 1000) parts.push((useColor ? ANSI.dim : '') + say('as of {time} ago').replace('{time}', duration(age)) + (useColor ? ANSI.reset : ''));
  return parts.join(' · ');
}

// Runs the account's previous status line with the same input; returns its first line.
function chained(env, stdinText) {
  const encoded = env.TALLY_STATUSLINE_CHAIN;
  if (!encoded) return '';
  const command = Buffer.from(encoded, 'base64').toString('utf8').trim();
  if (!command) return '';
  const childEnv = { ...env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  delete childEnv.TALLY_STATUSLINE_CHAIN;
  const r = spawnSync(command, { shell: true, input: stdinText, encoding: 'utf8', timeout: 2000, windowsHide: true, env: childEnv });
  return String(r.stdout || '').split(/\r?\n/)[0].trim();
}

function main() {
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { text += c; });
  process.stdin.on('end', () => {
    let input = {};
    try { input = text.trim() ? JSON.parse(text) : {}; } catch { /* not JSON: ignore */ }
    let line;
    try { line = render(readSnapshot(), input); } catch { line = 'Tally: no data yet (open Tally once)'; }
    const prev = chained(process.env, text);
    process.stdout.write((prev ? prev + '  │  ' : '') + line + '\n');
  });
}

if (require.main === module) main();

module.exports = { render };
