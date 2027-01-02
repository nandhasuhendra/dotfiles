// Meherdr sidebar (Catppuccin Mocha + Coordinator-style project tree):
// - Resolves active harness conversation titles for Antigravity (agy) and OpenCode
//   from local read-only caches when tabs aren't manually named.
// - Flat seamless chrome matching the Meherdr top bar and pane headers.
import { View, div, image, svg, Background, PathBuilder } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, exec, home, keys, layout, openOverlay, props, run, setAgentOrder, setShared, shared, spaces, panes, settings, terminals, theme, updates, window, checking } from "herdr";
import { findNode, hideSidebar } from "./sidebar.js";

// Probe Python once for the local title resolver: python3/python on Unix-like
// systems, including the `py -3` launcher on Windows.
let pythonProbe = null;
function pythonCommand() {
  if (!pythonProbe) {
    pythonProbe = (async () => {
      const localWindows = window()?.platform === "windows";
      const candidates = localWindows
        ? [["py", ["-3"]], ["python", []], ["python3", []]]
        : [["python3", []], ["python", []]];
      for (const [cmd, prefix] of candidates) {
        try {
          const r = await exec(cmd, [...prefix, "-c", "import sys; print(sys.version_info[0])"], { timeout: 5000 });
          if (r.code === 0 && String(r.stdout ?? "").trim().startsWith("3")) return { cmd, prefix };
        } catch { /* try the next interpreter */ }
      }
      return localWindows ? { cmd: "python", prefix: [] } : { cmd: "python3", prefix: [] };
    })();
  }
  return pythonProbe;
}

