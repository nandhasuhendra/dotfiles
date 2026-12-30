// Flat, seamless top bar for Meherdr: clean underline tabs on the left,
// borderless flat panel tools (Inbox, PR, Issues, Usage, Files, Changes) and
// flat window controls on the right.
import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { Button, h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, checking, run, openOverlay, closeOverlay, props, theme, window, shared, setShared, layout, settings, agents } from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

const PANELS = [
  { id: "inbox", label: "Inbox", icon: "mods/meherdr-tools/inbox.svg" },
  { id: "changes", label: "Changes", icon: "mods/changes/changes.svg" },
  { id: "pr", label: "Pull Request", icon: "mods/meherdr-tools/pr.svg" },
  { id: "issues", label: "Issues", icon: "mods/meherdr-tools/issue.svg" },
  { id: "files", label: "Files", icon: "mods/files/file.svg" },
  { id: "docs", label: "Docs", icon: "mods/markdown-reader/book.svg" },
  { id: "usage", label: "Usage", icon: "mods/meherdr-tools/usage.svg" },
];
const PANEL_IDS = PANELS.map((p) => p.id);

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

function label(tab, lead, space, cwdCounts) {
  const prog = lead?.program?.name;
  if (tab.named && tab.name) return stripAgentPrefix(tab.name, prog) || tab.name;
  if (lead?.program?.agent) {
    const live = clean(lead.title);
    const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const generic = new Set(["agy", "antigravity", "opencode", "codex", "claude", "claude-code", "cursor", "copilot", "grok", "omp", "pi"]);
    const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && !generic.has(live.toLowerCase());
    if (telling) return stripAgentPrefix(live, prog) || live;
    const titles = shared("meherdr.titles");
    const cwd = lead.cwd || space?.folder;
    const dupKey = cwd ? `${lead.program.key}:${cwd}` : null;
    const isSharedCwd = dupKey && (cwdCounts?.get(dupKey) ?? 1) > 1;
    // Only apply the cwd-keyed DB title when it uniquely identifies this tab;
    // multiple agents in the same folder should never share one stale title.
    if (titles && typeof titles === "object" && !space?.machine && cwd && !isSharedCwd) {
      const resolved = lead.program.key === "antigravity" ? titles.agy?.[cwd]
        : lead.program.key === "opencode" ? titles.opencode?.[cwd] : null;
      if (resolved) return stripAgentPrefix(resolved, prog) || resolved;
    }
    if (lead?.name) return stripAgentPrefix(lead.name, prog) || lead.name;
    if (isSharedCwd) return tab.position ? `Tab ${tab.position}` : (tab.name || "Session");
  }
  if (lead?.name) return stripAgentPrefix(lead.name, prog) || lead.name;
  return tab.name || prog || "Terminal";
}

