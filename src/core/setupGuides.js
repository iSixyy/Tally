'use strict';
// Setup guides shown on the AI Hub: how to install each tool and sign in, or where to get
// a key. Checked against the official docs in December 2026. Commands marked `run` can be
// started in a terminal from Tally; only these fixed commands can ever be run.

const { tr, mark } = require('./i18n');

const NODE_STEP = {
  text: mark("Install Node.js (LTS) if you don't have it. Skip this if `node -v` already works."),
  cmd: 'winget install --id OpenJS.NodeJS.LTS -e',
  run: true,
};

const GUIDES = {
  codex: {
    title: mark('Set up Codex CLI'),
    download: { run: 1, hint: mark('Installs it with npm (needs Node.js; see the guide)') },
    intro: mark("OpenAI's coding agent for the terminal. Tally reads its local session logs once it has been used."),
    steps: [
      NODE_STEP,
      { text: mark('Install Codex CLI.'), cmd: 'npm i -g @openai/codex', run: true },
      { text: mark('Start it and choose "Sign in with ChatGPT" (Plus, Pro, Business, Edu or Enterprise), or use an OpenAI API key.'), cmd: 'codex', run: true },
      { text: mark('To update later.'), cmd: 'npm i -g @openai/codex@latest', run: true },
    ],
    notes: [mark('OpenAI marks native Windows support as experimental and recommends WSL for the best experience.')],
    links: [
      { label: mark('Official docs'), url: 'https://developers.openai.com/codex/cli/' },
      { label: mark('Usage dashboard'), url: 'https://chatgpt.com/codex/settings/usage' },
    ],
  },
  gemini: {
    title: mark('Set up Gemini CLI'),
    download: { run: 1, hint: mark('Installs it with npm (needs Node.js; see the guide)') },
    intro: mark("Google's open-source coding agent for the terminal. Tally reads its local logs once it has been used."),
    steps: [
      NODE_STEP,
      { text: mark('Install Gemini CLI.'), cmd: 'npm install -g @google/gemini-cli', run: true },
      { text: mark('Start it and choose "Sign in with Google", then finish in the browser. This is meant for the Google account of a Google AI Pro or Ultra plan.'), cmd: 'gemini', run: true },
      { text: mark('Or use an API key: create one in Google AI Studio, save it as GEMINI_API_KEY (replace your-key), open a new terminal and run gemini.'), cmd: 'setx GEMINI_API_KEY "your-key"' },
    ],
    notes: [
      mark('Which Google accounts can use "Sign in with Google" has changed over time. If it is refused, use an API key or check the official authentication page.'),
      mark("An API key is a password: don't share it or commit it to a repository."),
    ],
    links: [
      { label: mark('Installation'), url: 'https://geminicli.com/docs/get-started/installation' },
      { label: mark('Sign-in options'), url: 'https://geminicli.com/docs/get-started/authentication/' },
      { label: mark('Get an API key'), url: 'https://aistudio.google.com/apikey' },
    ],
  },
  cursor: {
    title: mark('Set up Cursor'),
    download: { url: 'https://cursor.com/download', hint: mark('Opens the official download page') },
    intro: mark("An AI code editor. Tally shows when it is installed and last used; its usage lives on Cursor's servers."),
    steps: [
      { text: mark('Download Cursor for Windows and run the installer.') },
      { text: mark('Open Cursor and sign in with your Cursor account (or create one).') },
      { text: mark('See your plan and usage on the Cursor dashboard.') },
    ],
    links: [
      { label: mark('Download'), url: 'https://cursor.com/download' },
      { label: mark('Dashboard'), url: 'https://cursor.com/dashboard' },
    ],
  },
  windsurf: {
    title: mark('Set up Windsurf'),
    download: { url: 'https://windsurf.com/download/editor', hint: mark('Opens the official download page') },
    intro: mark("An AI code editor. Tally shows when it is installed and last used; its usage lives on Windsurf's servers."),
    steps: [
      { text: mark('Download Windsurf for Windows from its website and run the installer.') },
      { text: mark('Open Windsurf and sign in with your Windsurf account (or create one).') },
      { text: mark('See your plan and usage on the Windsurf usage page.') },
    ],
    links: [
      { label: mark('Download'), url: 'https://windsurf.com/download/editor' },
      { label: mark('Usage'), url: 'https://windsurf.com/subscription/usage' },
    ],
  },
  ollama: {
    title: mark('Set up Ollama'),
    download: { url: 'https://ollama.com/download', hint: mark('Opens the official download page') },
    intro: mark('Runs AI models on this computer. Tally uses it for smart search and weekly summaries without sending anything out.'),
    steps: [
      { text: mark('Install Ollama (or download OllamaSetup.exe from ollama.com).'), cmd: 'winget install --id Ollama.Ollama -e', run: true },
      { text: mark('Ollama starts in the background and shows in the tray. Then download a chat model.'), cmd: 'ollama pull llama3.2', run: true },
      { text: mark('For smart search in Sessions, also download the embedding model Tally uses.'), cmd: 'ollama pull nomic-embed-text', run: true },
      { text: mark('Back in Tally, press "Check again" on the Ollama card.') },
    ],
    notes: [mark('Models take several GB of disk; bigger models need more memory.')],
    links: [
      { label: mark('Download'), url: 'https://ollama.com/download' },
      { label: mark('Windows docs'), url: 'https://docs.ollama.com/windows' },
    ],
  },
  anthropic: {
    title: mark('Get an Anthropic Admin API key'),
    intro: mark("Lets Tally read your organization's API cost. It is read-only in Tally."),
    steps: [
      { text: mark('Open the Claude Console. Admin keys need an organization: individual accounts can set one up in Settings → Organization.') },
      { text: mark('Create an Admin API key (it starts with sk-ant-admin01-) and copy it.') },
      { text: mark('In Tally, press Connect on the Anthropic card and paste it. It is stored encrypted on this computer.') },
      { text: mark('For the weekly summary with the Anthropic API, a regular API key (sk-ant-api…) is used instead, from Settings → API keys.') },
    ],
    notes: [mark('Cost data can lag several hours, so "today" may be incomplete.')],
    links: [
      { label: mark('Claude Console'), url: 'https://platform.claude.com' },
      { label: mark('Usage and cost docs'), url: 'https://platform.claude.com/docs/en/api/usage-cost-api' },
    ],
  },
  openai: {
    title: mark('Get an OpenAI admin key'),
    intro: mark("Lets Tally read your organization's API cost. A normal API key can't read costs."),
    steps: [
      { text: mark('Sign in to the OpenAI platform as an Organization Owner.') },
      { text: mark('Go to Settings → Organization → Admin keys and create a key. It is shown only once, so copy it then.') },
      { text: mark('In Tally, press Connect on the OpenAI card and paste it. It is stored encrypted on this computer.') },
    ],
    links: [
      { label: mark('Admin keys'), url: 'https://platform.openai.com/settings/organization/admin-keys' },
      { label: mark('Usage'), url: 'https://platform.openai.com/usage' },
    ],
  },
  openrouter: {
    title: mark('Get an OpenRouter key'),
    intro: mark('Tally reads the usage and limit of the key you add.'),
    steps: [
      { text: mark('Sign in to OpenRouter and open Keys.') },
      { text: mark('Create a key (optionally with a spending limit) and copy it.') },
      { text: mark('In Tally, press Connect on the OpenRouter card and paste it. It is stored encrypted on this computer.') },
    ],
    links: [
      { label: mark('Keys'), url: 'https://openrouter.ai/settings/keys' },
      { label: mark('Activity'), url: 'https://openrouter.ai/activity' },
    ],
  },
};