function toggleSideFull() {
  const root = layout();
  const sidebar = findNode(root, "sidebar");
  const panel = findNode(root, "panel");
  if (shared("meherdr.sideFull")) {
    setShared("meherdr.sideFull", false);
    run("layout.show", { id: "work" });
    run("layout.show", { id: "main" });
    run("layout.resize", { id: "sidebar", px: Number(shared("meherdr.sidePx")) || 288 });
  } else {
    const curSide = Number(shared("meherdr.sideW")) || sidebar?.size?.px || 288;
    const curWork = Number(shared("meherdr.workW")) || 0;
    if (curSide < 1000) setShared("meherdr.sidePx", curSide);
    setShared("meherdr.sideFull", true);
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
  "import os, sys, json, sqlite3",
  "from pathlib import Path",
  "home = os.path.expanduser('~')",
  "agy = {}",
  "opencode = {}",
  "agy_usage = {}",
  "opencode_usage = {}",
  "sessions = {}",
  "try:",
  "    if os.name == 'nt':",
  "        sdir = os.path.join(os.environ.get('LOCALAPPDATA') or os.environ.get('APPDATA') or home, 'meherdr')",
  "    elif sys.platform == 'darwin':",
  "        sdir = os.path.join(home, 'Library', 'Caches', 'meherdr')",
  "    else:",
  "        sdir = os.path.join(os.environ.get('XDG_CACHE_HOME') or os.path.join(home, '.cache'), 'meherdr')",
  "    sp = os.path.join(sdir, 'antigravity-sessions-v1.json')",
  "    if os.path.exists(sp):",
  "        with open(sp, encoding='utf-8') as f:",
  "            raw_s = json.load(f)",
  "        if isinstance(raw_s, dict) and isinstance(raw_s.get('sessions'), dict):",
  "            sessions = raw_s['sessions']",
  "except Exception:",
  "    pass",
  "try:",
  "    lc_path = os.path.join(home, '.gemini', 'antigravity-cli', 'cache', 'last_conversations.json')",
  "    meta_path = os.path.join(home, '.gemini', 'antigravity-cli', 'cache', 'conversation_metadata.json')",
  "    lc = {}",
  "    if os.path.exists(lc_path):",
  "        with open(lc_path, encoding='utf-8') as f:",
  "            lc = json.load(f)",
  "    convs = {}",
  "    if os.path.exists(meta_path):",
  "        with open(meta_path, encoding='utf-8') as f:",
  "            raw = json.load(f)",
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
  "        s_usage = sessions.get(cid) or {}",
  "        s_tok = int(s_usage.get('tokens') or 0) if isinstance(s_usage, dict) else 0",
  "        if s_tok > 0:",
  "            agy_usage[rp] = {'tokens': s_tok, 'cost': 0}",
  "        title = None",
  "        entry = convs.get(cid)",
  "        if isinstance(entry, dict):",
  "            title = (entry.get('summary') or {}).get('Title') or entry.get('Title')",
  "        if not title:",
  "            title = db_titles.get(cid)",
  "        if title:",
  "            agy[rp] = str(title).strip()",
  "except Exception:",
  "    pass",
  "try:",
  "    def find_opencode_db():",
  "        cands = []",
  "        xdg = os.environ.get('XDG_DATA_HOME')",
  "        if xdg: cands.append(os.path.join(xdg, 'opencode', 'opencode.db'))",
  "        cands.append(os.path.join(home, '.local', 'share', 'opencode', 'opencode.db'))",
  "        cands.append(os.path.join(home, 'Library', 'Application Support', 'opencode', 'opencode.db'))",
  "        for envk in ('LOCALAPPDATA', 'APPDATA'):",
  "            v = os.environ.get(envk)",
  "            if v: cands.append(os.path.join(v, 'opencode', 'opencode.db'))",
  "        for c in cands:",
  "            if c and os.path.exists(c): return c",
  "        return None",
  "    op_db = find_opencode_db()",
  "    if op_db:",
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

function stripAgentPrefix(title, prog) {
  let s = String(title ?? "").trim();
  if (!s) return "";
  const known = /^(?:antigravity(?:\s+cli)?|agy|opencode(?:\s+cli)?|codex(?:\s+cli)?|claude(?:\s+code)?|gemini(?:\s+cli)?|cursor|copilot|grok|omp|pi)\s*[·\-–—:|]\s*/i;
  s = s.replace(known, "");
  if (prog) {
    const esc = String(prog).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = s.replace(new RegExp(`^${esc}\\s*[·\\-–—:|]\\s*`, "i"), "");
  }
  return s.trim();
}

function conversationTitle(tab, lead, space, titles, cwdCounts) {
  const prog = lead?.program?.name;
  if (tab?.named && tab.name) return stripAgentPrefix(tab.name, prog) || tab.name;
  if (lead?.program?.agent) {
    const live = clean(lead.title);
    const strippedPath = (lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "");
    const isPath = /^[~/]|^[A-Za-z]:\\/.test(strippedPath);
    const generic = new Set(["agy", "antigravity", "opencode", "codex", "claude", "claude-code", "cursor", "copilot", "grok", "omp", "pi"]);
    const telling = live && live !== lead.terminal && live !== prog && !isPath && !live.includes("@") && !generic.has(live.toLowerCase());
    if (telling) return stripAgentPrefix(live, prog) || live;
    const cwd = lead.cwd || space?.folder;
    const dupKey = cwd ? `${space?.id}:${lead.program.key}:${cwd}` : null;
    const isSharedCwd = dupKey && (cwdCounts?.get(dupKey) ?? 1) > 1;
    // Only use cwd-keyed DB titles when unique to one tab in this space.
    if (!isSharedCwd) {
      const fromDb = harnessTitle(lead, space, titles);
      if (fromDb) return stripAgentPrefix(fromDb, prog) || fromDb;
    }
    if (lead?.name) return stripAgentPrefix(lead.name, prog) || lead.name;
    if (isSharedCwd) return tab.position ? `Tab ${tab.position}` : (tab.name || "Session");
  }
  if (lead?.name) return stripAgentPrefix(lead.name, prog) || lead.name;
  return tab?.name || prog || "Terminal";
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
  const value = shared("meherdr.dismissed");
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function isDismissed(a, map) {
  return Boolean(a && map[a.address] === tokenOf(a));
}

function groupMode() {
  const value = shared("meherdr.groupBy");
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

function rgb(hex) {
  const cleanHex = String(hex ?? "#89b4fa").replace("#", "");
  const full = cleanHex.length >= 6 ? cleanHex.slice(0, 6) : "89b4fa";
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

function toHex(parts) {
  return "#" + parts.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
}

function mixHex(a, b, f) {
  const ra = rgb(a), rb = rgb(b);
  return toHex(ra.map((v, i) => v + (rb[i] - v) * f));
}

function luminance(hex) {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function roundedPath(r = 28) {
  const e = `${100 - r}%`, s = `${r}%`;
  return PathBuilder.fill()
    .move_to(s, 0).line_to(e, 0).arc_to(s, s, 0, false, true, "100%", s)
    .line_to("100%", e).arc_to(s, s, 0, false, true, e, "100%")
    .line_to(s, "100%").arc_to(s, s, 0, false, true, 0, e)
    .line_to(0, s).arc_to(s, s, 0, false, true, s, 0)
    .close().build();
}

const TILE_SHAPE = roundedPath(28);

function spaceTile(name, baseHex, size = 18) {
  const base = /^#[0-9a-f]{6}/i.test(baseHex ?? "") ? baseHex.slice(0, 7) : "#89b4fa";
  const fill = Background.linear_gradient(
    180,
    Background.stop(mixHex(base, "#ffffff", 0.18), 0),
    Background.stop(mixHex(base, "#000000", 0.14), 1),
  );
  const dark = luminance(base) > 0.3;
  const letter = dark ? mixHex(base, "#000000", 0.82) : mixHex(base, "#ffffff", 0.94);
  const ch = ([...String(name ?? "?").trim()][0] || "?").toUpperCase();
  return div().relative().size(size).flex_none()
    .child(globalThis.window.paint_path(TILE_SHAPE, fill).absolute().top(0).left(0).size_full())
    .child(h_flex().absolute().top(0).left(0).size_full().items_center().justify_center()
      .child(div().text_size(Math.round(size * 0.6)).font_bold().text_color(letter).child(ch)));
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

function exitRightFull() {
  if (!shared("meherdr.full")) return;
  setShared("meherdr.full", false);
  const workW = Number(shared("meherdr.workW")) || 1200;
  const saved = Number(shared("meherdr.panelPx")) || 440;
  const clamped = workW > 0 ? Math.min(saved, Math.max(300, workW - 280)) : saved;
  run("layout.show", { id: "main" });
  run("layout.resize", { id: "panel", px: clamped });
}

function jumpTo(card) {
  exitRightFull();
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

function compactUsage(usage) {
  if (!usage || (!(usage.tokens > 0) && !(usage.cost > 0))) return null;
  const parts = [];
  if (usage.tokens > 0) parts.push(fmtTok(usage.tokens));
  if (usage.cost > 0) parts.push(`$${Number(usage.cost).toFixed(2)}`);
  return parts.join(" · ");
}

function threadCard(t, card, opts = {}) {
  const { tree = false, isLast = false, showSpace = false, drag = null, tabIndex = 0 } = opts;
  const { tab, space, lead, agent, status, helpers, dismissed, color, usage } = card;
  const usageText = compactUsage(usage);
  const on = Boolean(space.active && tab.active);
  const pinned = Boolean(agent?.pinned);
  const timeAt = status === "working"
    ? (tab.working_since ?? agent?.since ?? tab.changed_at)
    : (agent?.since ?? tab.changed_at);
  const timeText = ago(timeAt);
  const showBlocked = status === "blocked" && !dismissed;
  const showDone = status === "done" && !dismissed;
  const helperEl = subAgentBadge(t, helpers);
  const program = agent?.program ?? lead?.program;

  const isDragging = drag?.dragTab === tab.id;
  const isDropTarget = drag?.dragTab && drag.dragTab !== tab.id && drag.dragTabSpace === space.id && drag.hoverTab === tab.id;

  const tipParts = [
    `${space.name} / ${card.title}`,
    space.machine ? `machine: ${space.machine}` : "local",
    space.branch ? `branch: ${space.branch}` : null,
    program?.name ? `agent: ${program.name}` : null,
    status ? `status: ${status}` : null,
    usageText ? `usage: ${usageText}` : null,
    helpers.length ? `helpers: ${helpers.length}` : null,
  ].filter(Boolean);

  const dotColor = showBlocked ? t.blocked : showDone ? t.done : null;
  const rowHeight = tree ? 42 : 44;
  const topRow = h_flex().w_full().min_w(0).gap(6).items_center()
    .child(agentGlyph(program, lead, 13, t, on || status === "working" || showBlocked))
    .when(pinned, (el) => el.child(svg("mods/workspace-chrome/pin.svg").size(9.5).flex_none().text_color(t.dim)))
    .child(div().flex_1().min_w(0).truncate().text_size(12.2)
      .when(on, (el) => el.font_medium())
      .text_color(on || showBlocked || showDone ? t.foreground : status === "working" ? t.foreground : t.muted)
      .child(card.title));

  const metaRow = h_flex().w_full().min_w(0).pl(19).gap(6).items_center()
    .when(showSpace, (el) => el.child(div().flex_none().text_size(10.2).text_color(t.dim).child(space.name)))
    .when(Boolean(usageText), (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child(usageText)))
    .when(Boolean(helperEl), (el) => el.child(helperEl))
    .child(div().flex_1().min_w(0))
    .when(!on && Boolean(lead?.terminal), (el) => el
      .child(
        h_flex().id(`meherdr-mention-${tab.id}`).size(17).flex_none().items_center().justify_center().rounded(4)
          .text_size(10.2).font_semibold().text_color(t.dim)
          .hover((s) => s.bg(t.selected).text_color(t.accent))
          .tooltip("Mention this conversation in the active terminal")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            openOverlay({
              mod: "meherdr-mention",
              kind: "popup",
              width: 340,
              height: 290,
              props: {
                target: {
                  terminal: lead.terminal,
                  tabId: tab.id,
                  spaceId: space.id,
                  spaceName: space.name || "Workspace",
                  title: card.title,
                  program: program?.name ?? "Terminal",
                  status,
                  cwd: lead.cwd || space.folder || "",
                },
              },
            });
          })
          .child("@")))
    .when(status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(10.5).flex_none().text_color(t.working).spin(900)))
    .when(Boolean(dotColor), (el) => el.child(div().size(6).rounded_full().flex_none().bg(dotColor)))
    .when(!dotColor && status !== "working" && Boolean(timeText), (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).opacity(0.75).child(timeText)));

  const rowContent = v_flex().flex_1().min_w(0).h(rowHeight).px(tree ? 6 : 8).py(4).gap(2).justify_center().rounded(5)
    .when(isDropTarget, (el) => el.border_t(2).border_color(t.accent))
    .when(on, (el) => el.bg(t.selected))
    .when(!on && showBlocked, (el) => el.bg(hexAlpha(t.blocked, "10")))
    .hover((s) => s.bg(on ? t.selected : t.hover))
    .child(topRow)
    .child(metaRow);

  return h_flex().id(`meherdr-thread-${tab.id}`).relative().flex_none().h(rowHeight).items_center()
    .when(isDragging, (el) => el.opacity(0.5))
    .when(tree, (el) => el.pl(42).pr(2)
      // Smooth rounded L-shaped tree connector aligned under the monogram tile
      .when(!isLast, (x) => x.child(div().absolute().left(28).top(0).w(1.5).h("100%").bg(t.border)))
      .child(div().absolute().left(28).top(0).w(12).h(15).border_l(1.5).border_b(1.5).border_color(t.border).rounded_bl(5)))
    .when(!tree, (el) => el.px(2))
    .cursor_pointer()
    .tooltip(tipParts.join(" · "))
    .on_hover((hovered, cx) => {
      if (!drag) return;
      if (hovered && drag.dragTab && drag.dragTabSpace === space.id && drag.hoverTab !== tab.id) {
        drag.hoverTab = tab.id;
        cx.notify();
      } else if (!hovered && drag.hoverTab === tab.id) {
        drag.hoverTab = null;
        cx.notify();
      }
    })
    .on_mouse_down("left", (e, cx) => {
      if (!drag) return;
      cx.stop_propagation();
      if (e.click_count === 2) {
        drag.dragTab = null;
        drag.dragTabSpace = null;
        drag.hoverTab = null;
        run("tab.rename", { id: tab.id });
        return;
      }
      drag.dragTab = tab.id;
      drag.dragTabSpace = space.id;
      drag.hoverTab = null;
    })
    .on_mouse_up("left", (_e, cx) => {
      if (!drag || !drag.dragTab) { jumpTo(card); return; }
      cx.stop_propagation();
      const from = drag.dragTab;
      const fromSpace = drag.dragTabSpace;
      drag.dragTab = null;
      drag.dragTabSpace = null;
      drag.hoverTab = null;
      if (from && from !== tab.id && fromSpace === space.id) {
        run("tab.move", { id: from, index: tabIndex + 1 });
      } else {
        jumpTo(card);
      }
      cx.notify();
    })
    .on_mouse_down("right", (e, cx) => rightClickTab(card, e, cx))
    .child(rowContent);
}

function spaceGroupRow(t, space, group, color, folded, onToggleFold, drag, spaceIndex) {
  const activeInSpace = group.some((c) => c.space.active && c.tab.active);
  const hasBlocked = group.some((c) => c.status === "blocked" && !c.dismissed);
  const hasDone = !hasBlocked && group.some((c) => c.status === "done" && !c.dismissed);
  const hasWorking = !hasBlocked && !hasDone && group.some((c) => c.status === "working");
  const countColor = hasBlocked ? t.blocked : hasDone ? t.done : hasWorking ? t.working : color;
  const branch = space.branch || group.find((c) => c.lead?.branch)?.lead?.branch || null;
  const chevron = folded ? "mods/workspace-chrome/chevron-right.svg" : "mods/workspace-chrome/chevron-down.svg";
  const isDragging = drag?.dragSpace === space.id;
  const isDropTarget = drag?.dragSpace && drag.dragSpace !== space.id && drag.hoverSpace === space.id;
  return h_flex().id(`meherdr-space-${space.id}`).min_h(branch ? 40 : 34).flex_none().px(6).py(4).mt(5).gap(7).items_center().rounded(7).cursor_pointer()
    .when(isDragging, (el) => el.opacity(0.5))
    .when(isDropTarget, (el) => el.border_t(2).border_color(t.accent))
    .when(space.active || activeInSpace, (el) => el.bg(hexAlpha(t.selected, "cc")))
    .when(!(space.active || activeInSpace), (el) => el.hover((s) => s.bg(t.hover)))
    .on_hover((hovered, cx) => {
      if (!drag) return;
      if (hovered && drag.dragSpace && drag.hoverSpace !== space.id) {
        drag.hoverSpace = space.id;
        cx.notify();
      } else if (!hovered && drag.hoverSpace === space.id) {
        drag.hoverSpace = null;
        cx.notify();
      }
    })
    .on_mouse_down("left", (_e, cx) => {
      if (!drag) return;
      cx.stop_propagation();
      drag.dragSpace = space.id;
      drag.hoverSpace = null;
    })
    .on_mouse_up("left", (_e, cx) => {
      if (!drag || !drag.dragSpace) {
        if (space.active || activeInSpace) onToggleFold(space.id, cx);
        else { if (folded) onToggleFold(space.id, cx); run("space.select", { id: space.id }); }
        return;
      }
      cx.stop_propagation();
      const from = drag.dragSpace;
      drag.dragSpace = null;
      drag.hoverSpace = null;
      if (from && from !== space.id) {
        run("space.move", { id: from, index: spaceIndex + 1 });
      } else if (space.active || activeInSpace) {
        onToggleFold(space.id, cx);
      } else {
        if (folded) onToggleFold(space.id, cx);
        run("space.select", { id: space.id });
      }
      cx.notify();
    })
    .on_mouse_down("right", (e, cx) => rightClickSpace(space, e, cx))
    .child(h_flex().id(`meherdr-fold-${space.id}`).h(22).flex_none().gap(3).items_center().rounded(4)
      .cursor_pointer().tooltip(folded ? "Expand space" : "Collapse space")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onToggleFold(space.id, cx); })
      .child(svg(chevron).size(10).flex_none().text_color(t.dim))
      .child(spaceTile(space.name, color, 18)))
    .child(v_flex().flex_1().min_w(0).gap(1.5)
      .child(h_flex().gap(6).items_center().min_w(0)
        .child(div().min_w(0).truncate().text_size(12.6).font_medium()
          .text_color(space.active || activeInSpace ? t.foreground : t.muted)
          .child(space.name))
        .child(div().flex_none().text_size(11.2).font_medium().text_color(countColor).child(String(group.length)))
        .when(Boolean(space.machine), (el) => el.child(svg("mods/workspace-chrome/server.svg").size(10).flex_none().text_color(t.dim))))
      .when(Boolean(branch), (el) => el.child(h_flex().gap(4).items_center().min_w(0)
        .child(svg("mods/workspace-chrome/branch.svg").size(9.5).flex_none().text_color(t.dim))
        .child(div().min_w(0).truncate().text_size(10.2).text_color(t.dim).child(branch)))))
    .when(hasBlocked, (el) => el.child(div().h(17).px(6).rounded(4).flex_none().flex().items_center().justify_center()
      .bg(hexAlpha(t.blocked, "28")).text_color(t.blocked).text_size(9.5).font_semibold().child("Needs you")))
    .when(hasDone && !hasBlocked, (el) => el.child(div().size(6).rounded_full().flex_none().bg(t.done)))
    .when(hasWorking && !hasBlocked && !hasDone, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(10.5).flex_none().text_color(t.working).spin(900)));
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
      .children(opts.map((o) => h_flex().id(`meherdr-group-${o.id}`).h(22).px(7).flex_none().items_center().rounded(5)
        .text_size(10.8).cursor_pointer()
        .when(o.id === mode, (el) => el.bg(t.selected).text_color(t.foreground).font_medium())
        .when(o.id !== mode, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { setShared("meherdr.groupBy", o.id); cx.notify(); })
        .child(o.label))));
}

