'use strict';
// Shared by the Tally MCP server and status line. Reads the snapshot that Tally writes
// (no tokens, no emails) and finds the account of the running Claude Code session.
// Plain Node, no dependencies: these files run outside the app bundle.

const fs = require('fs');
const path = require('path');
const os = require('os');

function readSnapshot(file = process.env.TALLY_INTEGRATION) {
  if (!file) throw new Error('TALLY_INTEGRATION is not set');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const norm = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase();

// The account whose config folder this Claude Code session uses: CLAUDE_CONFIG_DIR when set,
// else the transcript location, else the default ~/.claude account.
function currentAccount(snap, { env = process.env, transcriptPath = null } = {}) {
  const accounts = (snap && snap.accounts) || [];
  if (env.CLAUDE_CONFIG_DIR) {
    const hit = accounts.find((a) => norm(a.configDir) === norm(env.CLAUDE_CONFIG_DIR));
    if (hit) return hit;
  }
  if (transcriptPath) {
    const t = norm(transcriptPath);
    const hit = accounts.find((a) => t.startsWith(norm(a.configDir) + path.sep.toLowerCase()) || t.startsWith(norm(a.configDir) + '/'));
    if (hit) return hit;
  }
  if (!env.CLAUDE_CONFIG_DIR) {
    const def = accounts.find((a) => a.isDefault) || accounts.find((a) => norm(a.configDir) === norm(path.join(os.homedir(), '.claude')));
    if (def) return def;
  }
  return null;
}

function duration(ms) {
  if (!(ms > 0)) return 'now';
  const min = Math.max(1, Math.round(ms / 60000));
  const h = Math.floor(min / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  return h ? `${h}h ${min % 60}m` : `${min}m`;
}

// A limit that already reset says nothing about now.
function live(limit, now = Date.now()) {
  if (!limit) return null;
  if (limit.resetsAt && Date.parse(limit.resetsAt) <= now) return null;
  return limit;
}

module.exports = { readSnapshot, currentAccount, duration, live, norm };
