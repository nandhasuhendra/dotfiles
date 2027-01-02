// Meherdr Workflow dock:
// - Bottom-left Activity feed showing active conversations and spawned workers
//   with their agent / model / effort metadata from `meherdr.py spawn`.
// - Docs request bridge used by `meherdr.py doc`.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  window, shared, setShared, run, home,
  checking, readTextFile, theme,
} from "herdr";
import {
  stop, relTime, conversationCards, jumpToCard,
} from "./lib.js";

function cacheDir() {
  const platform = window()?.platform;
  if (platform === "macos") return home() + "/Library/Caches/meherdr";
  if (platform === "windows") return home() + "/AppData/Local/meherdr";
  return home() + "/.cache/meherdr";
}

function statusLabel(status, kind) {
  if (status === "blocked") return "Needs you";
  if (status === "working") return "Working";
  if (status === "done") return "Finished";
  if (status === "idle") return "Idle";
  return kind || "Live";
}

function eventGlyph(t, e, size = 12) {
  const s = e?.status;
  if (s === "working") return svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().text_color(t.working).spin(900);
  if (s === "blocked" || s === "warning") return svg("mods/meherdr-tools/attention.svg").size(size).flex_none().text_color(t.blocked);
  if (s === "done") return svg("mods/workspace-chrome/circle-check.svg").size(size).flex_none().text_color(t.done);
  return svg("mods/workspace-chrome/clock.svg").size(size).flex_none().text_color(t.muted);
}

function conversationGlyph(t, status, size = 12) {
  if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().text_color(t.working).spin(900);
  if (status === "blocked") return svg("mods/meherdr-tools/attention.svg").size(size).flex_none().text_color(t.blocked);
  if (status === "done") return svg("mods/workspace-chrome/circle-check.svg").size(size).flex_none().text_color(t.done);
  return svg("mods/workspace-chrome/terminal.svg").size(size).flex_none().text_color(t.muted);
}

function activityEvents() {
  const raw = shared("meherdr.activity");
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e) => e && typeof e === "object")
    .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
}

function workerBadgeText(w) {
  if (!w) return "";
  return [w.label || w.agent, w.model, w.effort].filter(Boolean).join(" · ");
}

export default class MeherdrWorkflow extends View {
  init(_props, cx) {
    this.tab = "active";
    this.lastDocTs = Number(shared("meherdr.docRequest")?.ts) || 0;
    this.docPolling = false;
    this.workers = {};
    this.workersPolling = false;
    if (checking()) return;
    this.pollWorkers(cx);
    cx.timer.every(900, (cx2) => {
      if (window()?.visible === false) return;
      this.pollDocRequest(cx2);
    });
    cx.timer.every(3000, (cx2) => {
      if (window()?.visible === false) return;
      this.pollWorkers(cx2);
    });
    cx.timer.every(30000, (cx2) => { if (window()?.visible !== false) cx2.notify(); });
  }

  pollDocRequest(cx) {
    if (checking() || this.docPolling) return;
    this.docPolling = true;
    cx.spawn(async () => {
      try {
        const raw = await readTextFile(cacheDir() + "/doc-request.json");
        if (raw) {
          let req = null;
          try { req = JSON.parse(raw); } catch { /* ignore half-written request */ }
          const ts = Number(req?.ts) || 0;
          if (req?.file && ts > this.lastDocTs) {
            this.lastDocTs = ts;
            setShared("meherdr.docRequest", {
              file: req.file,
              cwd: req.cwd || null,
              mode: req.mode === "raw" ? "raw" : "preview",
              on: req.on ?? null,
              ts,
            });
            setShared("meherdr.panel", "docs");
            run("layout.select", { stack: "panel-body", child: "docs" });
            run("layout.show", { id: "panel" });
          }
        }
      } catch { /* poll again next tick */ }
      finally { this.docPolling = false; }
    });
  }