// The regular-key guide of the weekly summary reuses the Anthropic one.
GUIDES.claudeapi = GUIDES.anthropic;

// Only plain, fixed commands may be started from Tally.
const SAFE_CMD = /^[a-z0-9 .@/:=_-]+$/i;

// The guides in the language of the app.
function list() {
  return Object.fromEntries(Object.entries(GUIDES).map(([id, g]) => [id, {
    ...g,
    title: tr(g.title),
    intro: tr(g.intro),
    steps: g.steps.map((s) => ({ ...s, text: tr(s.text) })),
    notes: (g.notes || []).map((n) => tr(n)),
    links: (g.links || []).map((l) => ({ ...l, label: tr(l.label) })),
    ...(g.download ? { download: { ...g.download, hint: tr(g.download.hint) } } : {}),
  }]));
}

function guideLinks() {
  return [...new Set(Object.values(GUIDES).flatMap((g) => [
    ...(g.links || []).map((l) => l.url),
    ...(g.download && g.download.url ? [g.download.url] : []),
  ]))];
}

// What the Download button of a tool does: open its official page, or run its install step.
function downloadAction(id) {
  const g = Object.prototype.hasOwnProperty.call(GUIDES, id) ? GUIDES[id] : null;
  const d = g && g.download;
  if (!d) return null;
  if (d.url) return { type: 'url', url: d.url };
  const cmd = runnableCommand(id, d.run);
  return cmd ? { type: 'run', index: d.run, cmd } : null;
}

// The command of step `index` in guide `id`, if it may be run; otherwise null.
function runnableCommand(id, index) {
  const g = Object.prototype.hasOwnProperty.call(GUIDES, id) ? GUIDES[id] : null;
  const step = g && Number.isInteger(index) ? g.steps[index] : null;
  return step && step.run && SAFE_CMD.test(step.cmd) ? step.cmd : null;
}

module.exports = { GUIDES, list, guideLinks, runnableCommand, downloadAction, SAFE_CMD };
