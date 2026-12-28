# Herdr

The tracked `config.toml` configures a T3 Code-inspired dark UI: near-black
sidebar (`#000000`), dark canvas/terminal background (`#0a0a0a`), subtle
`#191919` separators, primary blue accent (`#346bf1`), emerald success, amber
warning, and red error colors.

The sidebar groups spaces (projects/worktrees) at the top with branch and git
status, and lists conversations below as compact rows:

- first line: status dot and conversation title (`terminal_title_stripped`);
- second line: workspace, agent, and remote machine (the local machine label is
  hidden so remote machines stand out);
- optional `$subagent_1`..`$subagent_8` rows for agents that report subagent
  tokens.

Conversations are sorted by workspace (`agent_panel_sort = "spaces"`) so they
stay grouped by project. The tab bar hides when a workspace has only one tab to
keep the canvas clean, while toasts, sound, lazygit popup
(`prefix+alt+g`), and the worktree opener (`prefix+alt+o`) remain enabled.

To install Herdr (if missing) and link its config on Linux or macOS, run from
the dotfiles repository:

```sh
./herdr/install-herdr.sh
```

The installer backs up an existing config before linking and reloads a running
server when possible. Re-running it leaves an already linked config alone. It
does not link the whole directory: Herdr also stores runtime files there.
