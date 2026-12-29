# Changelog

All notable changes to Tally are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.14.0] - 2026-12-29

Chats that wait less, and the logo of Tally back on the taskbar.

### Changed
- **Messages no longer wait for a compaction.** A chat past its budget was compacted right after each answer, so what you wrote next waited for the summary, often 10 to 40 seconds, and then Claude had to read its files again. Now Tally compacts it once you have not written for four minutes. If you write while it does, it stops and your message goes first. The chat also shows when it is being compacted.
- The first message to a chat that was closed goes out about a second sooner. Before starting, Tally asked Windows about every Claude Code that was running; now it only does so if one of them has that same chat open.
- The effort menu says how fast or slow each level is.

### Fixed
- In Spanish, a queued message stayed paused if its turn came while the chat was being compacted, and one written at that moment went back to the text box. Now it waits and is sent by itself, in any language.
- Pressing **Stop** with nothing in the queue no longer pauses the messages you queue later.
- A chat that began in Tally and is also open in a terminal now continues in its own copy, as chats that began in Claude Code already did. Both windows were writing to the same session.
- The taskbar and the notifications show the name and the logo of Tally again, not the ones of Electron. It happened on computers where Tally was also run from its source code: Windows took both for the same app. Now they are two different ones, and Tally puts it right by itself when it opens.

## [1.13.2] - 2026-12-28

Fixes: accounts that changed hands while Tally was closed, the keyboard focus, and texts about models that were only in English.

### Fixed
- If you signed in to an account folder as someone else while Tally was closed, it no longer opens with the email, plan and limits of the previous person, and a wait that Anthropic gave to that person no longer counts for you.
- The keyboard focus stays on its button when new data arrives, and goes back to it when you close a dialog. It was lost each time that part of the page was drawn again, every few seconds while Claude worked.
- In Spanish, the descriptions in the model menu are in Spanish too, with prices written the Spanish way.
- The model menu no longer runs past the right edge of the window.
- **Model suggestion** also understands messages written in Spanish. It only knew English words, so it took almost any request in Spanish for a simple one and suggested Haiku, also for difficult work.

## [1.13.1] - 2026-12-28

Two fixes: the Start menu shortcut of the single-file version, and the email and plan shown after signing in as someone else.

### Fixed
- After signing in to an account folder as someone else, the new email and plan show at the next check instead of up to 30 minutes later.
- The "Tally" shortcut in the Start menu now opens the `Tally.exe` you keep. It pointed at a temporary folder and stopped working when Tally was closed.

## [1.13.0] - 2026-12-28

See which files Claude changes, line by line. Tally also speaks Spanish, works lighter, and no longer deletes chats when two folders are linked.

### Added
- **The files Claude changes** have a row each in the chat, with their path and the lines added and removed. Click one to see those lines, and from there open the file in your code editor at that place, show it in its folder or copy its path. It covers edits, what commands and subagents change, and files that are new, deleted or moved, and it is still there when you open the chat again. The question before an edit shows the same lines.
- **Spanish:** the whole app, with its tray menu, notifications, setup guides and exports, and dates, numbers and prices written the Spanish way. Tally starts in the language of Windows. Change it in Settings → **Language**; it takes effect at once.
- **Chat notifications:** Windows tells you when Claude finishes, stops with an error or needs a permission in a chat you are not looking at. You can allow or deny from the notification.
- **`/` in the text box** lists the commands and skills of Claude Code, of the project and your own, the prompts of your Library and Tally's actions.
- **`@` in the text box** lists the files and folders of the project.
- **Ctrl+K** goes to any chat, account, folder, page or setting.
- **Cache countdown** next to the text box: how long the next message still finds the chat in Claude's prompt cache.

### Changed
- **Commands, readings and searches** share one gray line that opens, so the files stand out.
- **Smoother and lighter.** While Claude works in a long chat, Tally needs about a quarter of the processor it did, and each step of Ctrl and + or - takes about half the time. Long blocks of code no longer slow down while they are written, long chats open in about half the time, and counting your activity when Tally starts is over three times faster.
- The question before writing to a cold chat uses the time that Claude gives with each answer, an hour on a subscription, in place of a fixed five minutes.
- The buttons under the text box make room for longer names instead of overlapping.