  pollWorkers(cx) {
    if (checking() || this.workersPolling) return;
    this.workersPolling = true;
    cx.spawn(async (cx2) => {
      try {
        const raw = await readTextFile(cacheDir() + "/workers-state.json");
        if (!raw) return;
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { /* ignore half-written file */ }
        if (parsed && typeof parsed.workers === "object" && parsed.workers) {
          const nextKey = JSON.stringify(parsed.workers);
          if (nextKey !== this.workersKey) {
            this.workersKey = nextKey;
            this.workers = parsed.workers;
            cx2.notify();
          }
        }
      } catch { /* ignore missing file */ }
      finally { this.workersPolling = false; }
    });
  }

  render(cx) {
    const t = theme();
    const cards = conversationCards();
    const liveWorkers = Object.values(this.workers ?? {})
      .filter((w) => w && w.state === "live")
      .sort((a, b) => (Number(b.created_at) || 0) - (Number(a.created_at) || 0));
    const workerByTerminal = new Map(liveWorkers.map((w) => [String(w.terminal), w]));

    const activeCards = cards
      .filter((c) => {
        const term = c.lead?.terminal ?? c.agent?.address;
        if (term && workerByTerminal.has(String(term))) return true;
        return c.status === "working" || c.status === "blocked" || c.status === "done";
      })
      .sort((a, b) => {
        const rank = (c) => c.status === "blocked" ? 0 : c.status === "working" ? 1 : 2;
        return (rank(a) - rank(b)) || ((b.agent?.since ?? b.tab.changed_at ?? 0) - (a.agent?.since ?? a.tab.changed_at ?? 0));
      });

    // Workers started via `hc run --bg` that don't have a tab card in the sidebar.
    const cardTerms = new Set(cards.map((c) => String(c.lead?.terminal ?? c.agent?.address ?? "")));
    const headlessWorkers = liveWorkers.filter((w) => !cardTerms.has(String(w.terminal)));

    const events = activityEvents();
    const activeCount = activeCards.length + headlessWorkers.length;
    const activeNow = activeCards.filter((c) => c.status === "working" || c.status === "blocked").length + headlessWorkers.length;

    const header = h_flex().h(30).flex_none().px(10).gap(6).items_center()
      .child(div().flex_none().text_size(12).font_semibold().text_color(t.foreground).child("Activity"))
      .when(activeNow > 0, (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`${activeNow} active`)))
      .child(div().flex_1());

    const tabs = h_flex().h(26).flex_none().px(8).gap(2).items_center()
      .children([
        { id: "active", label: "Active", count: activeCount },
        { id: "activity", label: "Activity", count: events.length },
      ].map((item) => {
        const on = this.tab === item.id;
        return h_flex().id(`activity-dock-tab-${item.id}`).h(22).px(7).flex_none().gap(4).items_center().rounded(5).text_size(11)
          .when(on, (el) => el.bg(t.selected).text_color(t.foreground).font_medium())
          .when(!on, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .cursor_pointer().on_mouse_down("left", stop)
          .on_click((_e, cx2) => { this.tab = item.id; cx2.notify(); })
          .child(item.label)
          .when(item.count > 0, (el) => el.child(div().text_size(10).text_color(on ? t.muted : t.dim).child(String(item.count))));
      }))
      .child(div().flex_1());

    let body;
    if (this.tab === "active") {
      if (!activeCount) {
        body = v_flex().flex_1().min_h(0).items_center().justify_center().gap(4).px(16)
          .child(div().text_size(11.3).text_color(t.muted).text_center().child("No active conversations or workers."));
      } else {
        body = v_flex().id("activity-dock-conversations").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").px(6).pb(6).gap(1)
          .children(headlessWorkers.map((w) => this.dockWorkerRow(t, w)))
          .children(activeCards.slice(0, 30).map((c) => {
            const term = c.lead?.terminal ?? c.agent?.address;
            const meta = term ? workerByTerminal.get(String(term)) : null;
            return this.dockConversationRow(t, c, meta);
          }));
      }
    } else if (!events.length) {
      body = v_flex().flex_1().min_h(0).items_center().justify_center().px(16)
        .child(div().text_size(11.4).text_color(t.muted).text_center().child("No activity yet. Finished and blocked conversations appear here."));
    } else {
      body = v_flex().id("activity-dock-events").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").px(6).pb(6).gap(1)
        .children(events.slice(0, 60).map((e) => this.dockEventRow(t, e, cards)));
    }

    return v_flex().id("meherdr-activity-dock").size_full().min_h(0).bg(t.chrome).text_color(t.foreground)
      .border_t(1).border_color(t.border)
      .child(header)
      .child(tabs)
      .child(body);
  }

