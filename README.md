<img src="build/logo.svg" alt="" width="96" height="96">

# Tally

[![CI](https://github.com/iSixyy/tally/actions/workflows/ci.yml/badge.svg)](https://github.com/iSixyy/tally/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/iSixyy/tally)](https://github.com/iSixyy/tally/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A Windows desktop app for people who use Claude Code every day. It does two things:

- **Watches your accounts.** Plan, live session and weekly limits, and token activity for every Claude Code subscription account you have, side by side.
- **Runs lean chats.** Talk to Claude inside Tally with the exact model and effort you choose, on your own Claude Code, while Tally keeps each message from re-reading more context than it needs.

> **Unofficial.** Tally is a community project and is not affiliated with or endorsed by Anthropic. It shows the same usage data as `/usage` in Claude Code. It does not change, raise or get around any limit, and it never switches accounts on its own. Use it within [Anthropic's terms](https://www.anthropic.com/legal/consumer-terms).

**Contents:** [Install](#install) · [Chat](#chat) · [Accounts and limits](#accounts-and-limits) · [Working with Claude Code](#working-with-claude-code) · [Token saving](#token-saving) · [AI Hub](#ai-hub) · [Tally, the lemur](#tally-the-lemur) · [How accounts work](#how-accounts-work) · [Shared chat history](#shared-chat-history) · [Privacy](#privacy-and-tokens) · [Development](#development) · [What it cost to build](#how-much-did-it-cost-to-build-tally)

## Install

Download the latest build from **[Releases](https://github.com/iSixyy/tally/releases/latest)**:

| File | Best for |
|---|---|
| `Tally-Setup-x.y.z.exe` | Installing it like any app: smaller download, Start Menu shortcut, uninstaller. |
| `Tally.exe` | No install: keep the file wherever you like and open it. It is bigger because it is not compressed. |

Both are the same app. Accounts, settings and chats are stored outside the program, so you can switch between them at any time and keep everything. Tally checks GitHub for new releases and offers them in a banner; every download is checked against `SHA256SUMS.txt` before it runs.

You need Windows 10 or 11, and [Claude Code](https://docs.claude.com/en/docs/claude-code) signed in with a Claude subscription. If several copies of Claude Code are installed, the Chat page uses the newest one.

The builds are not code-signed yet, so SmartScreen may warn on first launch. Choose **More info → Run anyway**.

Tally speaks English and Spanish. It starts in the language of Windows, and you can change it in Settings → **Language**.

## Chat

Pick an account and a folder, and write. Every account that shares its [chat history](#shared-chat-history) sees the same chats: switch the account at the top and the open chat continues with it, with all its context. Tally never switches by itself. Chats are grouped by project folder, and the chats you already have in Claude Code are listed too: write in one to continue it. Claude Code runs hidden in the background, so no terminal opens. If the chat is open in a terminal at that moment, Tally continues in a copy with the whole history and leaves that window alone.

### Model and effort

- **Model:** the menu lists the models Claude Code offers *that account*, by exact version (for example Opus 5.6, Sonnet 5.5 or Haiku 5.5). Tally asks Claude Code for the list, which uses no tokens, so there is no built-in list to go out of date. New chats start with the model set in your Claude Code settings.
- **Effort:** choose from the levels the model supports, or leave it on Default for the model's own. The higher the level, the longer Claude thinks before each step: answers take longer and use more tokens. Models without an effort setting, such as Haiku 4.5, don't show the control.
- You can change both in the middle of a chat. What Tally shows is what Claude Code reports it is using, and every answer is labelled with the model that wrote it.

- **Mode:** who approves what. **Ask** checks with you before commands and edits, **Accept edits** only before commands, **Auto** lets Claude Code decide and block risky actions (on models that support it), and **Plan** only reads and proposes a plan for you to approve.

### Files, pictures and editing

- **`/`** at the start of a message lists the commands and skills of Claude Code, of the project and your own, the prompts of your Library, and Tally's actions, such as `/compact` or `/model`.
- **`@`** lists the files and folders of the project, so Claude opens the ones you name. It leaves out what `.gitignore` ignores and private files such as `.env`.
- **Attach** images, PDFs and text or code files with the paper clip, by dropping or by pasting. If the chosen model can't read a file, such as an `.mp3`, Tally says so and lists what it accepts.
- **Pictures and videos** that Claude makes or names show in the chat. Click one to see it full size, zoom, copy it or show it in its folder.
- **Edit** a message you sent to go back to that point and continue from there. Files Claude already changed are not undone.

### How Claude answers

- **Answers** (in the composer, and per chat): **Normal** leaves the length to Claude. **Brief** asks for short answers, only the changed lines of a file as a diff, and filtered command output. **Thorough** asks for the reasoning and the trade-offs, and whole changed files.
- **Custom rule…** adds one rule to the start of a chat, for example "refactor it, but do not touch the API". It takes priority over the style. Remove it from the same menu.
- In Claude Code chats, Brief answers also ask Claude to hand broad searches to a subagent and keep only its short answer.

### While Claude works

- A status line says what is happening: waiting, thinking, writing, using a tool, or retrying when the service is busy.
- When Claude needs permission to run a command or change a file, the chat asks you: **Allow**, **Allow in this chat** or **Deny**. **Allow in this chat** runs that one tool without asking again, in that chat only. Take it back with **Ask again for these tools** in the mode menu. Plan approvals are never allowed this way.
- **Changed files:** each file Claude changes has a row with its path and the lines added and removed, also when a command or a subagent changed it. Click it to see those lines. From there you can open the file at that place in VS Code, Cursor, Windsurf or VSCodium, show it in its folder or copy its path. Commands, readings and searches share one line above the files, which opens too.
- **Queue:** a message written while Claude answers waits in a queue and is sent in order when the answer ends. **Send now** sends the queue at once, and **Discard** drops it. If you press **Stop**, the queue waits for you. What you write while a chat is compacted because you asked for it waits the same way.
- **Notifications:** when Claude finishes, stops with an error or needs a permission in a chat you are not looking at, Windows tells you. You can allow or deny from the notification: **Allow** is there when the whole request fits in it. Turn them off in Settings → **Chat notifications**.
- **Cache countdown:** next to the text box, how long Claude's prompt cache still holds the chat: an hour after each message on a subscription, five minutes on the API. After that the next message costs much more, so Tally asks first, with **Compact first**, **Send anyway** or **Cancel**.
- **Stop** ends the answer and keeps what was written.
- **Subagents:** when Claude hands work to subagents, the chat header shows how many, next to the context meter. Click it to see what each one spent (tokens, tool calls, time, model and the API-equivalent cost), how it worked step by step, the task it was given and its answer. Subagents also show up when a chat is opened again.

### Finding and exporting

- **Ctrl+K**, on any page, goes to a chat, an account, a folder, a page or a setting when you type part of its name.
- **Find in this chat** (Ctrl+F, or the search button in the header): the newest match is shown first, with arrows to step through the others. Esc closes it.
- **Export** (the download button in the header) saves the chat as a Markdown file: your messages, Claude's answers with the model that wrote them, and the tools it used by name.

### Keeping context small

- **Context meter:** each reply shows how much was new and how much was re-read, against a budget of 120K tokens.
- **Warning at 80%:** the chat says once that it is near its budget, before it compacts.
- **Compaction:** a cheap model writes a summary and the chat continues in a fresh session that starts from it. It happens when you press Compact, and by itself once a chat past its budget has gone four minutes without a message. Before that, your messages go at once, with the whole chat; if you write while Tally compacts by itself, it stops and your message goes first. The summary stays editable: **Review summary** lets you correct it until your next message uses it.
- **Local summaries and titles:** with the summarizer set to Ollama, a model on this computer writes the summaries and the titles of new chats, so they use none of your Claude limits. If Ollama does not answer, Claude writes the summary and the chat says so.
- **Branch:** ask a side question from any answer in a new chat that carries only a short summary and that message.

### Engines

| | Claude Code (default) | Anthropic API (optional) |
|---|---|---|
| Runs on | Your installed `claude` CLI, with the account's own sign-in | Your API key, added on the AI Hub |
| Billing | Your subscription's limits | Per token on your API account |
| Models | The ones Claude Code offers the account | The ones the Models API lists for your key |
| Tools | Claude Code's own, asking you for permission | Read-only: read files, search code, list files |

## Accounts and limits

- **Plan detection:** Pro, Max 5x, Max 20x, Team and Enterprise, read from the account profile.
- **Live limits:** the 5-hour session, the weekly limit and any per-model weekly limits, with reset countdowns. They are checked at most every 5 minutes, because Anthropic refuses more frequent checks.
- **Local activity:** token counts from each account's transcripts, updated within a second while you work.
- **Tray icon and alerts:** the tray icon is a tally of your highest usage, with a stroke for every 20%. Notifications fire at your threshold, at 95% and at 100%, and can also go to a Telegram bot or a Discord webhook.
- **Pace forecast:** when a limit would reach your alert level at the current pace, with an optional warning before it happens.
- **API-equivalent cost:** what the local tokens would cost on the Anthropic API. Subscriptions are not billed per token.
- **Limits history:** 60 days of limit checks, charted on the account page.
- **Model switch** (per account, off by default): past the weekly threshold you choose, new sessions of that account use Sonnet until the weekly reset. Tally edits only the `model` key of that account's `settings.json`, keeps a backup and puts the previous value back.

## Working with Claude Code

- **Open Claude Code in a folder:** pick a folder the account has used, or browse for one, then start a new chat, continue the last one or pick a chat. A folder can have its own default account, and the tray menu and an optional global shortcut open Claude Code too.
- **Sessions:** find, rename, continue or export your saved chats, and see which ones are open and in which account. Smart search finds chats by meaning with a local Ollama model.
- **Hand off a chat:** turn a saved chat into a Markdown summary to continue in Cursor, Codex or another assistant.
- **Tally MCP server:** lets Claude check your limits, saved chats and activity, and search your indexed projects.
- **Status line:** shows each terminal's account and usage.
- **Sync configuration:** copy settings, MCP servers, agents, commands and skills between accounts, with a preview, backups and undo.
- **Library:** reusable prompts and CLAUDE.md templates.

## Token saving

- **Project memory:** a short note per project, sent at the start of each Tally chat so Claude doesn't re-read the repository.
- **Code index:** a local index of a project that Claude Code searches through the Tally MCP server, getting snippets instead of whole files. It skips `.gitignore`d, binary, large and private files such as `.env` and keys.
- **Model suggestion:** while you write the first message, Tally suggests a lighter or stronger model, and the effort that fits it, from simple rules that know English and Spanish. It never changes your choice unless you press **Use it**.
- **Brief answers and diffs:** see [How Claude answers](#how-claude-answers).
- **Pictures at 1568 px:** Tally resizes each picture you attach to 1568 px on its long edge before sending. On models that read high-resolution images, a bigger picture costs more tokens (up to 4,784 per picture); on other models the resize mainly makes the upload smaller.
- **Local summaries and titles:** see [Keeping context small](#keeping-context-small).
- **Savings** (Activity page): what the prompt cache saved, and an estimate of what compaction and branches avoided.
- **Waste report** (Activity page): how much of your recent chats was old context read again, and what to do about it.
- **Ways to save tokens** (Activity page): six things you can do on purpose, each with what Tally already does for it. Its switch turns local summaries on or off.

## AI Hub

- **Other coding tools:** Codex CLI, Gemini CLI, Cursor and Windsurf, with setup guides and download buttons.
- **API spend:** today's and this month's cost with your own Anthropic, OpenAI or OpenRouter keys.
- **Local models:** what Ollama has installed and loaded.
- **Weekly summary:** what you worked on this week, written when you ask, by a local model or the Anthropic API.

## Tally, the lemur

The ring-tailed lemur in the app keeps count with its tail: each of the five dark rings lights up for every 20% of the limit it is watching. In a chat it also shows what Claude is doing, and raises a hand when Claude needs your permission. To hide it, turn off **Settings → Show Tally**.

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
- `todos` and `tasks` (task lists)
- `plans`

After switching accounts, **Continue last** and **Pick a chat** show the same conversations.

- When an account is linked, its existing chats are merged into the shared history. Nothing is deleted. If two files clash, the newer one is kept and the older one goes to `%USERPROFILE%\.claude\tally-merge-backups\`.
- Turning sharing off gives the other accounts empty chat folders again. The shared chats stay with the main account.
- Prompt history (↑ in the terminal) and per-folder permissions stay per account.
- Transcripts don't record which account sent each message. So with shared history, local token counts are shown once for the whole group, marked **shared**. Each account's limits (session and weekly %) are still its own. "Live" is based on that account's own limits going up.
- Close Claude Code windows before turning sharing on or off. Files that are in use can't be moved.

## Privacy and tokens

- Sign-in tokens are read from each account's `.credentials.json` and stay in the main process. They are only sent to `api.anthropic.com` and `platform.claude.com`, to read your usage and renew the sign-in. Chats never use them: Claude Code signs in by itself.
- To notice that someone else signed in to an account folder, Tally keeps a short one-way code of who it was. It can't be turned back into an account.
- If an account's access token has **expired**, Tally renews it and writes the new tokens back so Claude Code keeps working. You can turn this off in Settings; Claude Code then renews it the next time you use that account.
- API keys, bot tokens and webhooks are encrypted with Windows before they are saved, and each one is only sent to its own service.
- **Show in Discord** is off by default. When it is on, Tally tells the Discord app on this computer whether Claude is working in a Tally chat and with which model and effort, and your Discord profile shows it. Chats, folders, accounts and usage are never shared.
- Tally keeps its data in `%APPDATA%\Tally`. Chats that run on Claude Code are saved by Claude Code in the account's own folder.
- To show what a command changed, Tally compares the files of the project before and after it, in memory and only while Claude works. The lines that changed are saved with the chat in Tally's data folder and are deleted with it.
- Removing an account from Tally never deletes its folder or signs it out.

## Development

```bash
npm ci
npm start        # run the app
npm run check    # lint + unit tests
npm run dist     # build the installer and Tally.exe into dist/
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the project layout and the release process.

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

[MIT](LICENSE). The pixel fonts, Jersey 10 and Departure Mono, are under the SIL Open Font License; their texts are in `src/renderer/fonts/`.