### Fixed
- **Shared chat history could delete chats.** If the folder of an account and the main Claude folder were the same place through a link (for example, `~/.claude` linked to `~/.claude-work`), Tally merged the chats into themselves and deleted them. It now sees that they are already shared and leaves them alone.
- When a subagent that works in the background asks for a permission, the question stays until you answer it. It went away with the answer that started the subagent.
- The notes that Claude Code writes to itself when a subagent ends no longer show as messages of yours when a chat is opened again.
- In a small window, what Tally says on the Overview no longer covers the greeting.
- Lists and paragraphs no longer break into loose pieces for a moment while Claude writes them.

## [1.12.0] - 2026-12-28

A new look, drawn pixel by pixel, and Tally the lemur.

### Added
- **Tally, the mascot:** a ring-tailed lemur that keeps count with its tail. Each of the five dark rings lights up for every 20% of a limit. It is on the Overview, on top of the chat box, in dialogs and on the update notice, and in a chat it shows what Claude is doing: thinking, writing, using a tool or waiting for your permission. Turn it off in Settings → **Show Tally**.

### Changed
- **Pixel style on every page,** in place of the liquid glass: hand-drawn icons, pixel lettering for titles and numbers, and a savannah on the Overview that follows the time of day. The drawing stays sharp at any Windows scale.
- **Limits are counted in tally marks:** four strokes and the one that crosses them.
- **Tray icon:** a tally with a stroke for every 20% of your highest limit, in place of the ring.
- **Account colors:** eight new ones that are easier to tell apart, also with color blindness. Accounts that still had a default color move to the matching new one.
- Questions such as removing an account or deleting a chat open inside Tally, not in a Windows box.

### Fixed
- Escape closes a dialog the same way as a click outside it, and the focus goes back to where it was.
- The quick switch shortcut no longer replaces a dialog that is open.
- Closing the "Tally is ready" notice of the portable version keeps it closed.
- The text boxes for prompts and project memory open at their full height.

## [1.11.0] - 2026-12-26

Tally in your Discord profile.

### Added
- **Show in Discord** (Settings, off by default): your Discord profile shows that you use Tally, and the model and effort while Claude works in a Tally chat. It never shares chats, folders, accounts or usage.

## [1.10.1] - 2026-12-26

A new logo.

### Changed
- **New logo:** a tally mark, four strokes and the one that crosses them, in the app, its Windows icon, the installer and general notifications. The icon has its own drawing for small sizes. The tray keeps the ring that shows your highest usage.

## [1.10.0] - 2026-12-26

Subagents in the chat header, and the open Dependabot alerts fixed.

### Added
- **Subagents in the chat header:** a chip next to the context meter counts the subagents the chat started. Click it for a panel with what each one spent (tokens by kind, tool calls, time, model and the API-equivalent cost), how it worked step by step, the task it was given and its answer. A chat opened again shows the subagents Claude Code kept for it.

### Security
- Fixed the 20 open Dependabot alerts (18 in `tar`, 2 in `minimatch`) and the `semver` ReDoS reported by `npm audit`. They come from the build tools (`electron-builder`), so the installer does not contain them. `package.json` requires `tar` 8.2.1 or newer and, only under `app-builder-lib` and `@electron/universal`, raises `minimatch` and `semver`.

## [1.9.0] - 2026-12-26

Find, export, answers, a queue and clearer limits in chat.

### Added
- **Find in this chat** (Ctrl+F): the newest match first, with arrows to step through the others.
- **Export** a chat from its header as a Markdown file: your messages, Claude's answers with the model that wrote them, and the tools by name.
- **Answers:** Normal, Brief or Thorough for each chat. Brief gives short answers and diffs and filters command output; in Claude Code chats it also asks for subagents on broad searches. **Custom rule** adds one rule of your own, which takes priority.
- **Queue:** a message written while Claude answers waits and is sent in order. Send now or discard it.
- **Cold-cache warning:** after about five minutes idle, Tally asks before sending a long chat again at full price: Compact first, Send anyway or Cancel.
- **Allow in this chat** for a permission request, for that tool and that chat only. Take it back from the mode menu. Plan approvals are never allowed this way.
- **Review summary:** a compaction summary can be corrected until the next message uses it.
- **Warning at 80%** of the context budget, once, before the chat compacts.
- **Local summaries and titles:** with the summarizer on Ollama, a model on this computer writes them. If Ollama does not answer, Claude writes the summary and the chat says so.
- **Effort suggested with the model:** "Use it" applies both.
- **Ways to save tokens** on the Activity page: six methods, each with what Tally does for it, and the local summaries switch.

