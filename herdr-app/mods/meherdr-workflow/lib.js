// Self-contained UI/state helpers for the Meherdr Workflow mod.
// Mods may only import files inside their own folder, so this mirrors the
// small subset of meherdr-tools/common.js that the dock and delegate overlay use.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, focused, agents, shared, setShared, run, home, window } from "herdr";

const PANEL_IDS = ["inbox", "changes", "pr", "issues", "files", "docs", "usage"];

export const stop = (_e, cx) => cx.stop_propagation();

export function openPanel(id) {
  if (!PANEL_IDS.includes(id)) return;
  setShared("meherdr.panel", id);
  run("layout.select", { stack: "panel-body", child: id });
  run("layout.show", { id: "panel" });
}

export function location() {
  const space = spaces().find((s) => s.active);
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null
    ? (f?.terminal?.includes("/") ? f.terminal.split("/")[0] : null)
    : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || home(), on, space };
}

export function baseName(path) {
  if (!path) return "~";
  const parts = String(path).split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : (path.startsWith("/") ? "/" : String(path));
}

export function shortPath(path) {
  const h = home() || "";
  if (!path) return "";
  return h && String(path).startsWith(h) ? "~" + String(path).slice(h.length) : String(path);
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

const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function conversationLabel(tab, lead, space) {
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
  const danger = Boolean(opts.danger);
  const disabled = Boolean(opts.disabled);
  let el = h_flex().id(id).h(28).px(11).flex_none().gap(6).items_center().justify_center().rounded(8)
    .border_1().border_color(primary ? t.solid : danger ? t.blocked : t.border)
    .when(primary, (e) => e.bg(disabled ? t.raised : t.solid).text_color(disabled ? t.dim : t.solid_foreground))
    .when(!primary, (e) => e.bg(t.raised).text_color(disabled ? t.dim : danger ? t.blocked : t.foreground))
    .text_size(11.8).font_medium().on_mouse_down("left", stop);
  if (!disabled) {
    el = el.cursor_pointer()
      .when(primary, (e) => e.hover((s) => s.bg(t.accent ?? t.solid)))
      .when(!primary, (e) => e.hover((s) => s.bg(t.selected)))
      .on_click((e, cx) => onClick(e, cx));
  }
  return el.child(label);
}

export function spinner(t, size = 14, color) {
  return svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().text_color(color ?? t.muted).spin(900);
}