export default class Tabs extends View {
  init(_props, cx) {
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
      this.menu.focus.focus();
      return;
    }
    this.pressed = null;
    this.hoverTab = null;
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.shown = [];
    this.widths = new Map();
    this.edges = { left: [], right: [] };
  }

  measure(cx) {
    if (!this.shown.length || this.measuring) return;
    this.measuring = cx.timer.after(30, (cx) => {
      this.measuring = null;
      const next = this.hidden(), key = (e) => `${e.left}|${e.right}`;
      if (key(next) !== key(this.edges)) { this.edges = next; cx.notify(); }
    });
  }

  hidden() {
    const off = this.scroll.offset().x, view = this.scroll.viewport_size().width;
    const left = [], right = [];
    if (view <= 0) return { left, right };
    let x = 0;
    for (const { id } of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined) return this.edges;
      if (x < off - 1) left.unshift(id);
      else if (x + w > off + view + 1) right.push(id);
      x += w;
    }
    return { left, right };
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;
    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  toggleFull(panel) {
    if (!panel) return;
    if (shared("meherdr.full")) {
      setShared("meherdr.full", false);
      const zoom = settings().zoom || 1;
      const workW = this.rowWidth ? Math.round(this.rowWidth / zoom) : Number(shared("meherdr.workW")) || 1200;
      const saved = Number(shared("meherdr.panelPx")) || 440;
      const clamped = workW > 0 ? Math.min(saved, Math.max(300, workW - 280)) : saved;
      run("layout.show", { id: "main" });
      run("layout.resize", { id: "panel", px: clamped });
    } else {
      if (panel.size?.px && panel.size.px < 1000) setShared("meherdr.panelPx", panel.size.px);
      setShared("meherdr.full", true);
      const zoom = settings().zoom || 1;
      const workW = this.rowWidth ? Math.round(this.rowWidth / zoom) : Number(shared("meherdr.workW")) || 1200;
      run("layout.show", { id: "panel" });
      run("layout.hide", { id: "main" });
      run("layout.resize", { id: "panel", px: Math.max(300, workW) });
    }
  }

  togglePanel(id, panel, currentActive) {
    if (!panel) return;
    const isOpen = !panel.hidden;
    if (isOpen && currentActive === id) {
      run("layout.hide", { id: "panel" });
      return;
    }
    setShared("meherdr.panel", id);
    run("layout.select", { stack: "panel-body", child: id });
    if (!isOpen) run("layout.show", { id: "panel" });
  }

  renderMenu(t) {
    const close = () => closeOverlay(props().overlay);
    const allPanes = panes();
    const tabs = (spaces().find((s) => s.active)?.tabs ?? []).filter((tab) => this.menu.ids.includes(tab.id));
    const pick = (tab) => { close(); run("tab.select", { id: tab.id }); };
    return v_flex().id("hidden-tabs").track_focus(this.menu.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(tabs.length > 9, (el) => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menu.scroll.scroll_to_item(this.menu.at);
        }
        else if (e.key === "enter") { if (tabs[this.menu.at]) pick(tabs[this.menu.at]); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const lead = allPanes.find((p) => p.tab === tab.id && p.program?.agent) ?? allPanes.find((p) => p.tab === tab.id);
        const program = lead?.program;
        return h_flex().id(`hidden-tab-${tab.id}`).h(31).px(8).gap(9).rounded(6).items_center().flex_none()
          .text_color(t.foreground).when(i === this.menu.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).cursor_pointer()
          .on_click(() => pick(tab))
          .child(div().size(14).flex_none().when(Boolean(program?.icon), (el) => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
          .child(div().flex_1().min_w(0).truncate().child(label(tab, lead, spaces().find((s) => s.active))))
          .when(tab.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
          .when(tab.status === "blocked" || tab.status === "done", (el) => el.child(div().size(6).rounded(3).flex_none().bg(t[tab.status])));
      }));
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.renderMenu(t);
    const space = spaces().find((p) => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex((tab) => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const showLabels = rowWidth >= 1080;
    const compact = rowWidth < 520;
    const left = Math.max(compact ? 4 : 6, lightsPadding);
    const right = compact ? 4 : 8;

    const stop = (_e, cx) => cx.stop_propagation();
    const flatButton = (id, icon, tip, action, danger = false) => div().id(id).size(28).flex_none().flex().items_center().justify_center()
      .rounded(5).text_color(t.muted)
      .hover((s) => danger ? s.bg(t.blocked + "33").text_color(t.blocked) : s.bg(t.hover).text_color(t.foreground))
      .cursor_pointer().accessibility_label(tip).tooltip(tip).on_mouse_down("left", stop).on_click(action).child(icon);

    // Reserve the measured width of the tool strip, the new-tab button and
    // window controls so the active tab doesn't push the toolbar off screen.
    const tabWidth = Math.max(120, rowWidth - left - right - (showLabels ? 650 : 290) - (w?.buttons ? 96 : 0));
    const narrowTab = tabWidth < 145;

    // Count how many tabs in this space share the same (agent, cwd) so DB titles
    // are never duplicated across sibling agents in the same folder.
    const cwdCounts = new Map();
    for (const tab of shown) {
      const lead = allPanes.find((p) => p.tab === tab.id && p.program?.agent) ?? allPanes.find((p) => p.tab === tab.id);
      const cwd = lead?.cwd || space?.folder;
      if (lead?.program?.agent && cwd) {
        const k = `${lead.program.key}:${cwd}`;
        cwdCounts.set(k, (cwdCounts.get(k) ?? 0) + 1);
      }
    }

    // Flat, seamless tab strip: crisp active background flush with top bar + thin bottom accent bar.
    const item = (c, i) => {
      const lead = allPanes.find((p) => p.tab === c.id && p.program?.agent) ?? allPanes.find((p) => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead, space, cwdCounts);
      const ink = c.active ? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const isDragging = this.pressed === c.id;
      const isDropTarget = this.pressed && this.pressed !== c.id && this.hoverTab === c.id;
      return h_flex().id(`tab-${c.id}`).relative().h_full().px(squeeze ? 8 : 13).gap(squeeze ? 4 : 7).items_center().flex_none().text_size(12.2)
        .cursor_pointer()
        .when(isDragging, (el) => el.opacity(0.55))
        .when(isDropTarget, (el) => el.border_l(2).border_color(t.accent))
        .when(c.active, (el) => el.bg(t.background).font_medium().border_b(2).border_color(t.accent)
          .when(Number.isFinite(tabWidth), (tEl) => tEl.max_w(Math.max(0, tabWidth)).tooltip(name)))
        .when(!c.active, (el) => el.hover((s) => s.bg(t.hover)))
        .text_color(ink)
        .on_size_change((size, cx) => {
          this.widths.set(c.id, size.width / settings().zoom);
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
          this.measure(cx);
        })
        .on_hover((hovered, cx) => {
          if (hovered && this.pressed && this.hoverTab !== c.id) { this.hoverTab = c.id; cx.notify(); }
          else if (!hovered && this.hoverTab === c.id) { this.hoverTab = null; cx.notify(); }
        })
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.pressed = c.id;
          this.hoverTab = null;
          if (e.click_count === 2) { this.pressed = null; run("tab.rename", { id: c.id }); }
        })
        .on_mouse_up("left", (_e, cx) => {
          cx.stop_propagation();
          const from = this.pressed;
          this.pressed = null;
          this.hoverTab = null;
          if (from && from !== c.id && shown.some((tab) => tab.id === from)) {
            run("tab.move", { id: from, index: i + 1 });
          } else {
            run("tab.select", { id: c.id });
          }
          cx.notify();
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), (el) => el.child(div().flex_none().opacity(c.active ? 1 : 0.65)
          .child(program.tint ? svg(program.icon).size(13.5).text_color(ink) : image(program.icon).size(13.5))))
        .child(div().min_w(0).max_w(180).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), (el) => el.child(svg("mods/pane/unzoom.svg").size(11.5).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11.5).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), (el) => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active && !squeeze, (el) => el.child(div().id(`close-${c.id}`).size(18).flex_none().flex().items_center().justify_center().rounded(4)
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .cursor_pointer().accessibility_label("Close tab").tooltip("Close tab")
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(11))));
    };

    this.shown = shown;
    const ids = new Set(shown.map((tab) => tab.id));
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    if (!shown.length) {
      this.measuring?.cancel();
      this.measuring = null;
      this.edges = { left: [], right: [] };
    }
    const shape = `${[...ids]}|${selected}|${this.rowWidth}`;
    if (shape !== this.shape) { this.shape = shape; this.measure(cx); }
    const hiddenLeft = this.edges.left.filter((id) => ids.has(id)), hiddenRight = this.edges.right.filter((id) => ids.has(id));
    const more = (side, hidden) => h_flex().id(`more-${side}`).h(24).px(7).flex_none().items_center().rounded(5).text_size(11).font_medium()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
      .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
      .on_mouse_down("left", stop).on_click(() => openOverlay({ mod: "meherdr-tabs", kind: "popup", width: 220,
        height: Math.min(310, hidden.length * 31 + 10), props: { hidden } }))
      .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`);
    const rect = PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const fade = (side) => div().absolute().top(0).h_full().w(30).when(side === "left", (el) => el.left(0)).when(side === "right", (el) => el.right(0))
      .child(globalThis.window.paint_path(rect, Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome)).absolute().top(0).left(0).size_full());

    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    const currentPanel = PANEL_IDS.includes(body?.active) ? body.active : null;
    const panelOpen = Boolean(panel && !panel.hidden);
    const activeTool = panelOpen ? (currentPanel ?? (PANEL_IDS.includes(shared("meherdr.panel")) ? shared("meherdr.panel") : "inbox")) : null;

    const dis = shared("meherdr.dismissed");
    const disMap = dis && typeof dis === "object" && !Array.isArray(dis) ? dis : {};
    const needCount = agents().filter((a) => (a.status === "blocked" || a.status === "done") && disMap[a.address] !== `${a.status}:${a.since ?? ""}`).length;
    const rawAlerts = shared("meherdr.usageAlerts");
    const usageAlerts = Array.isArray(rawAlerts) ? rawAlerts.filter((a) => a && Number(a.pct) >= 90) : [];
    const rawAlert = shared("meherdr.usageAlert");
    const usageAlert = usageAlerts.length
      ? [...usageAlerts].sort((a, b) => Number(b.pct) - Number(a.pct))[0]
      : (rawAlert && typeof rawAlert === "object" && Number(rawAlert.pct) >= 90 ? rawAlert : null);
    const inboxCount = needCount + (usageAlerts.length || (usageAlert ? 1 : 0));

    const windowIcon = (name) => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 15 : 13.5);

    // Borderless, flat tool strip directly on the top bar.
    const toolBar = panel
      ? h_flex().flex_none().items_center().gap(2)
          .children(PANELS.map((p) => {
            const on = activeTool === p.id;
            const hasInboxBadge = p.id === "inbox" && inboxCount > 0;
            const hasUsageBadge = p.id === "usage" && Boolean(usageAlert);
            return h_flex().id(`topbar-tool-${p.id}`).h(28).px(showLabels ? 8 : 7).flex_none().gap(5).items_center().rounded(5)
              .cursor_pointer()
              .when(on, (el) => el.bg(t.selected).text_color(t.foreground).font_medium())
              .when(!on, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
              .accessibility_label(p.label).tooltip(
                hasUsageBadge
                  ? `${p.label}: ${usageAlerts.length > 1 ? usageAlerts.map((a) => `${a.provider} ${a.pct}%`).join(", ") : `${usageAlert.provider ? usageAlert.provider + " " : ""}${usageAlert.pct}%`}`
                  : on ? `Hide ${p.label}` : `Open ${p.label}`
              )
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => { this.togglePanel(p.id, panel, activeTool); cx.notify(); })
              .child(svg(p.icon).size(13.5).flex_none().text_color(on ? t.accent : hasUsageBadge ? t.blocked : t.muted))
              .when(showLabels, (el) => el.child(div().text_size(11.6).child(p.label)))
              .when(hasInboxBadge, (el) => el.child(div().h(15).min_w(15).px(4).flex_none().flex().items_center().justify_center().rounded(8)
                .bg(t.blocked).text_color("#11111b").text_size(9.5).font_semibold().child(String(inboxCount))))
              .when(hasUsageBadge, (el) => el.child(div().h(15).min_w(15).px(4).flex_none().flex().items_center().justify_center().rounded(8)
                .bg(t.blocked).text_color("#11111b").text_size(9.5).font_semibold()
                .child(usageAlerts.length > 1 ? `${usageAlerts.length}!` : `${Math.round(Number(usageAlert.pct))}%`)));
          }).concat([
            ...(compact ? [] : [
              h_flex().id("topbar-full").h(26).w(26).flex_none().items_center().justify_center().rounded(5).cursor_pointer().ml(4)
                .text_color(shared("meherdr.full") ? t.accent : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
                .accessibility_label(shared("meherdr.full") ? "Restore right sidebar size" : "Expand right sidebar to full width")
                .tooltip(shared("meherdr.full") ? "Restore right sidebar size" : "Expand right sidebar to full width")
                .on_mouse_down("left", stop)
                .on_click((_e, cx) => { this.toggleFull(panel); cx.notify(); })
                .child(svg(shared("meherdr.full") ? "mods/pane/unzoom.svg" : "mods/pane/zoom.svg").size(14.5).text_color(shared("meherdr.full") ? t.accent : t.muted)),
            ]),
            h_flex().id("topbar-panel-toggle").h(26).w(26).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
              .text_color(panel.hidden ? t.muted : t.foreground).hover((s) => s.bg(t.hover).text_color(t.foreground))
              .accessibility_label(panel.hidden ? "Show right sidebar" : "Hide right sidebar")
              .tooltip(panel.hidden ? "Show right sidebar" : "Hide right sidebar")
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => {
                if (panel.hidden) {
                  run("layout.show", { id: "panel" });
                } else {
                  if (shared("meherdr.full")) {
                    setShared("meherdr.full", false);
                    run("layout.show", { id: "main" });
                    run("layout.resize", { id: "panel", px: Number(shared("meherdr.panelPx")) || 440 });
                  }
                  run("layout.hide", { id: "panel" });
                }
                cx.notify();
              })
              .child(svg("mods/workspace-chrome/sidebar.svg").size(14.5).text_color(panel.hidden ? t.muted : t.foreground)),
          ]))
      : null;

    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right).items_center()
      .bg(t.chrome).border_b(1).border_color(t.border)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        if (width > 0) setShared("meherdr.workW", Math.round(width / (settings().zoom || 1)));
        cx.notify();
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.pressed || this.hoverTab) { this.pressed = null; this.hoverTab = null; cx.notify(); }
      })
      .on_scroll_wheel((e, cx) => { this.wheel(e); this.measure(cx); })
      .when(Boolean(sidebar?.hidden), (el) => el.child(h_flex().mr(4).flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(5)
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).focus((s) => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(14.5).text_color(t.muted)))))
      .when(hiddenLeft.length > 0, (el) => el.child(more("left", hiddenLeft)))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_center().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } this.measure(cx); })
          .children(shown.map(item)))
        .when(hiddenLeft.length > 0, (el) => el.child(fade("left")))
        .when(hiddenRight.length > 0, (el) => el.child(fade("right"))))
      .when(hiddenRight.length > 0, (el) => el.child(more("right", hiddenRight)))
      .child(h_flex().ml(4).flex_none().items_center()
        .child(flatButton("tab-new", svg("mods/workspace-chrome/plus.svg").size(14.5), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))))
      .child(div().flex_1())
      .child(h_flex().h_full().flex_none().items_center().gap(4)
        .when(Boolean(toolBar), (el) => el.child(toolBar))
        .when(Boolean(toolBar && w?.buttons), (el) => el.child(div().w(1).h(16).mx(4).bg(t.border)))
        .when(w?.buttons, (el) => el.child(h_flex().gap(1).flex_none().items_center()
          .child(flatButton("minimize", windowIcon("min"), "Minimize", () => run("window.minimize")))
          .child(flatButton("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize")))
          .child(flatButton("close-window", windowIcon("close"), "Close window", () => run("window.close"), true)))));
  }
}
