// Meherdr sidebar (Catppuccin Mocha + T3 Code conversation card layout):
// - Resolves active harness conversation titles for Antigravity (agy) and OpenCode
//   from local read-only caches when tabs aren't manually named.
// - Flat seamless chrome matching the Meherdr top bar and pane headers.
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, exec, home, keys, layout, openOverlay, props, run, setAgentOrder, setShared, shared, spaces, panes, settings, terminals, theme, updates, window, checking } from "herdr";
import { findNode, hideSidebar } from "./sidebar.js";

function toggleSideFull() {
  const root = layout();
  const sidebar = findNode(root, "sidebar");
  const panel = findNode(root, "panel");
  if (shared("t3.sideFull")) {
    setShared("t3.sideFull", false);
    run("layout.show", { id: "work" });
    run("layout.show", { id: "main" });
    run("layout.resize", { id: "sidebar", px: Number(shared("t3.sidePx")) || 288 });
  } else {
    const curSide = Number(shared("t3.sideW")) || sidebar?.size?.px || 288;
    const curWork = Number(shared("t3.workW")) || 0;
    if (curSide < 1000) setShared("t3.sidePx", curSide);
    setShared("t3.sideFull", true);
    if (panel && !panel.hidden && curWork > 0) {
      const totalW = curSide + curWork;
      const panelW = Math.max(300, Math.min(totalW - 360, panel.size?.px || 440));
      const target = Math.max(320, totalW - panelW - 1);
      run("layout.show", { id: "work" });
      run("layout.hide", { id: "main" });
      run("layout.resize", { id: "sidebar", px: target });
    } else if (panel && !panel.hidden) {
      run("layout.show", { id: "work" });
      run("layout.hide", { id: "main" });
      run("layout.resize", { id: "sidebar", px: 900 });
    } else {
      run("layout.hide", { id: "work" });
      run("layout.resize", { id: "sidebar", px: 4000 });
    }
  }
}

const PALETTE = ["ansi5", "ansi6", "ansi4", "ansi3", "ansi2", "ansi1"];