### Changed
- One list of current model ids (`core/pricing.js`) is used by the API engine, the weekly model and the AI Hub label.
- Pictures are resized to 1568 px on the long edge before sending (was 2000 px). The token estimate uses the image formula: about one token per 28 × 28 pixels, at most 4,784 per picture.

### Fixed
- Reopened chats showed compaction summaries empty, or with the whole summary as their label.

## [1.8.1] - 2026-12-25

### Fixed
- Chats are no longer tied to the account they started with. All accounts that share chat history see every chat, and the one you pick at the top runs it from the next message on, with the same context. Before, a chat kept using its first account and failed when that one was at its limit.
- Switching account keeps the open chat on screen.
- Task lists are now part of the shared history, in Tally and in the terminal.

## [1.8.0] - 2026-12-25

A smooth chat, auto mode, message editing, files and pictures.

### Added
- Permission modes per chat: Ask, Accept edits, Auto (Claude Code decides and blocks risky actions; only on models that support it) and Plan, with the plan shown as a document to approve.
- Edit a message you sent: the chat goes back to that point and continues with the new text and the same files. Files Claude already changed stay as they are. If the edit cannot be sent, the chat stays as it was.
- Attach images, PDFs and text or code files with the paper clip, by dropping or by pasting. What the chosen model cannot read is refused with the reason, and long text files are handed to Claude Code by path so it reads only the parts it needs.
- Pictures and videos in the chat: the ones a tool returns and the files Claude names show as thumbnails, and open in a full-size preview with zoom, copy and "show in folder".
- Savings panel on the Activity page: what the prompt cache saved (measured) and what compaction and branches avoided (estimate).
- Animations setting: follow Windows, always on, or off.

### Changed
- Long chats stay smooth: only the rows near the screen are drawn, and answers add to the page instead of redrawing it. In a chat of 300 messages, typing went from 16 to 165 frames per second and streaming from 10 to 164 on the test computer.
- New motion across the app: pages, cards, bars, rings, dialogs, menus and toasts.
- A chat over its context budget compacts before an edited message is sent. A small budget no longer causes a summary after every answer.
- One-hour cache writes are priced at 2x input in the API-equivalent cost.

### Fixed
- A short message no longer breaks into two lines.
- Changing model, effort or mode while Claude Code is starting is no longer lost.

## [1.7.1] - 2026-12-26

### Fixed
- Chats that are open in a Claude Code window can be used from Chat. Instead of asking you to close them, Tally continues in the background in a copy with the whole history, and the other window is not affected.

## [1.7.0] - 2026-12-26

Chat works with real models and real events: pick the exact model and effort, and answer permission requests from the chat.

### Added
- Exact models in Chat: the menu lists the models Claude Code offers the account, by version (Opus 5.6, Sonnet 5.5, Haiku 5.5…), instead of a fixed Opus / Sonnet / Haiku. With an API key it also lists the models of the Anthropic Models API.
- Effort in Chat: Auto or any level the model supports, for new chats and in the middle of one. Models without effort don't show it.
- A status line while Claude answers (waiting, thinking, writing, using a tool, retrying), a notice when the account is close to a limit, and the model that wrote each answer.

### Changed
- New chats start with the model set in your Claude Code settings. Existing Claude Code chats keep the model they were using instead of moving to Sonnet.
- When several copies of Claude Code are installed, Chat uses the newest one.

### Fixed
- Permission requests now reach the chat. Before, Claude Code denied every command or edit that needed approval without asking.
- Answers are no longer repeated while they grow, and tool cards, copy buttons and code blocks show as designed: the message renderer was never loaded in the app.
- Models that don't exist are refused with a clear message instead of failing later.
- Stopping an answer is no longer an error, a failed answer is reported once, and a Claude Code process that closes halfway no longer leaves the chat waiting forever.
- Leaving a chat while Claude works and coming back keeps its state and any pending permission request.
- Changing the model, renaming or compacting works on Claude Code chats you have not written in yet.
- Long paths and commands no longer push tool cards out of the window, and the chat title updates after the first message.
- API-equivalent cost of Opus 5.6 and Sonnet 5.6, which were priced as Opus 5 and Sonnet 5, and of cache reads on Fable 5.1.

