# Antigravity Gemini Chat for Obsidian

A lightweight, native-feeling Gemini sidebar agent for **Obsidian Desktop** powered by your local **Antigravity CLI (`agy`)** — no manual API key management required.

## Features

- **Direct Vault Operations (`Auto`, `Edit`, `Plan`):** Read, search, create, reorganize, and edit Markdown notes, `.canvas` boards, and binary files (PDF, images, DOCX, XLSX) directly inside your vault.
- **Multi-File Diff & 1-Click Rollback:** Automatically snapshots modified, created, and deleted text and binary files on each turn, displaying clickable file badges and a **Ripristina** rollback button.
- **Persistent Chat History:** Saves recent conversations and resumes CLI context across Obsidian restarts.
- **Rich Context & Media:**
  - Active file & text selection chip (`· sel`).
  - `@` file autocomplete across all vault files (supports spaces in filenames).
  - Direct image paste (`Cmd/Ctrl + V`) into the composer, saved automatically to your vault attachments folder.
  - Editor right-click context menu (*Chiedi a Gemini* / *Modifica selezione con Gemini*).
- **Built-in CLI Diagnostics:** Verify CLI path, version, and available models directly from the plugin settings.

## Requirements

- **Obsidian Desktop** (`v1.5.0` or higher — macOS, Windows, or Linux).
- **Antigravity CLI (`agy`)** installed and authenticated on your system.

## Privacy, Network & Security Disclosure

- **Desktop Only:** This plugin spawns the local `agy` binary on your machine and therefore works exclusively on Obsidian Desktop.
- **Network Usage:** Prompts, selected text, and referenced vault files are sent to Google Gemini services through your locally authenticated Antigravity CLI session. No third-party servers or analytics are used by this plugin.
- **Local File Access:** In `Edit` and `Auto` modes, the agent modifies files directly inside your vault directory. Use `Plan` mode for read-only queries, keep the safety guard enabled if you do not use Git backups, or use the per-turn **Ripristina** button to revert file changes.

## Installation via BRAT

1. Install the **BRAT** community plugin in Obsidian.
2. Open **Settings → BRAT → Add Beta plugin**.
3. Paste the URL of this GitHub repository and click **Add Plugin**.
4. Enable **Antigravity Gemini Chat** under **Settings → Community plugins**.

## Manual Installation

1. Download `manifest.json`, `main.js`, and `styles.css` from the latest [GitHub Release](../../releases).
2. Create the folder `<your-vault>/.obsidian/plugins/antigravity-gemini-chat/` and copy the three files inside.
3. Reload Obsidian and enable the plugin in **Settings → Community plugins**.

## Why `child_process` and `fs` Are Used

- **`child_process`:** Spawns the local Antigravity CLI (`agy`) binary on your machine to run prompts and stream JSON events (`--output-format stream-json`).
- **`fs`:** Checks local binary paths (`agy` / `agy.exe`) and cleans up child processes on Windows (`taskkill`) when stopping or unloading.
- **Vault edits & rollback:** Vault reading, writing, and trashing use Obsidian's `Vault` API (`this.app.vault`), with per-turn snapshots so you can revert changes.