function sectionHeading(t, text, count, color) {
  return h_flex().h(26).flex_none().px(8).mt(2).gap(6).items_center()
    .text_size(11).font_semibold().text_color(color ?? t.dim)
    .child(div().child(text))
    .when(count > 0, (el) => el.child(div().opacity(0.75).child(String(count))));
}

export default class MeherdrSide extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "top";
    this.titles = null;
    this.loadingTitles = false;
    this.dragTab = null;
    this.dragTabSpace = null;
    this.hoverTab = null;
    this.dragSpace = null;
    this.hoverSpace = null;
    const savedFolded = shared("meherdr.folded");
    this.folded = new Set(Array.isArray(savedFolded) ? savedFolded : []);
    if (checking()) return;
    if (this.part === "list") {
      this.refreshTitles(cx);
      this.refreshUsage(cx);
      cx.timer.every(10000, (cx) => {
        if (window()?.visible) this.refreshTitles(cx);
      });
      cx.timer.every(60000, (cx) => {
        if (window()?.visible) this.refreshUsage(cx);
      });
    }
    cx.timer.every(30000, (cx) => { if (window()?.visible) cx.notify(); });
  }

  refreshUsage(cx) {
    if (checking() || this.scanningUsage) return;
    this.scanningUsage = true;
    cx.spawn(async () => {
      try {
        const py = await pythonCommand();
        await exec(py.cmd, [...py.prefix, appHome() + "/mods/meherdr-tools/usage_scan.py"], { timeout: 45000 });
      } catch {
      } finally {
        this.scanningUsage = false;
      }
    });
  }

  refreshTitles(cx) {
    if (checking() || this.loadingTitles) return;
    this.loadingTitles = true;
    cx.spawn(async (cx) => {
      try {
        const py = await pythonCommand();
        const r = await exec(py.cmd, [...py.prefix, "-c", RESOLVE_TITLES_SCRIPT], { timeout: 6000 });
        if (r.code === 0 && r.stdout.trim()) {
          const parsed = JSON.parse(r.stdout.trim());
          if (parsed && typeof parsed === "object") {
            const nextKey = JSON.stringify(parsed);
            if (nextKey !== this.titlesKey) {
              this.titlesKey = nextKey;
              this.titles = parsed;
              setShared("meherdr.titles", parsed);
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
    const w = window();
    const mac = w?.platform === "macos";
    const root = layout();
    const tl = Array.isArray(root?.traffic_lights) ? root.traffic_lights : [12, 16];
    const zoom = settings().zoom || 1;
    // Match the shipped macOS titlebar: leave room for the system traffic
    // lights at the layout's declared position, scaled with the app zoom.
    const lightsPad = mac && w?.titlebar === "none" && !w.fullscreen
      ? Math.max(10, Math.ceil(((Number(tl[0]) || 0) + 64) / zoom))
      : 10;
    const hint = formatShortcut(keys().find((k) => k.section === "global" && k.action === "app.palette")?.keys, mac);
    const iconButton = (id, icon, tip, action) => h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(5)
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(action).child(svg(icon).size(14.5));
    return v_flex().size_full().bg(t.chrome)
      .on_size_change(({ width }) => {
        const logical = Math.round(width / (settings().zoom || 1));
        if (logical > 0 && logical !== shared("meherdr.sideW")) setShared("meherdr.sideW", logical);
      })
      .child(h_flex().h(42).items_center().gap(8).pl(lightsPad).pr(10).border_b(1).border_color(t.border)
        .child(image("frame/welcome/herdr.png").size(18).rounded(4).flex_none())
        .child(div().text_size(13.2).font_semibold().text_color(t.foreground).child("Meherdr"))
        .child(div().flex_1())
        .child(h_flex().id("meherdr-sidebar-mention").size(26).flex_none().items_center().justify_center().rounded(5)
          .text_size(13).font_semibold().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.accent))
          .cursor_pointer().tooltip("Mention another conversation")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => openOverlay({ mod: "meherdr-mention", kind: "popup", width: 380, height: 380 }))
          .child("@"))
        .child(iconButton("meherdr-sidebar-new", "mods/workspace-chrome/plus.svg", "New space", () => run("space.new")))
        .child(iconButton("meherdr-sidebar-full", shared("meherdr.sideFull") ? "mods/pane/unzoom.svg" : "mods/pane/zoom.svg", shared("meherdr.sideFull") ? "Restore sidebar size" : "Expand sidebar to full width", () => toggleSideFull()))
        .child(iconButton("meherdr-sidebar-hide", "mods/workspace-chrome/sidebar.svg", "Hide sidebar", () => hideSidebar())))
      .child(h_flex().id("meherdr-search").h(30).mx(8).mt(7).mb(5).flex_none().items_center().px(9).gap(8).rounded(6)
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

    const cwdCounts = new Map();
    allSpaces.forEach((space) => {
      for (const tab of space.tabs ?? []) {
        const lead = leadPanes.get(tab.id) ?? allPanes.find((p) => p.tab === tab.id);
        const cwd = lead?.cwd || space?.folder;
        if (lead?.program?.agent && cwd) {
          const k = `${space.id}:${lead.program.key}:${cwd}`;
          cwdCounts.set(k, (cwdCounts.get(k) ?? 0) + 1);
        }
      }
    });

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
          tab, space, spaceIndex: si, lead, agent, status, helpers, dismissed,
          title: conversationTitle(tab, lead, space, this.titles, cwdCounts),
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
    const pushCard = (c, opts) => {
      out.push(threadCard(t, c, opts));
      if (c.agent) orderedAgents.push(c.agent.address);
    };
    const toggleFold = (spaceId, cx) => {
      if (this.folded.has(spaceId)) this.folded.delete(spaceId);
      else this.folded.add(spaceId);
      setShared("meherdr.folded", [...this.folded]);
      cx.notify();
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
          out.push(h_flex().h(26).flex_none().px(8).mt(4).gap(6).items_center()
            .text_size(11).font_semibold().text_color(t.muted)
            .child(svg(key ? "mods/workspace-chrome/server.svg" : "mods/workspace-chrome/monitor.svg").size(12).flex_none().text_color(t.dim))
            .child(div().min_w(0).truncate().child(key || "This computer"))
            .child(div().opacity(0.7).child(String(group.length))));
          for (const c of group) pushCard(c, { showSpace: true });
        }
      } else if (mode === "status") {
        const blocked = sortCards(cards.filter((c) => c.status === "blocked" && !c.dismissed));
        const done = sortCards(cards.filter((c) => c.status === "done" && !c.dismissed));
        const working = sortCards(cards.filter((c) => c.status === "working"));
        const idle = sortCards(cards.filter((c) => c.status === "idle" || ((c.status === "blocked" || c.status === "done") && c.dismissed)));
        const shell = sortCards(cards.filter((c) => !c.status));
        if (blocked.length) { out.push(sectionHeading(t, "Needs you", blocked.length, t.blocked)); for (const c of blocked) pushCard(c, { showSpace: true }); }
        if (done.length) { out.push(sectionHeading(t, "Done — check", done.length, t.done)); for (const c of done) pushCard(c, { showSpace: true }); }
        if (working.length) { out.push(sectionHeading(t, "Working", working.length, t.working)); for (const c of working) pushCard(c, { showSpace: true }); }
        if (idle.length) { out.push(sectionHeading(t, "Idle", idle.length, t.muted)); for (const c of idle) pushCard(c, { showSpace: true }); }
        if (shell.length) { out.push(sectionHeading(t, "Terminals", shell.length, t.muted)); for (const c of shell) pushCard(c, { showSpace: true }); }
      } else {
        // Keep every tab nested under its own project/space in manual tab order
        // so dragging tabs and spaces reorders them cleanly without snapping back.
        const bySpace = new Map();
        for (const c of cards) {
          if (!bySpace.has(c.space.id)) bySpace.set(c.space.id, []);
          bySpace.get(c.space.id).push(c);
        }
        for (const group of bySpace.values()) {
          const first = group[0];
          const isFolded = this.folded.has(first.space.id);
          out.push(spaceGroupRow(t, first.space, group, first.color, isFolded, toggleFold, this, first.spaceIndex));
          if (!isFolded) {
            group.forEach((c, idx) => pushCard(c, { tree: true, isLast: idx === group.length - 1, drag: this, tabIndex: idx }));
          } else {
            for (const c of group) if (c.agent) orderedAgents.push(c.agent.address);
          }
        }
      }
    } else {
      out.push(div().px(12).py(10).text_size(12).line_height("18px").text_color(t.dim)
        .child("No conversations yet. Start a space or a new tab to see it here."));
      out.push(h_flex().id("meherdr-new-space-empty").h(30).mx(4).mt(2).px(10).flex_none().gap(7).items_center().rounded(6)
        .bg(t.surface).text_color(t.foreground).text_size(12.5).cursor_pointer().hover((s) => s.bg(t.selected))
        .on_click(() => run("space.new"))
        .child(svg("mods/workspace-chrome/plus.svg").size(14).flex_none())
        .child("New space"));
    }

    setAgentOrder(orderedAgents);

    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .when(cards.length > 0, (el) => el.child(groupSwitcher(t, mode)))
      .child(v_flex().id("meherdr-thread-list").flex_1().min_h(0).px(6).pb(10).gap(2)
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
      .child(h_flex().id("meherdr-machines").h(26).min_w(0).px(6).gap(7).items_center().rounded(5).text_size(11.8)
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().on_click(openMachines)
        .child(svg(machine ? "mods/workspace-chrome/server.svg" : "mods/workspace-chrome/monitor.svg").size(13.5).flex_none())
        .child(div().min_w(0).truncate().child(labelText)))
      .child(h_flex().id("meherdr-settings").relative().size(26).flex_none().items_center().justify_center().rounded(5)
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
