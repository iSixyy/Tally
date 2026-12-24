# Changelog

All notable changes to Tally are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Each release now offers two downloads. The installer stays as before. There is also `Tally.exe`, a single file with nothing to install: it is not compressed, so it is bigger but opens in about a second. Both use the same accounts, settings and chats.
- Emails are hidden: only the @ and the domain are shown, for example `••••••@gmail.com`. Click one to show it in full, and again to hide it. An email inside an organization name is hidden too.

### Changed
- Smoother app: the window only redraws what changed and pauses while hidden in the tray. Accounts that share chat history share one file watcher and one scan, statistics are cached, and big chat files are read in slices so the app no longer stutters while Claude Code is writing.

### Fixed
- "Launch at sign-in" now works with `Tally.exe`, also after moving it.
- Renewing an expired token no longer overwrites the credentials if you signed in or out of that account in the meantime.
- Linking an account to the shared history no longer deletes a clashing file that has the same size but different content. It now goes to the backup folder like any other clash.
- Removing an account or changing shared history while its usage was being fetched no longer leaves a hidden monitor polling in the background.
- Weekly limits for a single model or surface now show its name instead of `[object Object]`.

## [Unreleased]

### Changed
- New onyx look: near-black surfaces with shaded-white accents, a monochrome logo and icon, and charts in white-to-gray shades. Accounts that still use a default color of the old theme move to the matching onyx tone once. Green, amber and red still mark usage levels.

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
