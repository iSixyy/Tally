'use strict';
// Idea 7: long tool output (logs, search results, big listings) is trimmed before it enters
// the context, so it is not re-read on every later message. The start and the end are kept,
// since errors and summaries usually sit there.

const DEFAULT_MAX = 12000;

function trimOutput(text, max = DEFAULT_MAX) {
  const s = String(text == null ? '' : text);
  if (s.length <= max) return { text: s, trimmed: false, removed: 0 };
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  const removed = s.length - head - tail;
  return {
    text: `${s.slice(0, head)}\n[… ${removed} characters trimmed by Tally to save tokens …]\n${s.slice(s.length - tail)}`,
    trimmed: true,
    removed,
  };
}

module.exports = { trimOutput, DEFAULT_MAX };
