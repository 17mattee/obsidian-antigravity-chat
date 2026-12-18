# Antigravity Gemini Chat for Obsidian

A native-feeling Gemini sidebar agent for **Obsidian Desktop** powered by your local **Antigravity CLI (`agy`)** — no manual API key management required.

## Requirements

- **Obsidian Desktop** (`v1.5.0` or higher — macOS, Windows, or Linux).
- **Antigravity CLI (`agy`)** installed and signed in with your Google account (`agy login`).
- *(Optional)* `pdftotext` (Poppler) for faster local text extraction from attached PDF files on macOS, Linux, and Windows.

## How Authentication & Models Work

- **Account-based access:** This plugin does not handle Google OAuth or API keys directly. Each user signs in locally via `agy login` with their own Google plan.
- **Gemini-only model selector:** The plugin queries `agy models`, filters out non-Gemini/orchestrator entries, and sorts variants logically (`Low → Medium → High → XHigh`).
- **Automatic & manual filtering:** If a model is rejected by your account plan at runtime, it is automatically hidden and the selector falls back to `Default`. You can also hide specific keywords (e.g. `xhigh, neon`) under **Settings → Hidden models**, and reset the list anytime via **Verify CLI**.

## Features

- **Direct Vault Operations (`Edit`, `Plan`, `Auto`):** Read, search, create, reorganize, and edit Markdown notes, `.canvas` boards, and binary files directly inside your vault.
- **Line-by-Line Diff Viewer & 1-Click Rollback:** Snapshots modified, created, and deleted text and binary files on each turn — including interrupted or errored turns — so you can inspect diffs or revert changes with **Restore** (*Ripristina*).
- **Rich Context & Attachments:**
  - Active note and text selection chip (`· sel`).
  - `@` file autocomplete across the vault (supports spaces in filenames).
  - Direct image paste (`Cmd/Ctrl + V`) into the composer, saved automatically to your vault attachments folder.
  - External local files via file picker or drag-and-drop (inline preview for text/DOCX/PDF with automatic `--add-dir` disk reference fallback).
  - Editor right-click context menu (*Ask Gemini* / *Edit selection with Gemini*).
- **Persistent Chat History & Export:** Saves recent conversations locally, resumes CLI context across Obsidian restarts, supports `Cmd/Ctrl + Click` on internal links, works in popout windows, and exports any chat to a new Markdown note.
- **Cross-Platform Hardening:** Supports macOS, Windows (UTF-8 PowerShell handling, hidden console windows, command-line length safeguards), and Linux.

## Privacy, Network & Security Disclosure

- **Desktop Only:** Spawns the local `agy` binary on your machine and therefore works exclusively on Obsidian Desktop (`isDesktopOnly: true`).
- **Network Usage:** Prompts, selected text, and referenced files are sent to Google Gemini services exclusively through your locally authenticated Antigravity CLI session. This plugin makes no direct network requests and includes no analytics or third-party servers.
- **Local File Access:** In `Edit` and `Auto` modes, the agent can modify files inside your vault. Use `Plan` mode for read-only queries, keep the **Vault safety guard** enabled if you do not use Git, and use per-turn **Restore** to revert edits.

## Installation

### From Obsidian Community Plugins
1. Open **Settings → Community plugins → Browse**.
2. Search for **Antigravity Gemini Chat**, click **Install**, and then **Enable**.

### Via BRAT
1. Install the **BRAT** community plugin in Obsidian.
2. Open **Settings → BRAT → Add Beta plugin**, paste `https://github.com/17mattee/obsidian-antigravity-chat`, and click **Add Plugin**.
3. Enable **Antigravity Gemini Chat** under **Settings → Community plugins**.

### Manual Installation
1. Download `manifest.json`, `main.js`, and `styles.css` from the latest [GitHub Release](../../releases).
2. Create `<your-vault>/.obsidian/plugins/antigravity-gemini-chat/` and copy the three files inside.
3. Reload Obsidian and enable the plugin under **Settings → Community plugins**.

## Why `child_process` and `fs` Are Used

- **`child_process`:** Spawns the local Antigravity CLI (`agy`) binary to run prompts and stream NDJSON events (`--output-format stream-json`), invokes optional local document extractors (`textutil`, `pdftotext`, `mdls`) for attached files, and terminates process trees cleanly on Stop/unload (`taskkill` on Windows, process groups on Unix).
- **`fs`:** Resolves local binary paths (`agy` / `agy.exe`), reads user-attached external files, and manages temporary prompt/upload files in the OS temp directory.
- **Vault edits & rollback:** Vault reading, writing, and trashing use Obsidian's `Vault` API (`this.app.vault`).
