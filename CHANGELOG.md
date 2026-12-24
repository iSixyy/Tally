# Changelog

All notable changes to Tally are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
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
