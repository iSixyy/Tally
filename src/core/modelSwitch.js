'use strict';
// Automatic model switch for ONE account: when that account's weekly limit for its top model
// passes a threshold, new sessions of that same account default to Sonnet until the weekly
// reset. It edits only the `model` key of that account's own settings.json and never touches
// other accounts (switching accounts to avoid limits is not something Tally does).

const fs = require('fs');
const path = require('path');
const { tr, mark } = require('./i18n');

const SWITCH_TO = 'sonnet';
const TOP_MODEL = /opus|fable|mythos/i;
const LIGHT_MODEL = /sonnet|haiku/i;

// The limit that drives the switch: a weekly limit of a top model, else the all-models weekly.
function triggerLimit(usage) {
  if (!usage || !usage.limits) return null;
  const scoped = usage.limits.filter((l) => l.group === 'weekly' && l !== usage.weekly && TOP_MODEL.test(l.label));
  if (scoped.length) return scoped.reduce((a, b) => (b.percent > a.percent ? b : a));
  return usage.weekly || null;
}

// What to do now: { action: 'switch', limit } | { action: 'restore', reason } | null.
function decide(usage, cfg, st, now = Date.now()) {
  const active = !!(st && st.active);
  if (!cfg || !cfg.enabled) return active ? { action: 'restore', reason: mark('turned off') } : null;
  if (active) {
    const reset = Date.parse(st.resetsAt || '');
    if (reset && now >= reset) return { action: 'restore', reason: mark('weekly reset') };
    return null;
  }
  const limit = triggerLimit(usage);
  if (!limit || limit.percent < (Number(cfg.threshold) || 85)) return null;
  const reset = Date.parse(limit.resetsAt || '');
  if (reset && reset <= now) return null; // reading from a window that already ended
  return { action: 'switch', limit };
}

const settingsPath = (configDir) => path.join(configDir, 'settings.json');

function readSettings(file) {
  if (!fs.existsSync(file)) return {};
  const json = JSON.parse(fs.readFileSync(file, 'utf8')); // throws on a damaged file: never overwrite it
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error(tr('settings.json is not an object'));
  return json;
}

function writeSettings(file, json) {
  const tmp = file + '.tally-' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(json, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

// Sets the default model of the account to Sonnet. Returns the state to remember.
function applySwitch(configDir, limit, now = Date.now()) {
  const file = settingsPath(configDir);
  const json = readSettings(file);
  const previous = Object.prototype.hasOwnProperty.call(json, 'model') ? json.model : null;
  const state = { active: true, since: now, resetsAt: limit.resetsAt || null, limitLabel: limit.label, previousModel: previous, wrote: false };
  if (previous && LIGHT_MODEL.test(String(previous))) return state; // already on a lighter model
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.tally-backup');
  json.model = SWITCH_TO;
  writeSettings(file, json);
  state.wrote = true;
  return state;
}

// Puts back the model the account had, unless the user changed it in the meantime.
// Returns true if settings.json was changed.
function applyRestore(configDir, st) {
  if (!st || !st.wrote) return false;
  const file = settingsPath(configDir);
  const json = readSettings(file);
  if (json.model !== SWITCH_TO) return false;
  if (st.previousModel == null) delete json.model;
  else json.model = st.previousModel;
  writeSettings(file, json);
  return true;
}

module.exports = { SWITCH_TO, triggerLimit, decide, applySwitch, applyRestore, settingsPath };
