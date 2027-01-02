# Meherdr (`herdr-app`) Setup

Standalone Herdr layout (`meherdr`) with Catppuccin Mocha, Docs/Mermaid, Changes/Files actions, multi-repo switcher, local Usage (`Cost | Tokens | Limits`), and the Workflow dock/delegation tools. Works standalone on **Linux**, **macOS**, and **Windows**.

## Install / Sync

Copy or symlink these items into your Herdr config directory (`~/.config/herdr-app/` on Linux/macOS, `%APPDATA%\herdr-app\` or `~\.config\herdr-app\` on Windows):

- `layouts/meherdr.json`
- `themes/catppuccin-mocha.json`
- `themes/meherdr-dark.json`
- `programs.json` — required so `gemini`, `pi`, `omp`, and `pig` use `icons-custom/` with proper `tint` settings
- `icons-custom/` — required alongside `programs.json` so icons don't render black or missing
- `mods/` (`markdown-reader`, `meherdr-mention`, `meherdr-pane`, `meherdr-changes`, `meherdr-files`, `meherdr-files-menu`, `meherdr-side`, `meherdr-tabs`, `meherdr-tools`, `meherdr-workflow`)
  - `meherdr-workflow/` contains `main.js` (Activity dock + Delegate dialog), `lib.js` (local UI/state helpers), `meherdr.py` (Docs request CLI), and `mod.json`. Keep `lib.js` as a real file inside the runtime `mods/meherdr-workflow/` folder — mod imports cannot resolve outside their own folder.
  - `meherdr-mention/` is the standalone `@` conversation-reference popup used by the sidebar `@` buttons.
- `settings.json` (optional)

> **Do not symlink `shared.json` across machines.** It stores per-machine runtime state (saved sidebar/panel widths, workspace titles, selected repos, usage alerts, diagram/panel selections, and the Workflow dock's last Docs request). If you switch machines with different screen sizes, sharing it can carry over oversized panel widths.

## Workflow (Dock, Delegation, Docs)

- **Activity dock (bottom-left sidebar):** `Active` lists conversations that are currently working, finished, or waiting for you (with status, space, harness, and time), and `Activity` shows recent agent milestones from the Inbox ticker. Clicking an entry jumps to that conversation. The header's branch button opens the Delegate dialog for the active conversation.
- **Delegate dialog:** hand a task to another conversation without a persistent orchestrator tab or extra model calls.
  - **New conversation:** create a tab in the current space (or a new space), with a name, folder (plus folder picker), harness (`agy`, `opencode`, `codex`, or `claude`), optional model, optional effort (`Default` / `Low` / `Medium` / `High`), and task. Optionally include a compact source pointer (`hc read <terminal>`) and choose whether to open/focus the new conversation after creating it.
  - **Existing conversation:** pick a searchable open conversation (source excluded) and send the task through `hc send`.
  - Triggers: sidebar top-bar branch button (active conversation), per-row branch button (that conversation), and the Activity dock branch button.
- **Docs helper:** `meherdr.py doc "<path-to-file.md>" [--mode preview|raw] [--cwd DIR]` writes a request to the platform cache folder (`doc-request.json`) and the dock forwards it to the Docs panel. No Mira state, routing, approvals, or pinned tab is created.
- **Shared state:** the dock's active list is derived live from Herdr's space/agent state; the milestone feed reuses `meherdr.activity` maintained by the Inbox ticker. No separate Inbox or Schedules UI exists.

## Requirements

- **Python 3** (`python3` / `python` on Linux/macOS; `py -3` / `python` on Windows) for Usage scans, sidebar titles, repo discovery, and the `meherdr.py doc` helper.
- **Node.js ≥ 18** (optional) for Mermaid diagram rendering in Docs.
- **GitHub CLI (`gh`)** (optional) for Pull Request and Issues tabs.
- **Provider CLIs** (optional): `agy` (Antigravity live quota via `agy usage --json`), `opencode`, `codex`, `claude`, `gemini`, `cursor-agent`, `copilot`, `grok`, `omp`, `pi`. Providers that aren't installed are automatically hidden from `Usage → Limits` where applicable.
- **`hc`** on `PATH` for sending delegated tasks to existing conversations (installed with Herdr).

## Cross-Platform Notes

- **Icons:** All custom monochrome SVGs use `fill="currentColor"` or `stroke="currentColor"` and explicit `.text_color(...)` / `tint: true`. Ensure both `programs.json` and `icons-custom/` are present in your Herdr config directory.
- **Screen sizing:** Tool bar labels automatically collapse to icons below `1080px` logical work width (`compact` below `520px`), and restoring from full-width right sidebar clamps `panelPx` to fit the current window width.
- **Usage & cache paths (standalone):**
  - OpenCode DB: `$XDG_DATA_HOME/opencode/opencode.db`, `~/.local/share/opencode/opencode.db` (Linux), `~/Library/Application Support/opencode/opencode.db` (macOS), `%LOCALAPPDATA%`/`%APPDATA%\opencode\opencode.db` (Windows).
  - Meherdr cache: `~/.cache/meherdr/` (Linux), `~/Library/Caches/meherdr/` (macOS), `%LOCALAPPDATA%\meherdr\` (Windows).
  - Codex sessions: `~/.codex/sessions/**/*.jsonl`.
  - Antigravity DBs: `~/.gemini/antigravity*`, `~/.config/antigravity`, or `$ANTIGRAVITY_DATA_DIR`.
