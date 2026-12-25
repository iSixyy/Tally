'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const integration = require('../src/core/integration');
const { tmpDir, write } = require('./helpers');

const MCP = path.join(__dirname, '..', 'resources', 'tally-mcp.js');
const at = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

function snapshotFile(dir, extra = {}) {
  const accounts = [
    { id: 'a', label: 'Main', configDir: path.join(dir, 'main'), status: 'ok', profile: { plan: { name: 'Max 5x' } }, usage: { fetchedAt: Date.now(), session: { percent: 42.4, resetsAt: at(2), label: 'Current session' }, weekly: { percent: 18, resetsAt: at(50), label: 'Weekly · All models' }, limits: [] }, local: { today: { total: 10 }, week: { total: 99 }, session: { total: 5 }, models: { Opus: { total: 99 } }, days: [{ date: '2026-12-24', total: 10, messages: 2 }] }, email: 'secret@example.com' },
    { id: 'b', label: 'Client', configDir: path.join(dir, 'client'), status: 'signed_out', usage: null, local: null },
  ];
  const sessions = [{ id: '11111111-1111-1111-1111-111111111111', name: 'Fix login', folder: 'D:\\Work', lastUsed: Date.now() - 60000, size: 2048, open: null, owner: 'Main' }];
  const snap = integration.buildSnapshot(accounts, sessions, { isDefaultDir: (d) => d === path.join(dir, 'main') });
  Object.assign(snap, extra);
  const file = path.join(dir, 'claude-code.json');
  integration.writeJsonAtomic(file, snap);
  return file;
}

// Talks to the server over stdio like Claude Code does, one JSON message per line.
function rpc(file, messages, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP], { env: { ...process.env, TALLY_INTEGRATION: file, ...env } });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.on('error', reject);
    child.on('close', () => resolve(out.split('\n').filter(Boolean).map((l) => JSON.parse(l))));
    for (const m of messages) child.stdin.write(JSON.stringify(m) + '\n');
    child.stdin.end();
  });
}

test('the snapshot holds limits, activity and sessions but never emails or tokens', () => {
  const dir = tmpDir('snap');
  const text = fs.readFileSync(snapshotFile(dir), 'utf8');
  assert.doesNotMatch(text, /secret@example\.com/);
  assert.doesNotMatch(text, /accessToken|refreshToken/);
  const snap = JSON.parse(text);
  assert.equal(snap.accounts[0].plan, 'Max 5x');
  assert.equal(snap.accounts[0].session.percent, 42.4);
  assert.equal(snap.accounts[0].isDefault, true);
  assert.equal(snap.sessions[0].name, 'Fix login');
});

test('the MCP server answers initialize, lists its tools and calls them', async () => {
  const dir = tmpDir('mcp');
  const file = snapshotFile(dir);
  const replies = await rpc(file, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_usage', arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_sessions', arguments: { query: 'login' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_activity', arguments: { account: 'main' } } },
    { jsonrpc: '2.0', id: 6, method: 'nope' },
  ], { CLAUDE_CONFIG_DIR: path.join(dir, 'main') });
  const byId = Object.fromEntries(replies.map((r) => [r.id, r]));
  assert.equal(replies.length, 6, 'the notification gets no answer');
  assert.equal(byId[1].result.protocolVersion, '2025-06-18');
  assert.equal(byId[1].result.serverInfo.name, 'tally');
  assert.deepEqual(byId[2].result.tools.map((t) => t.name), ['get_usage', 'list_sessions', 'search_code', 'read_snippet', 'get_activity']);
  const usage = JSON.parse(byId[3].result.content[0].text);
  assert.equal(usage.accounts[0].current, true);
  assert.equal(usage.accounts[0].session.percent, 42.4);
  assert.equal(usage.accounts[1].status, 'signed_out');
  const sessions = JSON.parse(byId[4].result.content[0].text);
  assert.equal(sessions.sessions.length, 1);
  assert.match(sessions.sessions[0].resume, /^claude --resume 1{8}-/);
  const activity = JSON.parse(byId[5].result.content[0].text);
  assert.equal(activity.accounts[0].tokens.week, 99);
  assert.equal(byId[6].error.code, -32601);
});

test('the MCP server reports missing data and unknown tools as tool errors', async () => {
  const dir = tmpDir('mcp-missing');
  const replies = await rpc(path.join(dir, 'none.json'), [
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_usage', arguments: {} } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'delete_everything', arguments: {} } },
  ]);
  assert.equal(replies[0].result.isError, true);
  assert.equal(replies[1].result.isError, true);
});

test('adding and removing the MCP server edits only its own entry, with a backup', () => {
  const dir = tmpDir('mcp-config');
  const cfg = path.join(dir, 'acc');
  const file = path.join(cfg, '.claude.json');
  write(file, JSON.stringify({ projects: { 'D:/x': {} }, mcpServers: { other: { command: 'x' } } }));
  const paths = { exe: 'C:\\Tally\\Tally.exe', mcp: 'C:\\Tally\\resources\\tally-mcp.js' };
  const r = integration.installMcp(cfg, false, integration.mcpEntry(paths, path.join(dir, 'claude-code.json')));
  assert.ok(r.backup && fs.existsSync(r.backup));
  let data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(data.mcpServers).sort(), ['other', 'tally']);
  assert.equal(data.mcpServers.tally.env.ELECTRON_RUN_AS_NODE, '1');
  assert.ok(data.projects['D:/x'], 'the rest of the file is kept');
  assert.deepEqual(integration.mcpStatus(cfg, false), { installed: true, ours: true });

  integration.removeMcp(cfg, false);
  data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(data.mcpServers), ['other']);
});

test('a damaged config or a foreign "tally" server is never overwritten', () => {
  const dir = tmpDir('mcp-safe');
  const cfg = path.join(dir, 'acc');
  const file = path.join(cfg, '.claude.json');
  write(file, '{ broken');
  assert.throws(() => integration.installMcp(cfg, false, { args: ['tally-mcp.js'] }));
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
  write(file, JSON.stringify({ mcpServers: { tally: { command: 'someone-else' } } }));
  assert.throws(() => integration.installMcp(cfg, false, { args: ['tally-mcp.js'] }), /not Tally's/);
  assert.deepEqual(integration.mcpStatus(cfg, false), { installed: true, ours: false });
});

test('script paths point inside the unpacked resources when packaged', () => {
  const packaged = integration.scriptPaths({ isPackaged: true, appPath: 'x', resourcesPath: path.join('C:', 'App', 'resources'), execPath: 'C:\\App\\Tally.exe' });
  assert.ok(packaged.mcp.includes(path.join('app.asar.unpacked', 'resources', 'tally-mcp.js')));
  const dev = integration.scriptPaths({ isPackaged: false, appPath: path.join('D:', 'repo'), resourcesPath: '', execPath: 'electron' });
  assert.equal(dev.statusline, path.join('D:', 'repo', 'resources', 'tally-statusline.js'));
});