## [1.6.0] - 2026-12-26

A redesigned Chat: one liquid-glass section with a layout that stays put, a sticky context meter, editable titles and much richer messages.

### Added
- Chat titles can be edited in place: double-click the title in the header or a chat in the list, use the pencil, or press F2. Enter saves, Esc cancels, an empty title keeps the old one.
- Chat message renderer: safe Markdown (headings, lists, task lists, quotes, tables, links shown as text), code blocks with a language label, line numbers, syntax highlighting, Copy and collapsing for long blocks, tool cards with an icon per tool, the key argument, status and a diff for edits, clear permission cards, an elegant compaction divider, error cards with Retry, and a cheap streaming view with a caret.
- Liquid glass design system: translucent frosted surfaces with a light edge and specular sheen, soft moving light behind the glass (paused when hidden, off with reduced motion), restyled title bar and sidebar, and reusable `lg-*` classes for the Chat redesign. Blur is limited to a few large layers so the app stays smooth.

### Changed
- The Chat page is one glass section with two panes that keep their place: chat history on the left, the conversation on the right. Choosing an account, a model or a folder happens in place (an account switcher, a model menu, a folder menu and a welcome card inside the conversation pane) instead of replacing the screen.
- The context meter is a compact ring in the conversation header that stays visible while you scroll, with the new / re-read / cache write / output split in its tooltip, a warning from 80% and an over-budget state.
- One model everywhere: the open chat's model, or the default for new chats, shown in the header and in the composer.
- The composer grows with your text (up to 8 lines), shows a rough token estimate and turns its send button into Stop while a reply is coming.
- The history list has folder icons, counts, remembered collapse, search over chats and folders, and rename/delete on hover; a "Jump to latest" button appears when you scroll up during a reply.

## [1.5.0] - 2026-12-26

Chats inside Tally that save tokens: Tally keeps every chat lean so each message re-reads as little as possible.

### Added
- Chat page (first in the sidebar): pick a linked Claude Code account, then a model (with a suggested one, never forced), and see your chats grouped in project folders like Codex, with search and "New chat" per folder or in another folder. Conversations stream in place, with collapsible tool calls, permission prompts, Stop, a model switcher, branching from any message and a live re-read meter that shows new vs re-read tokens per message and warns when the context is nearly full, with Compact and Start fresh.
- Chat engine for chats inside Tally. By default it runs your own installed Claude Code in headless mode (stream-json), one process per open chat, with your account's own sign-in: Tally never reads or sends your tokens. Existing Claude Code chats of each account are listed by folder and can be continued (`--resume`); tool permission requests are answered from Tally.
- Optional API engine with your own Anthropic API key (billed per token, separate from your plan): read-only tools run by Tally inside the chat folder, a stable cached prefix (project memory and file map), files that are never sent twice (unchanged reads return a note, changed ones only a diff), and long tool output trimmed before it enters the context.
- Context budget and compaction: every reply reports new input vs re-read tokens and the context size. When a chat passes its budget (120K tokens by default), Tally writes dense hand-over notes with a cheap model (Haiku through your Claude Code, or a local Ollama model) and continues in a fresh session seeded with them, keeping a link to the earlier session. Compaction can also be started by hand.
- Branches: a side question starts a new chat seeded only with a short summary and the message it is about, instead of re-reading the whole conversation.
- Opt-in output limits for Claude Code chats through its documented `BASH_MAX_OUTPUT_LENGTH` and `MAX_MCP_OUTPUT_TOKENS` settings.
- Project memory: a short note per project folder (overview, stack, structure, conventions, commands, decisions) that is sent at the start of each chat so the model doesn't re-read the repository. Seeded from the project's own files (CLAUDE.md, README, package scripts, layout), editable, and refreshable with a cheap model: local Ollama or your own Claude Code CLI on Haiku. Stored in Tally's data folder; export it to the project only if you want.
- Code index: Tally indexes a project folder on this computer (respecting .gitignore and skipping binary, large and private files such as .env and keys) and serves it to Claude Code through the Tally MCP server with two new read-only tools, `search_code` and `read_snippet`, so Claude fetches a few relevant snippets instead of reading whole files.
- Model router: suggests Haiku, Sonnet or Opus for each message from transparent rules (task type, length, code, chat length), with thresholds in Settings → Token saving and an optional local-model second opinion. It only suggests; it never changes your choice or your account.
- Waste report on the Activity page: how much of what your recent chats sent was old context re-read, the biggest contexts, what a context budget would have avoided, and the tool outputs that bloated a chat, with concrete suggestions per chat.

