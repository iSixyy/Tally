'use strict';
// The models and effort levels a chat can use. Nothing here is a fixed list: Claude Code
// reports the models it offers the account when a session is initialized (no tokens are
// used), and the Anthropic API lists its own through the Models API.

const { ClaudeCodeSession } = require('./claudeCodeEngine');
const commandList = require('./commands');
const { CLAUDE_ACCEPTS } = require('./attachments');
const { tr, mark } = require('../i18n');

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODEL_ID = /^[a-z0-9][a-z0-9.[\]-]{1,80}$/i;
const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];

const familyOf = (id) => FAMILIES.find((f) => String(id || '').toLowerCase().includes(f)) || null;

// "claude-sonnet-5-5" -> "Sonnet 5.5"; "claude-haiku-4-5-20251001" -> "Haiku 4.5".
function prettyModel(id) {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(String(id || ''));
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? '.' + m[3] : ''}` : String(id || '');
}

// The `models` array of Claude Code's initialize response, as Tally shows it: one entry per
// real model, with its full id. The "default" entry only marks which one it points to.
function fromCli(list) {
  const out = [];
  let preferred = null;
  for (const m of Array.isArray(list) ? list : []) {
    if (!m || !MODEL_ID.test(String(m.value || ''))) continue;
    const resolved = MODEL_ID.test(String(m.resolvedModel || '')) ? m.resolvedModel : m.value;
    if (m.value === 'default') { preferred = { id: resolved, m }; continue; }
    if (out.some((x) => x.id === resolved)) continue;
    out.push(entry(resolved, m.value, m.displayName, m));
  }
  if (preferred) {
    let d = out.find((x) => x.id === preferred.id);
    if (!d) { d = entry(preferred.id, 'default', prettyModel(preferred.id), preferred.m); out.unshift(d); }
    d.isDefault = true;
  }
  return out;
}

function entry(id, alias, label, m) {
  const efforts = m.supportsEffort && Array.isArray(m.supportedEffortLevels) ? EFFORTS.filter((e) => m.supportedEffortLevels.includes(e)) : [];
  return { key: 'cli:' + id, id, alias, label: String(label || prettyModel(id)), description: String(m.description || ''), family: familyOf(id), efforts, auto: !!m.supportsAutoMode, accepts: { ...CLAUDE_ACCEPTS }, engine: 'cli', isDefault: false };
}

// ModelInfo objects of the Anthropic Models API.
function fromApi(list) {
  return (list || []).filter((m) => m && MODEL_ID.test(String(m.id || '')) && m.lifecycle !== 'retired').map((m) => {
    const e = m.capabilities && m.capabilities.effort;
    // What it can read, as the API reports it; an older answer without it means all of them.
    const can = (k) => !(m.capabilities && m.capabilities[k]) || !!m.capabilities[k].supported;
    return {
      key: 'api:' + m.id,
      id: m.id,
      alias: null,
      label: String(m.display_name || prettyModel(m.id)).replace(/^Claude\s+/i, ''),
      description: mark('Billed to your API key'),
      family: familyOf(m.id),
      efforts: e && e.supported ? EFFORTS.filter((x) => e[x] && e[x].supported) : [],
      accepts: { image: can('image_input'), pdf: can('pdf_input'), text: true },
      maxOutput: Number(m.max_tokens) || null,
      engine: 'api',
      isDefault: false,
    };
  });
}

// Asks the installed Claude Code what it offers this account: { models, commands }.
async function askCli(opts, timeoutMs = 30000) {
  const session = new ClaudeCodeSession({ ...opts, probe: true });
  let exit = null;
  session.on('exit', (e) => { exit = e; });
  try {
    session.start();
    const r = await session.initialize(timeoutMs);
    const models = r && r.subtype === 'success' && r.response ? fromCli(r.response.models) : [];
    if (models.length) {
      // The default is what the user's own Claude Code settings choose, when it is listed.
      const now = await session.applied();
      const mine = now && models.find((m) => m.id === now.model);
      if (mine) for (const m of models) m.isDefault = m === mine;
      return { models, commands: commandList.fromCli(r.response.commands) };
    }
    const why = (exit && exit.message) || (r && r.error) || '';
    throw new Error(why ? tr('Claude Code could not list its models: {error}', { error: why }) : tr('Claude Code did not list its models. Update Claude Code and try again.'));
  } finally { session.close(); }
}

// Finds a model by full id or by the short alias older chats were saved with.
function findModel(models, id, engine = 'cli') {
  const s = String(id || '');
  const list = (models || []).filter((m) => m.engine === engine);
  return list.find((m) => m.id === s) || list.find((m) => m.alias === s) || null;
}

module.exports = { EFFORTS, prettyModel, familyOf, fromCli, fromApi, askCli, findModel };
