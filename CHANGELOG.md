# Changelog

All notable changes to Tally are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Tally MCP server: add Tally to Claude Code from Settings, per account, and Claude can ask for your plan limits, saved chats and token activity. Read-only, with no tokens or emails. The Claude Code config is backed up before every change.
- Claude Code status line: turn it on per account in Settings and every terminal shows that account's plan and session and weekly use. If the account already has a status line, Tally asks whether to show both or replace it, and puts yours back when you turn it off.
- Sync configuration between accounts: copy chosen `settings.json` keys, MCP servers, agents, commands and skills from one account to others. You see a preview first, everything is backed up, and each sync can be undone from Settings. Sign-ins and chats are never copied.
- Library page: save, tag and search prompts and CLAUDE.md templates. Copy a prompt in one click, or apply a template to a project folder with a preview. An existing CLAUDE.md is never overwritten without asking and is backed up first.
- Hand off a chat to another AI: from Sessions, turn any chat into a clean Markdown summary (what was asked, files changed, commands run, where it ended and the last messages) to copy or save, ready for Cursor, Codex or any other assistant. Huge chats are summarized without loading them whole.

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