## [1.4.1] - 2026-12-25

### Added
- Setup guides on the AI Hub: every tool and provider has a "How to set up" or "How to get a key" button with step-by-step instructions to install and sign in (Codex CLI, Gemini CLI, Cursor, Windsurf, Ollama) or to create the right API key (Anthropic, OpenAI, OpenRouter). Commands can be copied, and the install and sign-in ones can be run in a new terminal with one click.
- A **Download** button on every AI Hub tool that is not installed: Cursor, Windsurf and Ollama open their official download page, and Codex CLI and Gemini CLI install with npm in a new terminal.

## [1.4.0] - 2026-12-25

The v1.2, v1.3 and v1.4 milestones, released together.

### Added

#### v1.2 · Pace and control
- Pace forecast: from the last readings, Tally estimates when the session and weekly limits reach your alert level at the current pace ("Session 80% by 6:40 PM") and can warn you before it happens.
- API-equivalent cost: what each account's local tokens would cost on the Anthropic API, per session, day and week, by model. Plans are not billed per token; this shows the value you get.
- Limits history: every limit check is kept for 60 days and charted on the account page (highest reading every 2 hours, last 7 days).
- Auto-updates: Tally checks GitHub for a new release at start and every 6 hours (can be turned off). Updating downloads the installer, or the new `Tally.exe` next to the portable one, verifies it against the release's SHA-256 checksums and only then runs it, after your click.
- Model switch (per account, opt-in): when an account's weekly limit for Opus, or for all models if there is no Opus limit, passes a threshold, new sessions of that account default to Sonnet until the weekly reset. Only that account's `settings.json` is changed, backed up first, and restored after the reset unless you changed it yourself.
- Project accounts and quick switch: assign a folder to an account so "Open Claude Code" and Sessions pre-select it, open projects from the tray ("Open Claude Code with…", "Projects") or from an optional global shortcut. You always pick the account; Tally never switches accounts by itself.
- Phone alerts: optional Telegram bot or Discord webhook for limit alerts and pace warnings, with a "Send test" button. Tokens are stored encrypted with Windows (DPAPI).

#### v1.3 · Claude Code in depth
- Tally MCP server: add Tally to Claude Code from Settings, per account, and Claude can ask for your plan limits, saved chats and token activity. Read-only, with no tokens or emails. The Claude Code config is backed up before every change.
- Claude Code status line: turn it on per account in Settings and every terminal shows that account's plan and session and weekly use. If the account already has a status line, Tally asks whether to show both or replace it, and puts yours back when you turn it off.
- Sync configuration between accounts: copy chosen `settings.json` keys, MCP servers, agents, commands and skills from one account to others. You see a preview first, everything is backed up, and each sync can be undone from Settings. Sign-ins and chats are never copied.
- Library page: save, tag and search prompts and CLAUDE.md templates. Copy a prompt in one click, or apply a template to a project folder with a preview. An existing CLAUDE.md is never overwritten without asking and is backed up first.
- Hand off a chat to another AI: from Sessions, turn any chat into a clean Markdown summary (what was asked, files changed, commands run, where it ended and the last messages) to copy or save, ready for Cursor, Codex or any other assistant. Huge chats are summarized without loading them whole.

#### v1.4 · AI Hub
- AI Hub page with your other AI coding tools: Codex CLI and Gemini CLI show tokens per day, models and (for Codex) the plan limit, read from their local session logs. Cursor and Windsurf show whether they are installed and when they were last used; their usage lives on their servers, so the card links to their dashboard instead.
- API spend on the AI Hub page: add an Anthropic Admin API key, an OpenAI admin key or an OpenRouter key to see what you spent today and this month. Keys are encrypted with the system's secure storage, never shown again, and only sent to their own provider.
- Local models on the AI Hub page: when Ollama runs on this computer, see its version, installed models (size, parameters, quantization) and which ones are loaded with how much VRAM. Only addresses on this computer are accepted.
- Smart search on the Sessions page (off by default): turn on **Smart** to find chats by meaning, not only by name. It builds an index of your chats (names, folder and first prompts) with a local Ollama embedding model, updates only what changed, and can be stopped. Nothing leaves your computer; without Ollama the normal text search is used.
- Weekly summary on the AI Hub page: press **Write this week's summary** to get what you worked on (per project), the main tasks and the long or unfinished chats, written from a short digest of the week's Claude Code chats. It runs locally with Ollama by default, or with the Anthropic API (claude-opus-5-5) if you add an API key; the page says which one is used and what is sent.

