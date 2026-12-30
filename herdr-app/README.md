# Meherdr (`herdr-app`) Setup

Standalone Herdr layout (`meherdr`) with Catppuccin Mocha, Docs/Mermaid, Changes/Files actions, multi-repo switcher, and local Usage (`Cost | Tokens | Limits`). Works standalone on **Linux**, **macOS**, and **Windows**.

## Install / Sync

Copy or symlink these items into your Herdr config directory (`~/.config/herdr-app/` on Linux/macOS, `%APPDATA%\herdr-app\` or `~\.config\herdr-app\` on Windows):

- `layouts/meherdr.json`
- `themes/catppuccin-mocha.json`
- `themes/meherdr-dark.json`
- `programs.json` — required so `gemini`, `pi`, `omp`, and `pig` use `icons-custom/` with proper `tint` settings
- `icons-custom/` — required alongside `programs.json` so icons don't render black or missing
- `mods/` (`markdown-reader`, `meherdr-pane`, `meherdr-changes`, `meherdr-files`, `meherdr-files-menu`, `meherdr-side`, `meherdr-tabs`, `meherdr-tools`)
- `settings.json` (optional)

> **Do not symlink `shared.json` across machines.** It stores per-machine runtime state (saved sidebar/panel widths, workspace titles, selected repos, and usage alerts). If you switch machines with different screen sizes, sharing it can carry over oversized panel widths.

## Requirements

- **Python 3** (`python3` / `python` on Linux/macOS; `py -3` / `python` on Windows) for Usage scans, sidebar titles, and repo discovery.
- **Node.js ≥ 18** (optional) for Mermaid diagram rendering in Docs.
- **GitHub CLI (`gh`)** (optional) for Pull Request and Issues tabs.
- **Provider CLIs** (optional): `agy` (Antigravity live quota via `agy usage --json`), `opencode`, `codex`. Providers that aren't installed are automatically hidden from `Usage → Limits`.

## Cross-Platform Notes

- **Icons:** All custom monochrome SVGs use `fill="currentColor"` or `stroke="currentColor"` and explicit `.text_color(...)` / `tint: true`. Ensure both `programs.json` and `icons-custom/` are present in your Herdr config directory.
- **Screen sizing:** Tool bar labels automatically collapse to icons below `1080px` logical work width (`compact` below `520px`), and restoring from full-width right sidebar clamps `panelPx` to fit the current window width.
- **Usage & cache paths (standalone):**
  - OpenCode DB: `$XDG_DATA_HOME/opencode/opencode.db`, `~/.local/share/opencode/opencode.db` (Linux), `~/Library/Application Support/opencode/opencode.db` (macOS), `%LOCALAPPDATA%`/`%APPDATA%\opencode\opencode.db` (Windows).
  - Meherdr cache: `~/.cache/meherdr/` (Linux), `~/Library/Caches/meherdr/` (macOS), `%LOCALAPPDATA%\meherdr\` (Windows).
  - Codex sessions: `~/.codex/sessions/**/*.jsonl`.
  - Antigravity DBs: `~/.gemini/antigravity*`, `~/.config/antigravity`, or `$ANTIGRAVITY_DATA_DIR`.
