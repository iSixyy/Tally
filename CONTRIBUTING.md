# Contributing

Thanks for helping improve Tally!

## Setup

```bash
git clone https://github.com/iSixyy/tally.git
cd tally
npm ci
npm start
```

Requires Node.js 22+ and Windows 10/11 for running the app. Tests and lint also run on Linux.

## Before opening a pull request

```bash
npm run check   # ESLint + unit tests
```

- Keep pull requests focused: one change per PR.
- Logic in `src/core` should come with tests in `test/`. Tests must use temporary folders and never touch a real `~/.claude`.
- Never commit tokens, emails or screenshots with personal data.
- Every text people read goes through `tr('…')` (`trn` for one or several), with the English as the key, and its Spanish goes in `src/i18n/es.js`. In `index.html`, add `data-tr`. Dates, numbers and prices come from `src/core/i18n.js`. `test/i18n.test.js` says what is missing.
- If you change behaviour users will notice, update `README.md` and `CHANGELOG.md` under an `Unreleased` heading.

CI runs lint, tests on Windows and Linux, a Windows packaging build, and dependency review. All checks must pass before merging.

## Project layout

| Path | What it does |
|---|---|
| `src/main.js` | Electron main process: window, tray, IPC, notifications, terminal launcher |
| `src/core/api.js` | Usage and profile endpoints, token renewal, plan detection |
| `src/core/monitor.js` | One monitor per account: polling, live activity, snapshots |
| `src/core/localUsage.js` | Incremental parser for Claude Code transcripts |
| `src/core/lines.js` | Reads only the wanted lines of a big file, for chats of over 100 MB |
| `src/core/projects.js` | Folders an account has used, for the "Open Claude Code" picker |
| `src/core/chat/` | Chats inside Tally: the Claude Code and API engines, the model catalogue, budgets and compaction |
| `src/core/sharing.js` | Shared chat history (junctions, merge, backup) |
| `src/core/store.js` | Account list, settings and cache |
| `src/core/i18n.js`, `src/i18n/` | The language of the app: `tr()`, dates, numbers and prices, and one file of texts per language |
| `src/renderer/` | The UI (plain HTML/CSS/JS, no build step) |
| `src/renderer/pixel.js`, `pixel.css` | The pixel kit: icons and tally meters drawn from text grids, colors, type and shared components |
| `src/renderer/mascot.js` | Tally the lemur, and `Mascots.add()` for new mascots |
| `src/renderer/scene.js` | The savannah on the Overview |

## Releasing (maintainers)

1. Bump `version` in `package.json` and add a section to `CHANGELOG.md` (through a pull request).
2. After it is merged, publish the release from `main`:
   ```bash
   node scripts/release-notes.js v1.2.3 > notes.md
   gh release create v1.2.3 --target main --title "Tally v1.2.3" --notes-file notes.md
   ```
3. The **Release** workflow builds the installer, `Tally.exe` and `SHA256SUMS.txt` from that tag and attaches them to the release.
