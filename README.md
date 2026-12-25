# Tally

[![CI](https://github.com/iSixyy/tally/actions/workflows/ci.yml/badge.svg)](https://github.com/iSixyy/tally/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/iSixyy/tally)](https://github.com/iSixyy/tally/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A desktop app for Windows that monitors several Claude Code subscription accounts side by side. It shows each account's plan, live session and weekly usage, and local token activity. It can also give all your accounts one shared chat history.

> **Unofficial.** Tally is a community project and is not affiliated with or endorsed by Anthropic. It reads the same usage data Claude Code shows in `/usage`. It does not change, raise or get around any limit. Use it within [Anthropic's terms](https://www.anthropic.com/legal/consumer-terms).

## Install

Download the latest build from **[Releases](https://github.com/iSixyy/tally/releases/latest)**:

| File | Best for |
|---|---|
| `Tally-Setup-x.y.z.exe` | Installing it like any app: smaller download, Start Menu shortcut, uninstaller. |
| `Tally.exe` | No install: keep the file wherever you like and open it. It is bigger (not compressed), so it opens in about a second. To update, quit Tally from the tray icon and replace the file. |

Both are the same app. Accounts, settings and chats are stored outside the program, so you can switch between them at any time and keep everything.

Requirements: Windows 10 or 11, and [Claude Code](https://docs.claude.com/en/docs/claude-code) signed in with a Claude subscription.

The builds are not code-signed yet, so SmartScreen may warn on first launch. Choose **More info → Run anyway**. Each release includes `SHA256SUMS.txt` to verify the download.

## What it does

- **Detects each account's plan** (Pro, Max 5x, Max 20x, Team, Enterprise) from the account profile.
- **Shows live limits:** the current 5-hour session and the weekly limit, plus any per-model weekly limits, with reset countdowns. These come from the same endpoint Claude Code's `/usage` uses.
- **Shows real-time local activity:** it watches each account's transcripts (`<config>/projects/**/*.jsonl`). When you work in Claude Code, the token counts update within a second. Limits are checked at most every 5 minutes, because Anthropic refuses more frequent checks.
- **Tray icon and alerts:** the tray icon ring shows your highest usage. Desktop notifications fire at your threshold, at 95% and at 100%.
- **Interactive charts:** hover any bar, ring, sparkline or limit bar to see exact values, the token breakdown and reset times.
- **Opens Claude Code in the folder you choose:** "Open Claude Code" asks which folder to work in. It lists the folders this account has already used, with their chat count and last use, and you can also browse for one. Claude Code saves chats per folder, so the same folder keeps its history. You can start a **New chat**, **Continue last** (`claude --continue`) or **Pick a chat** (`claude --resume`).
- **Works inside Claude Code:** add the Tally MCP server so Claude can check your limits, saved chats and activity, and turn on a status line that shows each terminal's account and usage.
- **Sync configuration between accounts:** copy settings, MCP servers, agents, commands and skills from one account to others, with a preview, backups and undo.
- **Library:** save and reuse prompts and CLAUDE.md templates across projects.
- **Hand off a chat:** turn any saved chat into a clean Markdown summary to continue it in Cursor, Codex or another assistant.
- **Lists your saved chats:** the Sessions page shows them with their name, folder, size and last use, and which ones are open now and in which account. **Continue** opens the chat in its folder with the account you choose (`claude --resume`). With shared history, any account can continue any chat. A chat belongs to the account that started it: with another one, Claude Code continues in a copy, which Tally lists under the original. If you remove the account of the original, the copy takes its place and the original stays one click away. You can also copy the command and folder of a chat, or export the list to a `.txt`.

## Pace, cost and alerts

- **Pace forecast:** cards and the account page show when a limit would reach your alert level at the current pace. With *Pace warnings* on, you get a notification before it happens (45 minutes ahead for the session, a day ahead for the week).
- **API-equivalent cost:** what the local tokens of each account would cost on the Anthropic API (prices in `src/core/pricing.js`, with their date). Subscriptions are not billed per token.
- **Limits history:** each limit check is saved for 60 days in `%APPDATA%Tallylimits-history.json` and charted on the account page.
- **Model switch:** per account and off by default. Past the threshold you choose, new sessions of that account use Sonnet until the weekly reset. Tally edits only the `model` key of that account's `settings.json`, keeps a `settings.json.tally-backup`, and puts the previous value back after the reset.
- **Phone alerts:** Settings → Phone alerts, with a Telegram bot (token and chat id) or a Discord webhook. Secrets are encrypted with Windows before they are saved.
- **Updates:** Tally checks GitHub releases and offers the update in a banner. Every download is checked against `SHA256SUMS.txt` before it runs.

Tally never switches accounts on its own. Project accounts, the tray menu and the quick switch shortcut only open Claude Code with the account you pick.

## Chats inside Tally

Tally can run your chats itself, so it controls how much of each conversation is re-read.

- **Claude Code engine (default):** Tally starts your own installed `claude` CLI in headless mode for the chosen account and folder. It uses that account's own sign-in, exactly like a terminal would; Tally never reads or sends your tokens. Use it for personal work with your own Claude Code.
- **API engine (optional):** with an Anthropic API key from the AI Hub. Billed per token on your API account. Tools are read-only (read files, search code, list files) and run by Tally inside the chat folder.
- **Context budget:** each reply shows new vs re-read tokens. Past the budget, Tally summarizes the chat with a cheap model and continues in a fresh session seeded with the summary.
- **Branches:** side questions start a small chat with only the context they need.

Tally does not use a subscription outside Claude Code itself and never switches accounts on its own.

## How accounts work

Each account is its own Claude Code config folder:

| Account | Folder |
|---|---|
| Main (default) | `%USERPROFILE%\.claude` |
| Added from Tally | `%USERPROFILE%\.claude-accounts\<name>` |
| Imported | any folder you pick |

**Add account → Sign in new account** creates the folder and opens a terminal running `claude auth login`. Tally picks up the account as soon as the login finishes.

To use an account by hand:

```
set CLAUDE_CONFIG_DIR=%USERPROFILE%\.claude-accounts\work
claude
```

## Shared chat history

This is on by default (Settings → Chat history). Every account's chat folders are directory junctions that point to the main account's folders in `%USERPROFILE%\.claude`:

- `projects` (the chats)
- `file-history` (rewind checkpoints)
- `todos`
- `plans`

After switching accounts, **Continue last** and **Pick a chat** show the same conversations.

- When an account is linked, its existing chats are merged into the shared history. Nothing is deleted. If two files clash, the newer one is kept and the older one goes to `%USERPROFILE%\.claude\tally-merge-backups\`.
- Turning sharing off gives the other accounts empty chat folders again. The shared chats stay with the main account.
- Prompt history (↑ in the terminal) and per-folder permissions stay per account.
- Transcripts don't record which account sent each message. So with shared history, local token counts are shown once for the whole group, marked **shared**. Each account's limits (session and weekly %) are still its own. "Live" is based on that account's own limits going up.
- Close Claude Code windows before turning sharing on or off. Files that are in use can't be moved.

## Development

```bash
npm ci
npm start        # run the app
npm run check    # lint + unit tests
npm run dist     # build the installer and Tally.exe into dist/
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the project layout and the release process.

## Privacy and tokens

- Tokens are read from each folder's `.credentials.json` and stay in the main process. They are only sent to `api.anthropic.com` and `platform.claude.com`.
- If an account's access token has **expired**, Tally renews it and writes the new tokens back so Claude Code keeps working. You can turn this off in Settings; Claude Code then renews it the next time you use that account.
- App data (account list, settings, last known usage) is stored in `%APPDATA%\tally\tally.json`.
- Removing an account from Tally never deletes its folder or signs it out.

## How much did it cost to build Tally?

Just for fun: Tally was built in conversation with Claude Code, so we measured it with Tally itself. The count covers December 22–25, 2026: the main sessions plus the subagents that built features in parallel.

| | Tokens |
|---|---:|
| New input | 1.6K |
| Output | 899K |
| Cache write | 7.7M |
| **Cache read (context re-read)** | **402.8M** |
| **Total** | **411.4M** |

That is **740 model replies**, almost all on Claude Opus 5.5. On the Anthropic API it would have cost about **$137 USD**. It was actually built on Claude Code Pro subscriptions, so nothing was billed per token.

**98% of those tokens were the model re-reading context it had already seen.** That re-reading is the waste Tally's chats are built to cut.

> These numbers are a lower bound. The logs of some early subagents are incomplete, and the work kept going after this count.

## License

[MIT](LICENSE)
