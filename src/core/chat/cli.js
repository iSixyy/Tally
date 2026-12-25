'use strict';
// Finding the user's own Claude Code CLI and building the environment it runs with.
// Tally never reads or sends the account's sign-in itself: the CLI uses its own login.

const fs = require('fs');
const os = require('os');
const path = require('path');

function findClaude(env = process.env, home = os.homedir()) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path');
  const dirs = String((key && env[key]) || '').split(path.delimiter).filter((d) => d && path.isAbsolute(d));
  dirs.push(path.join(home, '.local', 'bin'));
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  for (const dir of dirs) {
    for (const name of names) {
      const file = path.join(dir, name);
      try { if (fs.statSync(file).isFile()) return file; } catch { /* not here */ }
    }
  }
  return null;
}

// Environment for one account: its config folder, no leftovers of a parent Claude Code
// session, and no API keys, so the CLI uses the subscription it is signed in with.
function cliEnv({ configDir, isDefault, extra = {}, base = process.env }) {
  const env = { ...base };
  for (const k of Object.keys(env)) {
    if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ELECTRON_RUN_AS_NODE|ELECTRON_NO_ATTACH_CONSOLE)$/i.test(k)) delete env[k];
  }
  if (!isDefault && configDir) env.CLAUDE_CONFIG_DIR = configDir;
  return { ...env, ...extra };
}

// Opt-in output limits that Claude Code supports as environment variables (idea 7). Only
// these two documented variables are set; values are clamped to sane ranges.
function outputLimitEnv(limits) {
  if (!limits || !limits.enabled) return {};
  const out = {};
  const bash = Math.round(Number(limits.bashChars));
  if (bash >= 2000 && bash <= 200000) out.BASH_MAX_OUTPUT_LENGTH = String(bash);
  const mcp = Math.round(Number(limits.mcpTokens));
  if (mcp >= 1000 && mcp <= 100000) out.MAX_MCP_OUTPUT_TOKENS = String(mcp);
  return out;
}

// spawn() arguments for a file that may be a .cmd shim (npm installs) or a real executable.
// A .cmd needs the shell, so its arguments must be plain: Tally only passes flags, model
// aliases, ids and file paths (prompt text always goes through a file), and anything with
// shell metacharacters is refused instead of being quoted.
function spawnTarget(file, args) {
  if (!/\.cmd$/i.test(file)) return { command: file, args, shell: false };
  const quoted = args.map((a) => {
    const s = String(a);
    if (/["&|<>^%!\r\n]/.test(s)) throw new Error('Unsafe argument for the claude command');
    return /\s/.test(s) ? `"${s}"` : s;
  });
  return { command: `"${file}"`, args: quoted, shell: true };
}

module.exports = { findClaude, cliEnv, outputLimitEnv, spawnTarget };
