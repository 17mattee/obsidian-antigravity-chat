# Antigravity Gemini Chat for Obsidian

A lightweight, native-feeling Gemini sidebar agent for **Obsidian Desktop** powered by your local **Antigravity CLI (`agy`)** — no manual API key management required.

## Features

- **Direct Vault Operations (`Auto`, `Edit`, `Plan`):** Read, search, create, reorganize, and edit Markdown notes, `.canvas` boards, and binary files (PDF, images, DOCX, XLSX) directly inside your vault.
- **Multi-File Diff & 1-Click Rollback:** Automatically snapshots modified/created/deleted text and binary files on each turn, displaying clickable file badges and a **Ripristina** rollback button.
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

## Installation via BRAT

1. Install the **BRAT** community plugin in Obsidian.
2. Open **Settings → BRAT → Add Beta plugin**.
3. Paste the URL of this GitHub repository and click **Add Plugin**.
4. Enable **Antigravity Gemini Chat** under **Settings → Community plugins**.

## Manual Installation

1. Download `manifest.json`, `main.js`, and `styles.css` from the latest [GitHub Release](../../releases).
2. Create the folder `<your-vault>/.obsidian/plugins/antigravity-gemini-chat/` and copy the three files inside.
3. Reload Obsidian and enable the plugin in **Settings → Community plugins**.
