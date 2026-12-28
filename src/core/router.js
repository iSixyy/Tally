'use strict';
// Model router: suggests the cheapest model that should handle a message well. Transparent
// heuristics (task words, length, code, conversation size) with thresholds the user can change.
// It only suggests: the user always picks, and it never changes accounts.

const I18N = require('./i18n');

const { tr, mark } = I18N;

const MODELS = ['haiku', 'sonnet', 'opus'];

const DEFAULTS = {
  enabled: true,
  defaultModel: 'sonnet',
  haikuMaxChars: 400, // short, simple asks below this go to Haiku
  opusMinChars: 3000, // very long asks go to Opus
  opusMinHistory: 40, // long-running chats about hard problems lean to Opus
  useLocalClassifier: false, // ask a local Ollama model when the heuristics are unsure
};

const HARD = [
  [/\barchitect(ure|ural)?\b|\bdesign (a|the|an)\b|\bsystem design\b/i, mark('architecture or design')],
  [/\brefactor(ing)?\b.*\b(whole|entire|all|across|codebase|module|project)\b|\bmigrat(e|ion)\b|\brewrite\b/i, mark('a large refactor or migration')],
  [/\brace condition|deadlock|memory leak|heisenbug|intermittent|flaky\b/i, mark('a hard bug')],
  [/\bsecurity (audit|review)|vulnerabilit(y|ies)|threat model/i, mark('a security review')],
  [/\b(why|root cause)\b.*\b(fail|crash|break|slow|hang)s?\b|\bdebug(ging)?\b.*\b(complex|weird|strange|deep)\b/i, mark('root-cause debugging')],
  [/\bperformance\b.*\b(optimi[sz]e|profil)|\bscal(e|ability)\b/i, mark('performance work')],
  [/\b(plan|roadmap|strategy)\b.*\b(implement|project|feature|migration)\b/i, mark('planning a feature')],
];

const EASY = [
  [/\b(rename|typo|spelling|format(ting)?|lint|indent)\b/i, mark('a small edit')],
  [/\bcommit message|changelog entry|pr (title|description)\b/i, mark('writing a short text')],
  [/\b(translate|summari[sz]e|tl;?dr|shorten|rephrase)\b/i, mark('summarizing or rewriting text')],
  [/\b(regex|one[- ]liner|cron expression|jq|sql query for)\b/i, mark('a small snippet')],
  [/\b(docstring|comment(s)? for|jsdoc|add types to)\b/i, mark('documentation')],
  [/\bwhat (is|does)\b.{0,60}\??$|\bexplain (this|what)\b/i, mark('a quick question')],
];

// The user's settings, set by the main process, so callers can use suggest(input) alone.
let current = { ...DEFAULTS };
function setSettings(settings) { current = { ...DEFAULTS, ...(settings || {}) }; return current; }
function getSettings() { return current; }

function codeBlocks(text) { return (String(text).match(/```/g) || []).length / 2; }

// The effort that goes with each model: Haiku has no effort setting in Claude Code, the others
// start at a middle level. The chat only uses it when the model really offers that level.
const EFFORT = { haiku: null, sonnet: 'medium', opus: 'high' };

/**
 * Contract: suggest({ text, folder, history }) -> { model: 'haiku'|'sonnet'|'opus', effort, reason }
 * Synchronous heuristics. `history` is the message list (or its length). Always returns a model.
 * @param {{ text?: string, folder?: string, history?: Array|number }} input
 * @param {object} [settings] router settings (the user's saved settings when omitted)
 */
function suggest(input = {}, settings = current) {
  const r = choose(input, settings);
  return { ...r, effort: EFFORT[r.model] || null };
}

function choose({ text = '', history } = {}, settings = current) {
  const s = { ...DEFAULTS, ...settings };
  const base = MODELS.includes(s.defaultModel) ? s.defaultModel : 'sonnet';
  if (!s.enabled) return { model: base, reason: tr('Router is off: using your default model.') };
  const t = String(text || '').trim();
  const turns = Array.isArray(history) ? history.length : Number(history) || 0;
  if (!t) return { model: base, reason: tr('Default model.') };

  const hard = HARD.find(([re]) => re.test(t));
  if (hard) return { model: 'opus', reason: tr('Looks like {task}: worth the strongest model.', { task: tr(hard[1]) }) };
  if (t.length >= s.opusMinChars) return { model: 'opus', reason: tr('Long, detailed request ({n} characters).', { n: I18N.number(t.length) }) };

  const easy = EASY.find(([re]) => re.test(t));
  const blocks = codeBlocks(t);
  if (easy && t.length <= s.haikuMaxChars * 2 && blocks <= 1) return { model: 'haiku', reason: tr('Looks like {task}: Haiku handles it for far fewer tokens.', { task: tr(easy[1]) }) };
  if (t.length <= s.haikuMaxChars && blocks === 0 && turns < 6 && !/\b(implement|build|fix|bug|error|refactor|test)\b/i.test(t)) {
    return { model: 'haiku', reason: tr('Short, simple message.') };
  }
  if (turns >= s.opusMinHistory && /\b(still|again|doesn'?t work|not working|same error)\b/i.test(t)) {
    return { model: 'opus', reason: tr('A long chat ({n} messages) stuck on the same problem.', { n: turns }) };
  }
  return { model: base === 'haiku' ? 'sonnet' : base, reason: blocks ? tr('Code work: a balanced model.') : tr('Regular coding task.') };
}

/**
 * Optional second opinion from a local model when the heuristics land on the default.
 * Resolves to the heuristic suggestion if Ollama is off or unsure.
 */
async function suggestWithLocal(input, settings = current, { ollama } = {}) {
  const first = suggest(input, settings);
  const s = { ...DEFAULTS, ...settings };
  if (!s.useLocalClassifier || !ollama || !ollama.model || first.model !== (s.defaultModel || 'sonnet')) return first;
  try {
    const prompt = `Classify the difficulty of this request for a coding assistant. Answer with one word: easy, normal or hard.\n\n${String(input.text || '').slice(0, 2000)}`;
    const answer = String(await ollama.chat(ollama.url, ollama.model, [{ role: 'user', content: prompt }])).toLowerCase();
    if (/\bhard\b/.test(answer)) return { model: 'opus', reason: tr('Local model rated it hard ({model}).', { model: ollama.model }) };
    if (/\beasy\b/.test(answer)) return { model: 'haiku', reason: tr('Local model rated it easy ({model}).', { model: ollama.model }) };
  } catch { /* keep the heuristic answer */ }
  return first;
}

function cleanSettings(patch = {}, current = {}) {
  const next = { ...DEFAULTS, ...current };
  if ('enabled' in patch) next.enabled = !!patch.enabled;
  if ('useLocalClassifier' in patch) next.useLocalClassifier = !!patch.useLocalClassifier;
  if ('defaultModel' in patch && MODELS.includes(patch.defaultModel)) next.defaultModel = patch.defaultModel;
  const num = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  if ('haikuMaxChars' in patch) next.haikuMaxChars = num(patch.haikuMaxChars, 50, 5000, DEFAULTS.haikuMaxChars);
  if ('opusMinChars' in patch) next.opusMinChars = num(patch.opusMinChars, 500, 50000, DEFAULTS.opusMinChars);
  if ('opusMinHistory' in patch) next.opusMinHistory = num(patch.opusMinHistory, 5, 500, DEFAULTS.opusMinHistory);
  return next;
}

module.exports = { suggest, suggestWithLocal, cleanSettings, setSettings, getSettings, DEFAULTS, MODELS };