// Read-only Python helper that maps workspace directories to active conversation
// titles from Antigravity CLI and OpenCode local databases.
const RESOLVE_TITLES_SCRIPT = [
  "import os, json, sqlite3",
  "from pathlib import Path",
  "home = os.path.expanduser('~')",
  "agy = {}",
  "opencode = {}",
  "agy_usage = {}",
  "opencode_usage = {}",
  "try:",
  "    lc_path = os.path.join(home, '.gemini', 'antigravity-cli', 'cache', 'last_conversations.json')",
  "    meta_path = os.path.join(home, '.gemini', 'antigravity-cli', 'cache', 'conversation_metadata.json')",
  "    lc = json.load(open(lc_path)) if os.path.exists(lc_path) else {}",
  "    convs = {}",
  "    if os.path.exists(meta_path):",
  "        raw = json.load(open(meta_path))",
  "        if isinstance(raw, dict):",
  "            convs = raw.get('conversations') or {}",
  "    db_path = os.path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db')",
  "    db_titles = {}",
  "    if os.path.exists(db_path):",
  "        con = sqlite3.connect(Path(db_path).as_uri() + '?mode=ro', uri=True, timeout=1)",
  "        for cid, title in con.execute('select conversation_id, title from conversation_summaries where title is not null and title != \"\"'):",
  "            db_titles[cid] = title",
  "        con.close()",
  "    cid_by_dir = {}",
  "    for d, cid in lc.items():",
  "        if not cid:",
  "            continue",
  "        rp = os.path.realpath(d)",
  "        cid_by_dir[rp] = cid",
  "        title = None",
  "        entry = convs.get(cid)",
  "        if isinstance(entry, dict):",
  "            title = (entry.get('summary') or {}).get('Title') or entry.get('Title')",
  "        if not title:",
  "            title = db_titles.get(cid)",
  "        if title:",
  "            agy[rp] = str(title).strip()",
  "    ag_cache = os.path.join(home, '.t3', 'userdata', 'usage-antigravity-cache-v1.json')",
  "    if cid_by_dir and os.path.exists(ag_cache):",
  "        raw_u = json.load(open(ag_cache))",
  "        dbs = raw_u.get('databases') or {}",
  "        tok_by_cid = {}",
  "        wanted = set(cid_by_dir.values())",
  "        for dbp, val in dbs.items():",
  "            base = os.path.basename(dbp)",
  "            cid = base[:-3] if base.endswith('.db') else base",
  "            if cid in wanted:",
  "                tot = 0",
  "                for r in (val.get('c') or []):",
  "                    if len(r) >= 7:",
  "                        tot += int(r[3] or 0) + int(r[4] or 0) + int(r[5] or 0) + int(r[6] or 0)",
  "                if tot > 0:",
  "                    tok_by_cid[cid] = tot",
  "        for rp, cid in cid_by_dir.items():",
  "            if cid in tok_by_cid:",
  "                agy_usage[rp] = {'tokens': tok_by_cid[cid], 'cost': 0}",
  "except Exception:",
  "    pass",
  "try:",
  "    base = os.environ.get('XDG_DATA_HOME') or os.path.join(home, '.local', 'share')",
  "    op_db = os.path.join(base, 'opencode', 'opencode.db')",
  "    if os.path.exists(op_db):",
  "        con = sqlite3.connect(Path(op_db).as_uri() + '?mode=ro', uri=True, timeout=1)",
  "        cur = con.cursor()",
  "        tables = set(r[0] for r in cur.execute(\"select name from sqlite_master where type='table'\"))",
  "        tbl = 'session_v2' if 'session_v2' in tables else ('session' if 'session' in tables else None)",
  "        if tbl:",
  "            try:",
  "                rows = cur.execute('select directory, title, coalesce(tokens_input,0)+coalesce(tokens_output,0)+coalesce(tokens_cache_read,0)+coalesce(tokens_cache_write,0), coalesce(cost,0) from ' + tbl + ' where parent_id is null and title is not null and title != \"\" order by time_updated desc limit 200').fetchall()",
  "            except sqlite3.OperationalError:",
  "                rows = cur.execute('select directory, title, coalesce(tokens_input,0)+coalesce(tokens_output,0)+coalesce(tokens_cache_read,0)+coalesce(tokens_cache_write,0), coalesce(cost,0) from ' + tbl + ' where title is not null and title != \"\" order by time_updated desc limit 200').fetchall()",
  "            for d, title, tok, cost in rows:",
  "                if d:",
  "                    rp = os.path.realpath(d)",
  "                    if rp not in opencode:",
  "                        opencode[rp] = str(title).strip()",
  "                        opencode_usage[rp] = {'tokens': int(tok or 0), 'cost': float(cost or 0)}",
  "        con.close()",
  "except Exception:",
  "    pass",
  "print(json.dumps({'agy': agy, 'opencode': opencode, 'usage': {'agy': agy_usage, 'opencode': opencode_usage}}))",
].join("\n");

function formatShortcut(keysList, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return (keysList ?? "").split(/\p{White_Space}+/u).filter(Boolean).map((stroke) => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i], lower = lowerAscii(part), mod = modifier.get(lower);
      if (mod) held.add(mod);
      else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) { key = "-"; break; }
      else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) { key = part; i++; }
      else return stroke;
    }
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find((mod) => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter((mod) => held.has(mod)).map((mod) => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function fmtTok(n) {
  n = Number(n) || 0;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2).replace(/\.?0+$/, "")}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}

function harnessUsage(lead, space, titles) {
  if (!lead?.program?.agent || !titles?.usage || space?.machine) return null;
  const cwd = lead.cwd || space?.folder;
  if (!cwd) return null;
  const key = lead.program.key;
  if (key === "antigravity") return titles.usage.agy?.[cwd] ?? null;
  if (key === "opencode") return titles.usage.opencode?.[cwd] ?? null;
  return null;
}

