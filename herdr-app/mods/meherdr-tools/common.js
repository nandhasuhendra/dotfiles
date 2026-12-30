// Shared helpers for the Meherdr right panel views (Inbox, PR, Issues, Usage).
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { spaces, panes, focused, agents, shared, setShared, run, layout, home, window, exec } from "herdr";

export const PANEL_IDS = ["inbox", "changes", "pr", "issues", "files", "docs", "usage"];
export const PANEL_TABS = [
  { id: "inbox", label: "Inbox", icon: "mods/meherdr-tools/inbox.svg" },
  { id: "changes", label: "Changes", icon: "mods/changes/changes.svg" },
  { id: "pr", label: "Pull Request", icon: "mods/meherdr-tools/pr.svg" },
  { id: "issues", label: "Issues", icon: "mods/meherdr-tools/issue.svg" },
  { id: "files", label: "Files", icon: "mods/files/file.svg" },
  { id: "docs", label: "Docs", icon: "mods/markdown-reader/book.svg" },
  { id: "usage", label: "Usage", icon: "mods/meherdr-tools/usage.svg" },
];

const PALETTE = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];

// Find a working Python 3 interpreter once per machine/context. Local Windows
// often has only the `py -3` launcher; macOS/Linux usually have python3, with
// `python` as a fallback. Remote machines are Unix-like (python3 / python).
const pythonCmds = new Map();
export function pythonCommand(on = null) {
  const key = on ?? "";
  if (!pythonCmds.has(key)) {
    pythonCmds.set(key, (async () => {
      const localWindows = !on && window()?.platform === "windows";
      const candidates = localWindows
        ? [["py", ["-3"]], ["python", []], ["python3", []]]
        : [["python3", []], ["python", []]];
      for (const [cmd, prefix] of candidates) {
        try {
          const r = await exec(cmd, [...prefix, "-c", "import sys; print(sys.version_info[0])"], { on, timeout: 5000 });
          if (r.code === 0 && String(r.stdout ?? "").trim().startsWith("3")) return { cmd, prefix };
        } catch { /* try the next interpreter */ }
      }
      return localWindows ? { cmd: "python", prefix: [] } : { cmd: "python3", prefix: [] };
    })());
  }
  return pythonCmds.get(key);
}

export function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// Which right-panel view is on screen, and which one was shown last.
export function panelInfo() {
  const root = layout();
  const panel = findNode(root, "panel");
  const body = findNode(root, "panel-body");
  const open = Boolean(panel && !panel.hidden) && Boolean(body && !body.hidden);
  const stored = shared("meherdr.panel");
  const current = body?.active;
  const active = open ? ([current, stored].find((x) => PANEL_IDS.includes(x)) ?? "inbox") : null;
  const last = [stored, current].find((x) => PANEL_IDS.includes(x)) ?? "inbox";
  return { open, active, last };
}

export function openPanel(id) {
  if (!PANEL_IDS.includes(id)) return;
  setShared("meherdr.panel", id);
  run("layout.select", { stack: "panel-body", child: id });
  run("layout.show", { id: "panel" });
}

export const stop = (_e, cx) => cx.stop_propagation();

// Where the active space's work lives: the focused pane's folder and machine.
export function location() {
  const space = spaces().find((s) => s.active);
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null
    ? (f?.terminal?.includes("/") ? f.terminal.split("/")[0] : null)
    : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || home(), on, space };
}
export const contextKey = (loc = location()) => `${loc.on ?? ""}|${loc.cwd ?? ""}`;

// ---- Attention, dismissal and the activity log ----

export const tokenOf = (a) => `${a?.status ?? ""}:${a?.since ?? ""}`;