## [1.1.0] - 2026-12-24

### Added
- Each release now offers two downloads. The installer stays as before. There is also `Tally.exe`, a single file with nothing to install: it is not compressed, so it is bigger but opens in about a second. Both use the same accounts, settings and chats.
- Emails are hidden: only the @ and the domain are shown, for example `••••••@gmail.com`. Click one to show it in full, and again to hide it. An email inside an organization name is hidden too.
- Sessions page: search your saved chats, give them a name, see which ones are open and in which account, and continue any of them in its folder with the account you choose. Each chat shows its account, and the copies that Claude Code makes when you continue with another account are listed under the original. Copy the resume command of a chat, or export the list to a `.txt`.

### Changed
- Limits are checked every 5 minutes by default, or every 10 or 15. The 30-second, 1-minute and 2-minute options are gone because Anthropic refuses accounts that ask that often. A saved shorter setting becomes 5 minutes. Local token counts are still live.
- Smoother app: the window only redraws what changed and pauses while hidden in the tray. Accounts that share chat history share one file watcher and one scan, statistics are cached, and big chat files are read in slices so the app no longer stutters while Claude Code is writing.
- New onyx look: near-black surfaces with shaded-white accents, a monochrome logo and icon, and charts in white-to-gray shades. Accounts that still use a default color of the old theme move to the matching onyx tone once. Green, amber and red still mark usage levels.

### Fixed
- "Launch at sign-in" now works with `Tally.exe`, also after moving it.
- Chats over about 500 MB are now counted in the activity. They were skipped without a warning. Reading big chats also takes much less memory.
- The 7-day chart no longer skips a day after the clocks change.
- Renewing an expired token no longer overwrites the credentials if you signed in or out of that account in the meantime.
- If the file with your accounts and settings gets damaged, Tally now uses its last good copy instead of starting from zero, and keeps the damaged file.
- An account whose sign-in was revoked now shows "Log in" instead of an error.
- Turning Tally off in the startup apps of Windows is now respected.
- Linking an account to the shared history no longer deletes a clashing file that has the same size but different content. It now goes to the backup folder like any other clash.
- "Busiest session", "Most headroom", the number of accounts online and the tray icon no longer use old data of accounts that are signed out, or of a window that already reset.
- Pressing Enter on "Cancel" in a dialog now cancels.
- Times and amounts no longer read "1h 60m", "1000K" or "Resets in resetting…".
- Removing an account or changing shared history while its usage was being fetched no longer leaves a hidden monitor polling in the background.
- Weekly limits for a single model or surface now show its name instead of `[object Object]`.
- Accounts no longer get stuck on "Usage service asked to slow down". When Anthropic refuses a check, Tally waits longer each time (10 to 30 minutes) and says when it will try again. Restarting Tally or pressing refresh no longer cuts the wait short.
- "Updated" now shows the age of the oldest data on screen.
- When the weekly limits of two models pass the alert level together, both now alert.
- Dialogs no longer cover the title bar, so the minimize, maximize and close buttons stay visible and usable. "Open Claude Code" also fits in the smallest window.

## [1.0.0] - 2026-12-23

First public release.

### Added
- Monitor several Claude Code accounts side by side. Each account is its own config folder (`CLAUDE_CONFIG_DIR`).
- Automatic plan detection: Pro, Max 5x, Max 20x, Team and Enterprise.
- Live usage: the current 5-hour session, the weekly limit and per-model weekly limits, each with a reset countdown.
- Local activity from Claude Code transcripts: tokens today and this week, a 7-day chart, the last 24 hours, and a breakdown by model.
- Interactive charts with hover tooltips.
- "Open Claude Code" asks which folder to work in and how to start: a new chat, continue the last one, or pick a chat.
- Shared chat history across accounts through directory junctions, with a safe merge and backups of clashing files.
- Tray icon that shows usage, plus desktop alerts at a configurable threshold, 95% and 100%.
- Add an account by signing in (`claude auth login` in a dedicated folder) or by importing an existing folder.