function harnessTitle(lead, space, titles) {
  if (!lead?.program?.agent || !titles) return null;
  if (space?.machine) return null;
  const cwd = lead.cwd || space?.folder;
  if (!cwd) return null;
  const key = lead.program.key;
  if (key === "antigravity") return titles.agy?.[cwd] ?? null;
  if (key === "opencode") return titles.opencode?.[cwd] ?? null;
  return null;
}

function conversationTitle(tab, lead, space, titles) {
  const prog = lead?.program?.name;
  if (tab?.named && tab.name) return tab.name;
  if (lead?.program?.agent) {
    const live = clean(lead.title);
    const strippedPath = (lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "");
    const isPath = /^[~/]|^[A-Za-z]:\\/.test(strippedPath);
    const generic = new Set(["agy", "antigravity", "opencode", "codex", "claude", "claude-code", "cursor", "copilot", "grok", "omp", "pi"]);
    const telling = live && live !== lead.terminal && live !== prog && !isPath && !live.includes("@") && !generic.has(live.toLowerCase());
    if (telling) return live;
    const fromDb = harnessTitle(lead, space, titles);
    if (fromDb) return fromDb;
  }
  if (lead?.name) return lead.name;
  if (prog) return prog;
  return tab?.name ?? "Terminal";
}

function age(ms) {
  const secs = Math.floor(Math.max(0, ms) / 1000);
  if (secs < 60) return "<1m";
  const minutes = Math.floor(secs / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
const ago = (ts) => (ts ? age(Date.now() - ts) : "");

function tokenOf(a) {
  return `${a.status}:${a.since ?? ""}`;
}
function dismissedMap() {
  const value = shared("t3.dismissed");
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function isDismissed(a, map) {
  return Boolean(a && map[a.address] === tokenOf(a));
}

function groupMode() {
  const value = shared("t3.groupBy");
  return value === "machine" || value === "status" ? value : "project";
}

function hexAlpha(color, alpha) {
  const base = /^#[0-9a-f]{6}/i.exec(color ?? "");
  return base ? base[0] + alpha : color;
}

function spaceColor(space, index, t) {
  const colors = shared("space.colors");
  const stored = colors && typeof colors === "object" && !Array.isArray(colors) ? colors[space.id] : null;
  const name = stored ?? PALETTE[index % PALETTE.length];
  return /^#[0-9a-f]{6}/i.test(name ?? "") ? name.slice(0, 7) : (t[name] ?? t[PALETTE[0]]);
}

function monogram(name) {
  const cleaned = String(name ?? "").trim();
  if (!cleaned) return "WS";
  const parts = cleaned.split(/[-_\s/]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  const letters = [...cleaned];
  return (letters.slice(0, 2).join("") || "?").toUpperCase();
}

function workspaceLabel(space) {
  if (space.branch) return space.branch;
  const h = home();
  if (!space.folder) return "Workspace";
  if (space.folder === h) return "~";
  return "Workspace";
}

function jumpTo(card) {
  run("space.select", { id: card.space.id });
  run("tab.select", { id: card.tab.id });
  if (card.agent) run("agent.focus", { terminal: card.agent.address });
  else if (card.lead?.pane) run("pane.focus", { pane: card.lead.pane });
}

function rightClickTab(card, _e, cx) {
  cx.stop_propagation();
  openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: card.tab.id, space: card.space.id } } });
}

function rightClickSpace(space, _e, cx) {
  cx.stop_propagation();
  openOverlay({ mod: "menu", kind: "popup", width: 220, props: { tab: "space", target: { id: space.id } } });
}