export function dismissedMap() {
  const value = shared("meherdr.dismissed");
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
export function isDismissed(agent, map = dismissedMap()) {
  return Boolean(agent && map[agent.address] === tokenOf(agent));
}
export function dismissAgent(agent) {
  if (!agent) return;
  const map = { ...dismissedMap(), [agent.address]: tokenOf(agent) };
  setShared("meherdr.dismissed", map);
}
export function dismissAgents(list) {
  const map = { ...dismissedMap() };
  let changed = false;
  for (const a of list) {
    if (!a) continue;
    const token = tokenOf(a);
    if (map[a.address] !== token) { map[a.address] = token; changed = true; }
  }
  if (changed) setShared("meherdr.dismissed", map);
}
export function activityLog() {
  const value = shared("meherdr.activity");
  return Array.isArray(value) ? value.filter((e) => e && typeof e === "object") : [];
}

// ---- Labels and times ----

const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

export function conversationLabel(tab, lead, space) {
  const prog = lead?.program?.name;
  if (tab?.named && tab.name) return tab.name;
  if (lead?.program?.agent) {
    const live = clean(lead.title);
    const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const generic = new Set(["agy", "antigravity", "opencode", "codex", "claude", "claude-code", "cursor", "copilot", "grok", "omp", "pi"]);
    const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && !generic.has(live.toLowerCase());
    if (telling) return live;
    const titles = shared("meherdr.titles");
    const cwd = lead.cwd || space?.folder;
    if (titles && typeof titles === "object" && !space?.machine && cwd) {
      const resolved = lead.program.key === "antigravity" ? titles.agy?.[cwd]
        : lead.program.key === "opencode" ? titles.opencode?.[cwd] : null;
      if (resolved) return resolved;
    }
  }
  if (lead?.name) return lead.name;
  return prog ?? tab?.name ?? "Terminal";
}

export function ageShort(ms) {
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
export function relTime(ts) {
  if (!ts) return "";
  const ms = typeof ts === "number" ? ts : Date.parse(ts);
  if (!Number.isFinite(ms)) return "";
  const s = Math.floor(Math.max(0, Date.now() - ms) / 1000);
  if (s < 45) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d}d ago` : `${Math.floor(d / 30)}mo ago`;
}

export function fmtCompact(n) {
  n = Number(n) || 0;
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2).replace(/\.?0+$/, "")}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}
export function fmtFull(n) {
  const s = String(Math.round(Number(n) || 0));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// ---- Spaces and conversations ----

export function spaceColor(space, index, t) {
  const colors = shared("space.colors");
  const stored = colors && typeof colors === "object" && !Array.isArray(colors) ? colors[space.id] : null;
  const name = stored ?? PALETTE[index % PALETTE.length];
  return /^#[0-9a-f]{6}$/i.test(name ?? "") ? name : (t[name] ?? t[PALETTE[0]]);
}

export function spaceInitial(name) {
  const first = [...(name ?? "?")][0] ?? "?";
  return first.toUpperCase();
}

export function folderLabel(space) {
  if (space?.branch) return space.branch;
  const h = home();
  if (!space?.folder) return "Workspace";
  if (space.folder === h) return "~";
  return space.folder.split(/[\\/]/).filter(Boolean).pop() ?? "Workspace";
}

export function baseName(path) {
  if (!path) return "~";
  const parts = String(path).split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : (path.startsWith("/") ? "/" : String(path));
}

const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

export function avatarText(name) {
  const emoji = EMOJI.exec(name ?? "");
  if (emoji) return emoji[0];
  return spaceInitial(name);
}

// Every tab as a conversation card, matching what the sidebar lists.
export function conversationCards() {
  const allSpaces = spaces(), allAgents = agents(), allPanes = panes();
  const leadPanes = new Map();
  for (const pane of allPanes) {
    if (!pane.terminal) continue;
    const lead = leadPanes.get(pane.tab);
    if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) leadPanes.set(pane.tab, pane);
  }
  const cards = [];
  allSpaces.forEach((space, si) => {
    for (const tab of space.tabs ?? []) {
      const lead = leadPanes.get(tab.id) ?? allPanes.find((p) => p.tab === tab.id);
      const mine = allAgents.filter((a) => a.tab === tab.id);
      const wanted = tab.status ?? null;
      const agent = mine.find((a) => a.status === wanted && a.address === lead?.terminal)
        ?? mine.find((a) => a.status === wanted)
        ?? mine.find((a) => a.address === lead?.terminal)
        ?? mine[0] ?? null;
      const status = wanted ?? agent?.status ?? null;
      cards.push({ tab, space, spaceIndex: si, lead, agent, agents: mine, status, title: conversationLabel(tab, lead, space) });
    }
  });
  return cards;
}

export function jumpToCard(card) {
  if (!card) return;
  run("space.select", { id: card.space.id });
  run("tab.select", { id: card.tab.id });
  if (card.agent) run("agent.focus", { terminal: card.agent.address });
  else if (card.lead?.pane) run("pane.focus", { pane: card.lead.pane });
}

// ---- Small UI pieces ----

export function pill(t, text, color) {
  const base = /^#[0-9a-f]{6}/i.exec(color ?? "");
  const bg = base ? base[0] + "26" : (color + "26");
  return div().h(18).px(6).rounded(5).flex_none().flex().items_center().justify_center()
    .bg(bg).text_color(color).text_size(10.2).font_semibold().child(text);
}

export function segmented(t, prefix, options, value, onPick) {
  return h_flex().gap(1).p(2).rounded(8).bg(t.raised).flex_none()
    .children(options.map((o) => h_flex().id(`${prefix}-${o.id}`).h(24).px(8).flex_none().items_center().rounded(6)
      .text_size(11.5).cursor_pointer()
      .when(o.id === value, (el) => el.bg(t.selected).text_color(t.foreground).font_medium())
      .when(o.id !== value, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => onPick(o.id, cx))
      .child(o.label)));
}

export function iconButton(t, id, icon, tip, onClick, opts = {}) {
  const size = opts.size ?? 15;
  const active = Boolean(opts.active);
  const spinner = Boolean(opts.spin);
  const disabled = Boolean(opts.disabled);
  const color = disabled ? t.dim : active ? t.foreground : t.muted;
  let glyph;
  if (spinner) glyph = svg(icon).size(size).flex_none().text_color(color).spin(900);
  else glyph = svg(icon).size(size).flex_none().text_color(color);
  let el = h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(7)
    .text_color(color).tooltip(tip).on_mouse_down("left", stop);
  if (!disabled) {
    el = el.hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
      .on_click((e, cx) => onClick(e, cx));
  }
  return el.child(glyph);
}

export function button(t, id, label, onClick, opts = {}) {
  const primary = opts.kind === "primary";
  const disabled = Boolean(opts.disabled);
  let el = h_flex().id(id).h(30).px(12).flex_none().gap(6).items_center().justify_center().rounded(8)
    .border_1().border_color(primary ? t.solid : t.border)
    .when(primary, (e) => e.bg(disabled ? t.raised : t.solid).text_color(disabled ? t.dim : t.solid_foreground))
    .when(!primary, (e) => e.bg(t.raised).text_color(disabled ? t.dim : t.foreground))
    .text_size(12).font_medium().on_mouse_down("left", stop);
  if (!disabled) {
    el = el.cursor_pointer().when(!primary, (e) => e.hover((s) => s.bg(t.selected)))
      .on_click((e, cx) => onClick(e, cx));
  }
  return el.child(label);
}

export function spinner(t, size = 14, color) {
  return svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().text_color(color ?? t.muted).spin(900);
}

export function avatar(t, name, color, size = 18) {
  return h_flex().size(size).flex_none().rounded(Math.max(4, Math.round(size * 0.28))).bg(t.hover)
    .items_center().justify_center().text_color(color).text_size(Math.max(9, Math.round(size * 0.56))).font_bold()
    .child(avatarText(name));
}

export function stateBox(t, opts) {
  const tone = opts.tone === "error" ? t.blocked : opts.tone === "done" ? t.done : t.muted;
  let box = v_flex().w_full().items_center().px(20).pt(opts.top ?? 36).pb(20).gap(8)
    .child(h_flex().size(38).flex_none().rounded(11).bg(t.raised).items_center().justify_center()
      .child(svg(opts.icon ?? "mods/meherdr-tools/attention.svg").size(19).flex_none().text_color(tone)))
    .child(div().text_size(13).font_semibold().text_color(t.foreground).text_center().child(opts.title));
  if (opts.body) {
    box = box.child(div().max_w(310).text_size(12).line_height("18px").text_color(t.muted).text_center().child(opts.body));
  }
  if (opts.note) {
    box = box.child(div().max_w(320).text_size(11).line_height("16px").text_color(t.dim).text_center().child(opts.note));
  }
  if (opts.action) {
    box = box.mt(4).child(button(t, opts.id ?? "meherdr-state-action", opts.action, opts.onAction, { kind: opts.primary ? "primary" : undefined }));
  }
  return box;
}

export function loadingState(t, label) {
  return v_flex().w_full().items_center().pt(42).gap(8)
    .child(spinner(t, 18))
    .child(div().text_size(12).text_color(t.muted).child(label));
}

export function ghErrorText(message, what = "pull requests") {
  const m = String(message ?? "");
  const low = m.toLowerCase();
  if (low.includes("not a git repository")) return "This folder is not a git repository. Open a project in a space to see its " + what + ".";
  if (low.includes("no git remotes found") || low.includes("not a github repository") || low.includes("none of the git remotes") || low.includes("no remotes configured")) return "This repository has no GitHub remote.";
  if (low.includes("gh auth login") || low.includes("not logged into") || low.includes("authentication")) return "Sign in to GitHub CLI first: run `gh auth login` in a terminal, then retry.";
  if (low.includes("could not resolve to a repository") || low.includes("http 404")) return "This repository was not found on GitHub, or your account has no access.";
  if (low.includes("program not found") || low.includes("no such file") || low.includes("command not found") || low.includes("cannot start gh")) return "GitHub CLI (gh) is not installed on this machine.";
  if (low.includes("timed out") || low.includes("timeout") || low.includes("deadline")) return "GitHub took too long to respond. Check your connection and retry.";
  if (low.includes("network") || low.includes("dial tcp") || low.includes("no such host") || low.includes("connection")) return "Could not reach GitHub. Check your connection and retry.";
  const lines = m.split("\n").map((s) => s.trim()).filter(Boolean);
  const first = lines.find((l) => !l.startsWith("To get started")) ?? lines[0] ?? "Unknown error";
  return first.length > 260 ? first.slice(0, 260) + "…" : first;
}

export function openUrl(url, onError) {
  if (!url) return;
  const platform = window()?.platform;
  const command = platform === "macos" ? "open" : platform === "windows" ? "powershell" : "xdg-open";
  // Single-quoted PowerShell strings are literal, so URLs with & or ? are safe.
  const args = platform === "windows"
    ? ["-NoProfile", "-Command", "Start-Process '" + String(url).replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&") + "'"]
    : [url];
  exec(command, args, { timeout: 8000 })
    .then((r) => { if (r.code !== 0 && onError) onError(r); })
    .catch((e) => { if (onError) onError(e); });
}
