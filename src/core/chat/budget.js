'use strict';
// Context budget and compaction (ideas 1 and 2). Every message re-reads the whole context,
// so once a chat grows past its budget Tally writes a dense summary with a cheap model and
// continues from that summary instead of the full history.

const DEFAULT_BUDGET = 120000; // tokens of context before Tally compacts
const MIN_BUDGET = 20000;
const MAX_BUDGET = 900000;

function clampBudget(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_BUDGET;
  return Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, n));
}

// True when the context reported by the last reply is over the budget.
function shouldCompact(contextTokens, budget) {
  return Number(contextTokens) > clampBudget(budget);
}

// Share of the last request that was re-read (cache read + cache write) rather than new.
function rereadShare(usage) {
  if (!usage) return 0;
  const total = usage.input + usage.cacheRead + usage.cacheWrite;
  return total ? (usage.cacheRead + usage.cacheWrite) / total : 0;
}

const SUMMARY_INSTRUCTIONS = [
  'You write the hand-over notes for a coding conversation that is being moved to a fresh, empty session.',
  'The next session will only see your notes, so keep everything needed to continue and drop everything else.',
  'Write in the language the user writes in. Use these sections, in this order, with short bullet points:',
  '1. Goal: what the user wants overall.',
  '2. Decisions: choices made and why, including rejected options.',
  '3. Files: each file created or changed, with a few words on what changed.',
  '4. Current state: what works now, what was last done, test or build results.',
  '5. Open tasks: what is left, in order, including anything the user asked that is not done.',
  '6. Gotchas: errors hit and how they were fixed, constraints the user gave.',
  'Be dense: no greetings, no repetition, no code blocks longer than 10 lines. Stay under 1500 words.',
].join('\n');

function summaryPrompt(digestText) {
  return `${SUMMARY_INSTRUCTIONS}\n\n<conversation>\n${digestText}\n</conversation>`;
}

// Text that seeds the next session after a compaction.
function seedText(summary, { previousSessionId } = {}) {
  return [
    'This conversation continues an earlier session that was compacted to save tokens.',
    previousSessionId ? `Earlier session id: ${previousSessionId}.` : '',
    'Hand-over notes from that session:',
    '',
    String(summary || '').trim(),
  ].filter((l, i) => l || i > 2).join('\n');
}

// Seed for a side branch: a short summary plus the one message the user picked (idea 10).
function branchSeed({ summary, message, question }) {
  return [
    'This is a side question branched off a longer conversation. Only this context is carried over:',
    '',
    summary ? `Short summary of the main conversation:\n${String(summary).trim()}` : '',
    message ? `\nThe message the question is about:\n${String(message).trim()}` : '',
    question ? `\nThe side question:\n${String(question).trim()}` : '',
  ].filter(Boolean).join('\n');
}

module.exports = { DEFAULT_BUDGET, MIN_BUDGET, MAX_BUDGET, clampBudget, shouldCompact, rereadShare, summaryPrompt, seedText, branchSeed, SUMMARY_INSTRUCTIONS };