function agentGlyph(program, lead, size, t, active) {
  if (program?.icon) {
    return div().flex_none().opacity(active ? 1 : 0.85)
      .child(program.tint
        ? svg(program.icon).size(size).text_color(active ? t.foreground : t.muted)
        : image(program.icon).size(size));
  }
  return svg("mods/workspace-chrome/terminal.svg").size(size - 1).flex_none()
    .text_color(lead?.program?.agent ? t.accent : t.dim);
}

function subAgentBadge(t, helpers) {
  if (!helpers.length) return null;
  const hasBlocked = helpers.some((h) => h.status === "blocked");
  const hasWorking = helpers.some((h) => h.status === "working");
  const hasDone = helpers.some((h) => h.status === "done");
  const color = hasBlocked ? t.blocked : (hasWorking || hasDone) ? t.done : t.accent;
  return h_flex().gap(2.5).items_center().flex_none()
    .child(svg("mods/workspace-chrome/git-branch.svg").size(10.5).flex_none().text_color(color))
    .child(div().text_size(10.8).font_medium().text_color(color).child(`+${helpers.length}`));
}

function threadCard(t, card) {
  const { tab, space, lead, agent, status, helpers, dismissed, color, usage } = card;
  const usageText = usage && (usage.tokens > 0 || usage.cost > 0)
    ? `${fmtTok(usage.tokens)} tok${usage.cost > 0 ? ` · $${Number(usage.cost).toFixed(2)}` : ""}`
    : null;
  const on = Boolean(space.active && tab.active);
  const pinned = Boolean(agent?.pinned);
  const timeAt = status === "working"
    ? (tab.working_since ?? agent?.since ?? tab.changed_at)
    : (agent?.since ?? tab.changed_at);
  const timeText = ago(timeAt);
  const showBlocked = status === "blocked" && !dismissed;
  const showDone = status === "done" && !dismissed;
  const accentColor = showBlocked ? t.blocked : showDone ? t.done : status === "working" ? t.working : null;
  const badgeBg = hexAlpha(color, "28");
  const helperEl = subAgentBadge(t, helpers);
  const program = agent?.program ?? lead?.program;
  const ws = workspaceLabel(space);

  const tipParts = [
    `${space.name} / ${card.title}`,
    space.machine ? `machine: ${space.machine}` : "local",
    space.branch ? `branch: ${space.branch}` : null,
    program?.name ? `agent: ${program.name}` : null,
    status ? `status: ${status}` : null,
    helpers.length ? `helpers: ${helpers.length}` : null,
  ].filter(Boolean);

  return h_flex().id(`t3-thread-${tab.id}`).relative().flex_none().rounded(7).overflow_hidden()
    .when(on, (el) => el.bg(t.selected))
    .when(!on && showBlocked, (el) => el.bg(hexAlpha(t.blocked, "12")))
    .hover((s) => s.bg(on ? t.selected : t.hover))
    .cursor_pointer()
    .tooltip(tipParts.join(" · "))
    .on_click(() => jumpTo(card))
    .on_mouse_down("right", (e, cx) => rightClickTab(card, e, cx))
    .when(Boolean(accentColor), (el) => el.child(div().w(2.5).h_full().flex_none().bg(accentColor)))
    .child(v_flex().flex_1().min_w(0).px(9).py(7).gap(3.5)
      .child(h_flex().gap(6).items_center()
        .child(h_flex().size(17).flex_none().rounded(4).bg(badgeBg).items_center().justify_center()
          .text_color(color).text_size(8.8).font_bold().child(monogram(space.name)))
        .when(pinned, (el) => el.child(svg("mods/workspace-chrome/pin.svg").size(10.5).flex_none().text_color(t.dim)))
        .child(div().min_w(0).truncate().text_size(11.4).text_color(t.muted).child(space.name))
        .when(Boolean(space.machine), (el) => el.child(svg("mods/workspace-chrome/server.svg").size(10.5).flex_none().text_color(t.dim)))
        .child(div().flex_1())
        .when(Boolean(timeText), (el) => el.child(div().flex_none().text_size(10.6).text_color(t.dim).child(timeText))))
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12.8).font_medium()
          .text_color(t.foreground).opacity(on || showBlocked || showDone || status === "working" ? 1 : 0.92)
          .child(card.title))
        .when(showBlocked, (el) => el.child(div().h(16).px(5).rounded(4).flex_none().flex().items_center().justify_center()
          .bg(hexAlpha(t.blocked, "28")).text_color(t.blocked).text_size(9.5).font_semibold().child("Needs you")))
        .when(showDone, (el) => el.child(div().h(16).px(5).rounded(4).flex_none().flex().items_center().justify_center()
          .bg(hexAlpha(t.done, "24")).text_color(t.done).text_size(9.5).font_semibold().child("Done"))))
      .child(h_flex().gap(6).items_center()
        .child(h_flex().gap(4.5).items_center().min_w(0).flex_1()
          .child(svg(space.machine ? "mods/workspace-chrome/server.svg" : "mods/workspace-chrome/monitor.svg").size(11).flex_none().text_color(t.dim))
          .child(div().min_w(0).truncate().text_size(11.2).text_color(t.dim).child(ws)))
        .when(Boolean(usageText), (el) => el.child(div().flex_none().px(5).py(1).rounded(4).bg(t.surface).text_size(10).text_color(t.muted).child(usageText)))
        .when(Boolean(helperEl), (el) => el.child(helperEl))
        .when(status === "working", (el) => el.child(h_flex().gap(3).items_center().flex_none()
          .child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900))
          .when(Boolean(timeText), (x) => x.child(div().text_size(10.6).text_color(t.working).child(timeText)))))
        .when(showBlocked, (el) => el.child(svg("mods/t3-tools/attention.svg").size(12).flex_none().text_color(t.blocked)))
        .when(showDone, (el) => el.child(svg("mods/workspace-chrome/circle-check.svg").size(12).flex_none().text_color(t.done)))
        .child(agentGlyph(program, lead, 14, t, on || status === "working"))));
}

