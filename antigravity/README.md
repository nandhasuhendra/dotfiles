# Antigravity CLI workflow

This is a standalone, opt-in engineering workflow for Google's Antigravity CLI. It is maintained in this directory and does not require OMP or OpenCode to be installed, configured, or checked out. OMP references below describe workflow lineage and parity only.

## What maps to what

| OMP concept | Antigravity implementation |
| --- | --- |
| `/work-*`, `/review-*`, `/security-audit` | Agent Skills, automatically exposed as slash commands |
| OMP custom agents | `.agents/agents/*.md` in this source tree; installed globally |
| OMP RULES/rules | A compact global `AGENTS.md` activation contract |
| OMP MCP config | Antigravity `mcp_config.json` (Context7 by default; Playwright optional via `mcp_config.playwright.json`) |
| Installer | `install-antigravity.sh` |
| OMP native `ask` | Built-in `ask_question` tool across `/work-*` and `/review-*`, with explicit stop-and-wait on gates |
| OMP native `task` | In-session phase execution under the relevant agent persona; per-phase `ask_question` approval; independence checked via clean-slate phase starts |
| OMP model roles/fallback | Not ported as provider routing; choose Antigravity model/effort per session or agent |

## Install

From this repository:

```bash
bash antigravity/install-antigravity.sh
```

The installer targets `~/.gemini/config`, the CLI's shared customization directory. It creates individual symlinks and merges MCP servers without deleting existing entries. Conflicting MCP server names cause a safe failure. Existing destination files are backed up before replacement. Use `--dry-run` to preview.

Requirements: Antigravity CLI (`agy`) installed and authenticated; Bash and Python 3 for installation. Node.js/npm is needed only when the Playwright MCP server is first launched. No OMP or OpenCode installation, configuration, checkout, or runtime is required. The installer does not install Antigravity, change your shell profile, or store credentials.

## Commands

Each skill is exposed as a slash command in the Antigravity CLI:

- `/work-spec <requirements>`
- `/work-human <slug>`
- `/work-build [slug] [review-and-qa|qa-only]`
- `/work-resume`, `/work-status`, `/work-ship [slug] [git|archive|full]`
- `/review-docs`, `/review-security`, `/review-patterns`, `/review-performance`, `/review-all`
- `/security-audit [target] [quick|standard|deep]`

A skill is the native Antigravity CLI equivalent of a reusable command: it is automatically available as `/<skill-name>`. Run `/skills reload` or start a new session after installing.

## MCP

- **Context7** (enabled by default in `mcp_config.json`): hosted HTTP MCP for current library/framework documentation.
- **Playwright** (optional in `mcp_config.playwright.json`): local stdio MCP using `npx -y @playwright/mcp@0.0.83 --headless --browser=chromium`.

To keep token and quota usage low during daily coding, `mcp_config.json` only includes `context7` by default. When UI/E2E verification is needed, merge or temporarily enable the `playwright` entry from `antigravity/mcp_config.playwright.json` into `~/.gemini/config/mcp_config.json` (or copy it over for the verification session), then restore the default config afterward.

The Playwright browser is a testing tool, not a security sandbox. Do not use real credentials or production endpoints during security audits.

## Token & quota optimization

To prevent Antigravity from indexing or reading heavy build artifacts, lockfiles, dependencies, and binary assets in Go and web frontend repositories, copy `antigravity/.antigravityignore` into your project root:

```bash
cp antigravity/.antigravityignore /path/to/your-project/.antigravityignore
```

## Bundled security audit

The complete Cloudflare `security-audit` skill, companion prompts, JSON schema, validators, tests, and upstream MIT license are vendored under `skills/security-audit/`. The installer links this local directory directly; it never reads from `omp/` or `opencode/`.

## Important parity gaps

1. OMP's `ask` is a native blocking gate. Antigravity skills instead instruct the primary agent to ask in chat and stop. Approval is not machine-enforced or cryptographically session-bound.
2. Commands never dispatch subagents. Verify each in-session phase in the transcript; never claim a phase or its results that did not happen.
3. OMP's `compaction.thresholdTokens: 60000` has no confirmed equivalent CLI setting. Antigravity handles context compaction internally; preserve durable state in files and compact at milestones.