  dockWorkerRow(t, w) {
    const badge = workerBadgeText(w);
    const tip = [w.title, badge, w.terminal, w.weight ? `weight: ${w.weight}` : null, w.recommendation_note].filter(Boolean).join(" · ");
    return h_flex().id(`activity-dock-worker-${w.terminal}`).flex_none().gap(7).items_center().rounded(7).px(7).py(5)
      .tooltip(tip)
      .child(conversationGlyph(t, "working", 12))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(5).items_center()
          .child(div().min_w(0).flex_1().truncate().text_size(11.4).font_medium().text_color(t.foreground).child(w.title || w.name || w.terminal))
          .when(Boolean(w.created_at), (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child(relTime(w.created_at)))))
        .child(h_flex().gap(5).items_center()
          .child(div().min_w(0).flex_1().truncate().text_size(10.1).text_color(t.accent ?? t.muted).child(badge || w.terminal))
          .child(div().flex_none().text_size(10).text_color(t.dim).child(w.terminal))));
  }

  dockConversationRow(t, c, workerMeta = null) {
    const label = statusLabel(c.status, c.lead?.program?.name);
    const badge = workerMeta ? workerBadgeText(workerMeta) : null;
    const meta = badge || [c.space.name, c.lead?.program?.name ?? c.agent?.program?.name].filter(Boolean).join(" · ");
    const since = c.agent?.since ?? c.tab.working_since ?? c.tab.changed_at;
    const color = c.status === "blocked" ? t.blocked : c.status === "done" ? t.done : c.status === "working" ? t.working : t.muted;
    return h_flex().id(`activity-dock-conv-${c.tab.id}`).flex_none().gap(7).items_center().rounded(7).px(7).py(5)
      .hover((s) => s.bg(t.hover)).cursor_pointer()
      .tooltip([c.space.name, c.title, meta, label, workerMeta?.recommendation_note].filter(Boolean).join(" · "))
      .on_click((_e, cx2) => { jumpToCard(c); cx2.notify(); })
      .child(conversationGlyph(t, c.status, 12))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(5).items_center()
          .child(div().min_w(0).flex_1().truncate().text_size(11.5).font_medium().text_color(t.foreground).child(c.title))
          .when(Boolean(since), (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child(relTime(since)))))
        .child(h_flex().gap(5).items_center()
          .child(div().min_w(0).flex_1().truncate().text_size(10.1).text_color(badge ? (t.accent ?? t.muted) : t.dim).child(meta))
          .child(div().flex_none().text_size(10).text_color(color).child(label))));
  }

  dockEventRow(t, e, cards) {
    const card = cards.find((c) => c.tab.id === e.tab);
    const detail = [e.spaceName, e.agent].filter(Boolean).join(" · ");
    return h_flex().id(`activity-dock-event-${e.key ?? e.at}`).flex_none().gap(7).items_center().rounded(7).px(7).py(4)
      .when(Boolean(card), (el) => el.hover((s) => s.bg(t.hover)).cursor_pointer()
        .on_click((_e, cx2) => { jumpToCard(card); cx2.notify(); }))
      .tooltip([e.title, detail].filter(Boolean).join(" · "))
      .child(h_flex().size(16).flex_none().items_center().justify_center().child(eventGlyph(t, e, 12)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(5).items_center()
          .child(div().min_w(0).flex_1().truncate().text_size(11.4).text_color(t.foreground).child(e.title || "Activity"))
          .child(div().flex_none().text_size(10).text_color(t.dim).child(relTime(e.at))))
        .when(Boolean(detail), (el) => el.child(div().min_w(0).truncate().text_size(10.2).text_color(t.dim).child(detail))));
  }
}