function groupSwitcher(t, mode) {
  const opts = [
    { id: "project", label: "Project" },
    { id: "machine", label: "Machine" },
    { id: "status", label: "Status" },
  ];
  return h_flex().flex_none().px(8).pt(4).pb(6).gap(6).items_center()
    .child(div().flex_none().text_size(10.8).font_medium().text_color(t.dim).child("Group"))
    .child(div().flex_1())
    .child(h_flex().gap(1).flex_none()
      .children(opts.map((o) => h_flex().id(`t3-group-${o.id}`).h(22).px(7).flex_none().items_center().rounded(5)
        .text_size(10.8).cursor_pointer()
        .when(o.id === mode, (el) => el.bg(t.selected).text_color(t.foreground).font_medium())
        .when(o.id !== mode, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { setShared("t3.groupBy", o.id); cx.notify(); })
        .child(o.label))));
}

function sectionHeading(t, text, count, color) {
  return h_flex().h(26).flex_none().px(8).mt(2).gap(6).items_center()
    .text_size(11).font_semibold().text_color(color ?? t.dim)
    .child(div().child(text))
    .when(count > 0, (el) => el.child(div().opacity(0.75).child(String(count))));
}

export default class T3Side extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "top";
    this.titles = null;
    this.loadingTitles = false;
    if (checking()) return;
    if (this.part === "list") {
      this.refreshTitles(cx);
      cx.timer.every(10000, (cx) => {
        if (window()?.visible) this.refreshTitles(cx);
      });
    }
    cx.timer.every(30000, (cx) => { if (window()?.visible) cx.notify(); });
  }

  refreshTitles(cx) {
    if (checking() || this.loadingTitles) return;
    this.loadingTitles = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python3", ["-c", RESOLVE_TITLES_SCRIPT], { timeout: 6000 });
        if (r.code === 0 && r.stdout.trim()) {
          const parsed = JSON.parse(r.stdout.trim());
          if (parsed && typeof parsed === "object") {
            const nextKey = JSON.stringify(parsed);
            if (nextKey !== this.titlesKey) {
              this.titlesKey = nextKey;
              this.titles = parsed;
              setShared("t3.titles", parsed);
              cx.notify();
            }
          }
        }
      } catch {
      } finally {
        this.loadingTitles = false;
      }
    });
  }

  top(t) {
    const mac = window()?.platform === "macos";
    const hint = formatShortcut(keys().find((k) => k.section === "global" && k.action === "app.palette")?.keys, mac);
    const iconButton = (id, icon, tip, action) => h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(5)
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(action).child(svg(icon).size(14.5));
    return v_flex().size_full().bg(t.chrome)
      .on_size_change(({ width }) => {
        const logical = Math.round(width / (settings().zoom || 1));
        if (logical > 0 && logical !== shared("t3.sideW")) setShared("t3.sideW", logical);
      })
      .child(h_flex().h(42).items_center().gap(8).px(10).when(mac, (el) => el.pl(74)).border_b(1).border_color(t.border)
        .child(image("frame/welcome/herdr.png").size(18).rounded(4).flex_none())
        .child(div().text_size(13.2).font_semibold().text_color(t.foreground).child("Meherdr"))
        .child(div().flex_1())
        .child(iconButton("t3-sidebar-new", "mods/workspace-chrome/plus.svg", "New space", () => run("space.new")))
        .child(iconButton("t3-sidebar-full", shared("t3.sideFull") ? "mods/pane/unzoom.svg" : "mods/pane/zoom.svg", shared("t3.sideFull") ? "Restore sidebar size" : "Expand sidebar to full width", () => toggleSideFull()))
        .child(iconButton("t3-sidebar-hide", "mods/workspace-chrome/sidebar.svg", "Hide sidebar", () => hideSidebar())))
      .child(h_flex().id("t3-search").h(30).mx(8).mt(7).mb(5).flex_none().items_center().px(9).gap(8).rounded(6)
        .bg(t.surface).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => run("app.palette"))
        .child(svg("mods/workspace-chrome/search.svg").size(13.5).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_size(12.2).child("Search"))
        .when(Boolean(hint), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(hint))));
  }

  list(t) {
    const allSpaces = spaces();
    const allAgents = agents();
    const allPanes = panes();
    const allTerminals = terminals();
    const dis = dismissedMap();

    const helpersByParent = new Map();
    for (const term of allTerminals) {
      if (!term?.parent || term.state === "finished") continue;
      if (!helpersByParent.has(term.parent)) helpersByParent.set(term.parent, []);
      helpersByParent.get(term.parent).push(term);
    }

    const leadPanes = new Map();
    for (const pane of allPanes) {
      if (!pane.terminal) continue;
      const lead = leadPanes.get(pane.tab);
      if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) {
        leadPanes.set(pane.tab, pane);
      }
    }

    const cards = [];
    allSpaces.forEach((space, si) => {
      for (const tab of space.tabs ?? []) {
        const lead = leadPanes.get(tab.id) ?? allPanes.find((p) => p.tab === tab.id);
        const ags = allAgents.filter((a) => a.tab === tab.id);
        const wanted = tab.status ?? null;
        const agent = ags.find((a) => a.status === wanted && a.address === lead?.terminal)
          ?? ags.find((a) => a.status === wanted)
          ?? ags.find((a) => a.address === lead?.terminal)
          ?? ags[0] ?? null;
        const status = wanted ?? agent?.status ?? null;
        const helpers = agent ? (helpersByParent.get(agent.address) ?? []) : [];
        const dismissed = Boolean(agent && isDismissed(agent, dis));
        cards.push({
          tab, space, lead, agent, status, helpers, dismissed,
          title: conversationTitle(tab, lead, space, this.titles),
          usage: harnessUsage(lead, space, this.titles),
          color: spaceColor(space, si, t),
          pinned: Boolean(agent?.pinned),
        });
      }
    });

    const statusRank = (c) => {
      if (c.status === "blocked" && !c.dismissed) return 0;
      if (c.status === "done" && !c.dismissed) return 1;
      if (c.status === "working") return 2;
      if (c.status === "idle") return 3;
      return 4;
    };
    const sortCards = (list) => [...list].sort((a, b) =>
      (a.pinned === b.pinned ? 0 : a.pinned ? -1 : 1)
      || (statusRank(a) - statusRank(b))
      || ((b.agent?.since ?? b.tab.changed_at ?? 0) - (a.agent?.since ?? a.tab.changed_at ?? 0))
    );

    const mode = groupMode();
    const out = [];
    const orderedAgents = [];
    const pushCard = (c) => {
      out.push(threadCard(t, c));
      if (c.agent) orderedAgents.push(c.agent.address);
    };

    if (cards.length) {
      if (mode === "machine") {
        const byMachine = new Map();
        for (const c of cards) {
          const key = c.space.machine ?? "";
          if (!byMachine.has(key)) byMachine.set(key, []);
          byMachine.get(key).push(c);
        }
        const order = [...byMachine.keys()].sort((a, b) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));
        for (const key of order) {
          const group = sortCards(byMachine.get(key));
          out.push(h_flex().h(26).flex_none().px(8).mt(2).gap(6).items_center()
            .text_size(11).font_semibold().text_color(t.muted)
            .child(svg(key ? "mods/workspace-chrome/server.svg" : "mods/workspace-chrome/monitor.svg").size(12).flex_none().text_color(t.dim))
            .child(div().min_w(0).truncate().child(key || "This computer"))
            .child(div().opacity(0.75).child(String(group.length))));
          for (const c of group) pushCard(c);
        }
      } else if (mode === "status") {
        const blocked = sortCards(cards.filter((c) => c.status === "blocked" && !c.dismissed));
        const done = sortCards(cards.filter((c) => c.status === "done" && !c.dismissed));
        const working = sortCards(cards.filter((c) => c.status === "working"));
        const idle = sortCards(cards.filter((c) => c.status === "idle" || ((c.status === "blocked" || c.status === "done") && c.dismissed)));
        const shell = sortCards(cards.filter((c) => !c.status));
        if (blocked.length) { out.push(sectionHeading(t, "Needs you", blocked.length, t.blocked)); for (const c of blocked) pushCard(c); }
        if (done.length) { out.push(sectionHeading(t, "Done — check", done.length, t.done)); for (const c of done) pushCard(c); }
        if (working.length) { out.push(sectionHeading(t, "Working", working.length, t.working)); for (const c of working) pushCard(c); }
        if (idle.length) { out.push(sectionHeading(t, "Idle", idle.length, t.muted)); for (const c of idle) pushCard(c); }
        if (shell.length) { out.push(sectionHeading(t, "Terminals", shell.length, t.muted)); for (const c of shell) pushCard(c); }
      } else {
        const needs = sortCards(cards.filter((c) => (c.status === "blocked" || c.status === "done") && !c.dismissed));
        const needIds = new Set(needs.map((c) => c.tab.id));
        const working = sortCards(cards.filter((c) => c.status === "working" && !needIds.has(c.tab.id)));
        const workIds = new Set(working.map((c) => c.tab.id));
        const rest = cards.filter((c) => !needIds.has(c.tab.id) && !workIds.has(c.tab.id));

        if (needs.length) {
          out.push(sectionHeading(t, needs.every((c) => c.status === "done") ? "Done — check" : "Needs you", needs.length, needs.some((c) => c.status === "blocked") ? t.blocked : t.done));
          for (const c of needs) pushCard(c);
        }
        if (working.length) {
          out.push(sectionHeading(t, "Working", working.length, t.working));
          for (const c of working) pushCard(c);
        }
        if (rest.length) {
          const pinnedRest = sortCards(rest.filter((c) => c.pinned));
          const unpinnedRest = rest.filter((c) => !c.pinned);
          if (pinnedRest.length) {
            out.push(sectionHeading(t, "Pinned", pinnedRest.length, t.muted));
            for (const c of pinnedRest) pushCard(c);
          }
          if (unpinnedRest.length) {
            const bySpace = new Map();
            for (const c of unpinnedRest) {
              if (!bySpace.has(c.space.id)) bySpace.set(c.space.id, []);
              bySpace.get(c.space.id).push(c);
            }
            for (const group of bySpace.values()) {
              const first = group[0];
              out.push(h_flex().id(`t3-space-${first.space.id}`).h(24).flex_none().px(8).mt(3).gap(6).items_center().rounded(5).cursor_pointer()
                .hover((s) => s.bg(t.hover)).on_click(() => run("space.select", { id: first.space.id }))
                .on_mouse_down("right", (e, cx) => rightClickSpace(first.space, e, cx))
                .child(div().size(5).rounded(3).flex_none().bg(first.color))
                .child(div().min_w(0).truncate().text_size(11).font_medium().text_color(t.muted).child(first.space.name))
                .when(Boolean(first.space.machine), (el) => el.child(svg("mods/workspace-chrome/server.svg").size(10).flex_none().text_color(t.dim)))
                .child(div().flex_1())
                .when(Boolean(first.space.branch), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(first.space.branch))));
              for (const c of sortCards(group)) pushCard(c);
            }
          }
        }
      }
    } else {
      out.push(div().px(12).py(10).text_size(12).line_height("18px").text_color(t.dim)
        .child("No conversations yet. Start a space or a new tab to see it here."));
      out.push(h_flex().id("t3-new-space-empty").h(30).mx(4).mt(2).px(10).flex_none().gap(7).items_center().rounded(6)
        .bg(t.surface).text_color(t.foreground).text_size(12.5).cursor_pointer().hover((s) => s.bg(t.selected))
        .on_click(() => run("space.new"))
        .child(svg("mods/workspace-chrome/plus.svg").size(14).flex_none())
        .child("New space"));
    }

    setAgentOrder(orderedAgents);

    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .when(cards.length > 0, (el) => el.child(groupSwitcher(t, mode)))
      .child(v_flex().id("t3-thread-list").flex_1().min_h(0).px(6).pb(10).gap(2)
        .overflow_y_scrollbar().mode("hover").children(out));
  }

  foot(t) {
    const space = spaces().find((s) => s.active);
    const machine = space?.machine ?? null;
    const labelText = machine ?? "This computer";
    const openMachines = () => openOverlay({ mod: "sheet-side", kind: "popup", width: 220, height: 320, props: { menu: "machines" } });
    let hasUpdate = false;
    try {
      const u = updates();
      hasUpdate = Boolean(u?.app?.ready || (u?.app?.available && !(u.mode === "auto" && u.app.downloading)));
    } catch {}
    return h_flex().size_full().px(10).items_center().justify_between().bg(t.chrome).border_t(1).border_color(t.border)
      .child(h_flex().id("t3-machines").h(26).min_w(0).px(6).gap(7).items_center().rounded(5).text_size(11.8)
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().on_click(openMachines)
        .child(svg(machine ? "mods/workspace-chrome/server.svg" : "mods/workspace-chrome/monitor.svg").size(13.5).flex_none())
        .child(div().min_w(0).truncate().child(labelText)))
      .child(h_flex().id("t3-settings").relative().size(26).flex_none().items_center().justify_center().rounded(5)
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip("Settings")
        .on_click(() => run("app.settings"))
        .when(hasUpdate, (el) => el.child(div().absolute().top(4).right(4).size(5).rounded_full().bg(t.accent)))
        .child(svg("mods/workspace-chrome/settings.svg").size(14.5)));
  }

  render() {
    const t = theme();
    switch (this.part) {
      case "list": return this.list(t);
      case "foot": return this.foot(t);
      default: return this.top(t);
    }
  }
}
