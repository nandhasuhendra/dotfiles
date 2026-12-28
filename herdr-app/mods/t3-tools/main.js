// T3 Code-style right panel for Herdr: a tab strip plus Inbox (agent attention),
// Pull requests and Issues (GitHub CLI), and Usage (OpenCode session stats + rg search).
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { spaces, agents, home, theme, settings, window, shared, setShared, run, props, layout, checking, exec, notify } from "herdr";
import {
  PANEL_TABS, panelInfo, openPanel, stop, location, contextKey,
  tokenOf, dismissedMap, isDismissed, dismissAgent, dismissAgents, activityLog,
  relTime, fmtCompact, fmtFull, spaceColor, folderLabel, baseName,
  conversationCards, jumpToCard, pill, segmented, iconButton, button, spinner, avatar,
  stateBox, loadingState, ghErrorText, openUrl,
} from "./common.js";

const GH_FILTERS_PR = [
  { id: "open", label: "Open" },
  { id: "merged", label: "Merged" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
];
const GH_FILTERS_ISSUES = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
];
const USAGE_MODES = [
  { id: "usage", label: "Usage" },
  { id: "usages", label: "Find usages" },
];
const USAGE_RANGES = [
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
  { id: "all", label: "All" },
];
const RANGE_LABEL = { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", "all": "All time" };
const RANGE_MS = { "24h": 86400000, "7d": 7 * 86400000, "30d": 30 * 86400000, "all": 0 };

const USAGE_SCRIPT = [
  "import sqlite3, os, sys, json, time",
  "from pathlib import Path",
  "base = os.environ.get('XDG_DATA_HOME') or os.path.join(os.path.expanduser('~'), '.local', 'share')",
  "p = os.path.join(base, 'opencode', 'opencode.db')",
  "if not os.path.exists(p):",
  "    print(json.dumps({'ok': False, 'error': 'missing'}))",
  "    sys.exit(0)",
  "try:",
  "    con = sqlite3.connect(Path(p).as_uri() + '?mode=ro', uri=True, timeout=2)",
  "    cur = con.cursor()",
  "    tables = set(r[0] for r in cur.execute(\"select name from sqlite_master where type='table'\"))",
  "    table = 'session_v2' if 'session_v2' in tables else ('session' if 'session' in tables else None)",
  "    if not table:",
  "        print(json.dumps({'ok': False, 'error': 'schema'}))",
  "        sys.exit(0)",
  "    now = int(time.time() * 1000)",
  "    cuts = [('24h', now - 86400000), ('7d', now - 7 * 86400000), ('30d', now - 30 * 86400000), ('all', 0)]",
  "    totals = {}",
  "    projects = {}",
  "    for name, cut in cuts:",
  "        row = cur.execute('select count(*), coalesce(sum(tokens_input),0), coalesce(sum(tokens_output),0), coalesce(sum(tokens_cache_read),0), coalesce(sum(tokens_cache_write),0), coalesce(sum(tokens_reasoning),0), coalesce(sum(cost),0) from ' + table + ' where time_updated >= ?', (cut,)).fetchone()",
  "        totals[name] = {'sessions': row[0], 'input': row[1], 'output': row[2], 'cacheRead': row[3], 'cacheWrite': row[4], 'reasoning': row[5], 'cost': row[6]}",
  "        rows = cur.execute('select directory, count(*), coalesce(sum(tokens_input + tokens_output + tokens_cache_read + tokens_cache_write),0) as tok from ' + table + ' where time_updated >= ? group by directory order by tok desc limit 6', (cut,)).fetchall()",
  "        projects[name] = [{'directory': r[0] or '', 'sessions': r[1], 'tokens': r[2]} for r in rows]",
  "    recent = []",
  "    query = 'select title, directory, model, tokens_input, tokens_output, tokens_cache_read, tokens_cache_write, cost, time_updated from ' + table",
  "    try:",
  "        rows = cur.execute(query + ' where parent_id is null order by time_updated desc limit 30').fetchall()",
  "    except sqlite3.OperationalError:",
  "        rows = cur.execute(query + ' order by time_updated desc limit 30').fetchall()",
  "    for r in rows:",
  "        model = r[2] or ''",
  "        mid = model",
  "        try:",
  "            m = json.loads(model)",
  "            if isinstance(m, dict):",
  "                mid = m.get('id') or m.get('modelID') or model",
  "        except Exception:",
  "            pass",
  "        recent.append({'title': r[0] or 'Untitled session', 'directory': r[1] or '', 'model': mid, 'input': r[3], 'output': r[4], 'cacheRead': r[5], 'cacheWrite': r[6], 'cost': r[7] or 0, 'updated': r[8]})",
  "    con.close()",
  "    print(json.dumps({'ok': True, 'now': now, 'totals': totals, 'projects': projects, 'recent': recent}))",
  "except Exception as e:",
  "    print(json.dumps({'ok': False, 'error': str(e)}))",
].join("\n");

function sectionHeading(t, text, count, opts = {}) {
  let el = h_flex().h(28).flex_none().px(opts.px ?? 12).mt(opts.mt ?? 6).gap(6).items_center()
    .text_size(11.2).font_semibold().text_color(opts.color ?? t.dim)
    .child(div().child(text));
  if (count !== undefined && count !== null) el = el.child(div().opacity(0.75).child(String(count)));
  return el;
}

function banner(t, text) {
  return h_flex().flex_none().mx(12).mt(8).px(10).py(6).gap(6).rounded(7).bg(t.raised).items_center()
    .child(svg("mods/t3-tools/attention.svg").size(12).flex_none().text_color(t.blocked))
    .child(div().flex_1().min_w(0).text_size(11).line_height("16px").text_color(t.muted).child(text));
}

export default class T3Tools extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "inbox";
    // GitHub views
    this.filter = "open";
    this.items = [];
    this.repo = null;
    this.req = 0;
    this.contextKey = null;
    // Shared load state (GitHub lists and usage)
    this.loading = false;
    this.loaded = false;
    this.loadedAt = 0;
    this.error = null;
    // Usage
    this.mode = "usage";
    this.range = "7d";
    this.usage = null;
    this.searchInput = null;
    this.searchState = "idle";
    this.searchQuery = "";
    this.searchResults = [];
    this.searchError = null;
    this.searchTruncated = false;
    this.searchReq = 0;
    // Inbox
    this.seen = new Map();
    if (this.part === "usage") {
      this.searchInput = InputState.new({ placeholder: "Find usages of a symbol or text…" });
      this.searchInput.on("submit", (_e, cx) => this.runSearch(cx));
    }
    if (checking()) return;
    if (this.part === "inbox") {
      this.seedActivity();
      cx.timer.every(1000, (cx) => this.tickActivity(cx));
    } else if (this.part === "pr" || this.part === "issues" || this.part === "usage") {
      cx.timer.every(60000, (cx) => this.tick(cx));
    }
  }

  active() {
    return panelInfo().active === this.part;
  }

  tick(cx) {
    if (checking() || !window()?.visible) return;
    if (!this.active() || this.loading) return;
    if (Date.now() - this.loadedAt < 55000) return;
    if (this.part === "usage") this.refreshUsage(cx);
    else this.refreshGh(cx);
  }

  maybeActivate(cx) {
    if (checking() || !this.active() || this.loading) return;
    if (Date.now() - this.loadedAt < 55000) return;
    if (this.part === "usage") this.refreshUsage(cx);
    else this.refreshGh(cx);
  }

  openExternal(url) {
    if (!url) return;
    openUrl(url, (e) => notify({
      title: "Could not open link",
      body: String(e?.message ?? e?.stderr ?? e),
      level: "error",
    }));
  }

  // ---- GitHub: pull requests and issues ----

  gh(loc, args) {
    return exec("gh", args, { cwd: loc.cwd, on: loc.on, timeout: 20000 }).then((r) => {
      if (r.code !== 0) {
        const msg = (r.stderr || r.stdout || "").trim();
        throw new Error(msg || `gh exited with code ${r.code}`);
      }
      return r.stdout;
    }, (e) => {
      throw new Error(String(e?.message ?? e));
    });
  }

  resetContext(key) {
    this.contextKey = key;
    this.req++;
    this.items = [];
    this.repo = null;
    this.loading = false;
    this.loaded = false;
    this.loadedAt = 0;
    this.error = null;
  }

  setFilter(id, cx) {
    if (this.filter === id) return;
    this.filter = id;
    this.req++;
    this.items = [];
    this.loaded = false;
    this.loadedAt = 0;
    this.error = null;
    this.refreshGh(cx);
    cx.notify();
  }

  refreshGh(cx) {
    if (checking()) return;
    const loc = location();
    const key = contextKey(loc);
    if (key !== this.contextKey) this.resetContext(key);
    const part = this.part, filter = this.filter;
    const req = ++this.req;
    this.loading = true;
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        const fields = part === "pr"
          ? "number,title,state,isDraft,headRefName,author,updatedAt,url,reviewDecision,additions,deletions,labels"
          : "number,title,state,labels,author,updatedAt,url,comments";
        const repoCall = this.gh(loc, ["repo", "view", "--json", "nameWithOwner,url,defaultBranchRef"]);
        const listCall = this.gh(loc, [part === "pr" ? "pr" : "issue", "list", "--state", filter, "--limit", "40", "--json", fields]);
        const texts = await Promise.all([repoCall, listCall]);
        if (req !== this.req) return;
        let repo = null, items = [];
        try { repo = JSON.parse(texts[0] || "{}"); } catch { repo = null; }
        try { items = JSON.parse(texts[1] || "[]"); } catch { items = []; }
        this.repo = repo && typeof repo === "object" && !Array.isArray(repo) ? repo : null;
        this.items = Array.isArray(items) ? items.filter((x) => x && typeof x === "object") : [];
        this.loaded = true;
        this.error = null;
      } catch (e) {
        if (req !== this.req) return;
        this.error = ghErrorText(e?.message ?? e, part === "pr" ? "pull requests" : "issues");
      } finally {
        if (req === this.req) {
          this.loading = false;
          this.loadedAt = Date.now();
        }
        cx.notify();
      }
    });
  }

  prRow(t, pr) {
    const state = String(pr.state ?? "").toUpperCase();
    const draft = Boolean(pr.isDraft);
    const color = draft ? t.muted : state === "MERGED" ? t.ansi5 : state === "CLOSED" ? t.blocked : t.done;
    const icon = state === "MERGED" ? "mods/t3-tools/pr-merged.svg" : state === "CLOSED" ? "mods/t3-tools/pr-closed.svg" : "mods/t3-tools/pr.svg";
    const login = pr.author?.login ?? "";
    const updated = relTime(pr.updatedAt);
    const labels = Array.isArray(pr.labels) ? pr.labels.filter((l) => l && l.name) : [];
    const add = Number(pr.additions) || 0, del = Number(pr.deletions) || 0;
    const review = String(pr.reviewDecision ?? "").toUpperCase();
    const reviews = { APPROVED: ["Approved", t.done], CHANGES_REQUESTED: ["Changes requested", t.blocked], REVIEW_REQUIRED: ["Review required", t.muted] }[review] ?? null;
    let row = v_flex().id(`t3-pr-${pr.number}`).flex_none().px(12).py(9).gap(5).border_b(1).border_color(t.border)
      .hover((s) => s.bg(t.hover)).cursor_pointer().tooltip("Open on GitHub")
      .on_click(() => this.openExternal(pr.url))
      .child(h_flex().gap(8).items_start()
        .child(h_flex().mt(1).flex_none().child(svg(icon).size(15).text_color(color)))
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`#${pr.number}`))
            .child(div().flex_1().min_w(0).truncate().text_size(12.8).font_medium().text_color(t.foreground).child(pr.title ?? "Untitled"))
            .when(draft, (el) => el.child(pill(t, "Draft", t.muted)))
            .when(Boolean(reviews), (el) => el.child(pill(t, reviews[0], reviews[1]))))
          .child(h_flex().gap(8).items_center().text_size(11.2).text_color(t.dim)
            .when(Boolean(pr.headRefName), (el) => el.child(h_flex().gap(4).items_center().min_w(0).max_w(150).flex_none()
              .child(svg("mods/workspace-chrome/branch.svg").size(11).flex_none().text_color(t.dim))
              .child(div().min_w(0).truncate().child(pr.headRefName))))
            .when(Boolean(login), (el) => el.child(div().flex_none().child(`@${login}`)))
            .when(Boolean(updated), (el) => el.child(div().flex_none().child(updated)))
            .child(div().flex_1())
            .when(add > 0 || del > 0, (el) => el.child(h_flex().gap(5).flex_none()
              .when(add > 0, (x) => x.child(div().text_color(t.ansi2).child(`+${add}`)))
              .when(del > 0, (x) => x.child(div().text_color(t.ansi1).child(`−${del}`))))))));
    if (labels.length) {
      row = row.child(h_flex().pl(23).gap(5).items_center()
        .children(labels.slice(0, 3).map((l) => div().h(17).px(6).rounded(5).flex_none().flex().items_center().bg(t.raised)
          .border_1().border_color(t.border).text_size(10).text_color(t.muted).child(l.name)))
        .when(labels.length > 3, (el) => el.child(div().text_size(10).text_color(t.dim).child(`+${labels.length - 3}`))));
    }
    return row;
  }

  issueRow(t, issue) {
    const state = String(issue.state ?? "").toUpperCase();
    const closed = state === "CLOSED";
    const color = closed ? t.ansi5 : t.done;
    const icon = closed ? "mods/t3-tools/issue-closed.svg" : "mods/t3-tools/issue.svg";
    const login = issue.author?.login ?? "";
    const updated = relTime(issue.updatedAt);
    const labels = Array.isArray(issue.labels) ? issue.labels.filter((l) => l && l.name) : [];
    const comments = Number(issue.comments) || 0;
    let row = v_flex().id(`t3-issue-${issue.number}`).flex_none().px(12).py(9).gap(5).border_b(1).border_color(t.border)
      .hover((s) => s.bg(t.hover)).cursor_pointer().tooltip("Open on GitHub")
      .on_click(() => this.openExternal(issue.url))
      .child(h_flex().gap(8).items_start()
        .child(h_flex().mt(1).flex_none().child(svg(icon).size(15).text_color(color)))
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`#${issue.number}`))
            .child(div().flex_1().min_w(0).truncate().text_size(12.8).font_medium().text_color(t.foreground).child(issue.title ?? "Untitled")))
          .child(h_flex().gap(8).items_center().text_size(11.2).text_color(t.dim)
            .when(Boolean(login), (el) => el.child(div().flex_none().child(`@${login}`)))
            .when(Boolean(updated), (el) => el.child(div().flex_none().child(updated)))
            .child(div().flex_1())
            .when(comments > 0, (el) => el.child(div().flex_none().child(`${comments} comment${comments === 1 ? "" : "s"}`))))));
    if (labels.length) {
      row = row.child(h_flex().pl(23).gap(5).items_center()
        .children(labels.slice(0, 3).map((l) => div().h(17).px(6).rounded(5).flex_none().flex().items_center().bg(t.raised)
          .border_1().border_color(t.border).text_size(10).text_color(t.muted).child(l.name)))
        .when(labels.length > 3, (el) => el.child(div().text_size(10).text_color(t.dim).child(`+${labels.length - 3}`))));
    }
    return row;
  }

  renderGh(cx, t) {
    const part = this.part;
    const isPr = part === "pr";
    const noun = isPr ? "pull requests" : "issues";
    const key = contextKey();
    if (key !== this.contextKey) this.resetContext(key);
    this.maybeActivate(cx);
    const filters = isPr ? GH_FILTERS_PR : GH_FILTERS_ISSUES;
    const repoName = this.repo?.nameWithOwner ?? (isPr ? "Pull requests" : "Issues");
    const head = v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().h(38).px(12).gap(8).items_center()
        .child(svg(isPr ? "mods/t3-tools/pr.svg" : "mods/t3-tools/issue.svg").size(15).flex_none().text_color(t.muted))
        .child(div().min_w(0).flex_1().truncate().text_size(12.5).font_medium().text_color(this.repo ? t.foreground : t.muted)
          .when(Boolean(this.repo?.url), (el) => el.tooltip(this.repo.url)).child(repoName))
        .when(this.loading && this.loaded, (el) => el.child(spinner(t, 12)))
        .child(iconButton(t, `t3-${part}-refresh`, "mods/t3-tools/refresh.svg", "Refresh", (_e, cx) => this.refreshGh(cx), { spin: this.loading && !this.loaded })))
      .child(h_flex().px(12).pb(8).gap(8).items_center()
        .child(segmented(t, `t3-${part}-filter`, filters, this.filter, (id, cx) => this.setFilter(id, cx)))
        .child(div().flex_1())
        .when(this.loaded, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim)
          .child(`${this.items.length} ${this.items.length === 1 ? "item" : "items"}`))));
    let content;
    if (this.loading && !this.loaded) {
      content = [loadingState(t, `Loading ${noun}…`)];
    } else if (this.error && !this.loaded) {
      content = [stateBox(t, {
        icon: "mods/t3-tools/attention.svg", tone: "error", title: `Couldn't load ${noun}`,
        body: this.error, action: "Retry", id: `t3-${part}-retry`,
        onAction: (_e, cx) => this.refreshGh(cx),
      })];
    } else if (!this.loaded) {
      content = [];
    } else if (!this.items.length) {
      const filterLabel = this.filter === "all" ? "" : ` ${this.filter}`;
      content = [stateBox(t, {
        icon: isPr ? "mods/t3-tools/pr.svg" : "mods/t3-tools/issue.svg", tone: "done",
        title: `No${filterLabel} ${noun}`,
        body: "Nothing matches this filter in the repository.",
        action: this.repo?.url ? "Open on GitHub" : null, id: `t3-${part}-open-repo`,
        onAction: () => this.openExternal(this.repo?.url),
      })];
    } else {
      content = [];
      if (this.error) content.push(banner(t, this.error));
      for (const item of this.items) content.push(isPr ? this.prRow(t, item) : this.issueRow(t, item));
    }
    return v_flex().id(`t3-${part}`).size_full().min_h(0).text_color(t.foreground).text_size(13)
      .child(head)
      .child(v_flex().id(`t3-${part}-list`).flex_1().min_h(0).overflow_y_scrollbar().mode("hover").children(content));
  }

  // ---- Usage ----

  refreshUsage(cx) {
    if (checking() || this.loading) return;
    this.loading = true;
    this.error = null;
    const req = ++this.req;
    cx.spawn(async (cx) => {
      try {
        let r;
        try {
          r = await exec("python3", ["-c", USAGE_SCRIPT], { timeout: 15000 });
        } catch (e) {
          throw new Error("Python 3 is required to read OpenCode usage. (" + String(e?.message ?? e) + ")");
        }
        if (req !== this.req) return;
        if (r.code !== 0) {
          const msg = (r.stderr || r.stdout || "").trim().split("\n").pop() || `python3 exited with code ${r.code}`;
          throw new Error(msg);
        }
        let parsed;
        try { parsed = JSON.parse(r.stdout.trim() || "{}"); }
        catch { throw new Error("Could not read the OpenCode usage database."); }
        if (!parsed || !parsed.ok) {
          if (parsed?.error === "missing") throw new Error("No OpenCode database found at ~/.local/share/opencode/opencode.db. Start an OpenCode session first, then refresh.");
          if (parsed?.error === "schema") throw new Error("The OpenCode database has an unexpected schema.");
          throw new Error(String(parsed?.error ?? "Unknown error while reading OpenCode usage."));
        }
        this.usage = parsed;
        this.loaded = true;
        this.error = null;
      } catch (e) {
        if (req !== this.req) return;
        this.error = String(e?.message ?? e);
      } finally {
        if (req === this.req) {
          this.loading = false;
          this.loadedAt = Date.now();
        }
        cx.notify();
      }
    });
  }

  runSearch(cx) {
    if (checking() || !this.searchInput) return;
    const q = String(this.searchInput.value() ?? "").trim();
    this.searchQuery = q;
    this.searchError = null;
    this.searchTruncated = false;
    if (!q) { this.searchState = "idle"; this.searchResults = []; this.searchReq++; cx.notify(); return; }
    const loc = location();
    const req = ++this.searchReq;
    this.searchState = "loading";
    this.searchResults = [];
    cx.spawn(async (cx) => {
      try {
        let r;
        try {
          r = await exec("rg", ["-n", "--no-heading", "--color", "never", "--smart-case", "-F", "-M", "240", "-m", "25", "--", q], { cwd: loc.cwd, on: loc.on, timeout: 20000 });
        } catch (e) {
          throw new Error("ripgrep (rg) is not installed, or the project folder cannot be read.");
        }
        if (req !== this.searchReq) return;
        if (r.code === 1) { this.searchResults = []; this.searchState = "done"; this.searchTruncated = false; return; }
        if (r.code !== 0) {
          const msg = (r.stderr || r.stdout || "").trim().split("\n")[0] || `rg exited with code ${r.code}`;
          throw new Error(msg);
        }
        const lines = r.stdout.split("\n").filter(Boolean);
        this.searchTruncated = lines.length > 160;
        const results = [];
        for (const line of lines.slice(0, 160)) {
          const m = /^(.+?):(\d+):(.*)$/.exec(line);
          if (!m) continue;
          results.push({ file: m[1], line: Number(m[2]), text: m[3].replace(/\s+/g, " ").trim().slice(0, 300) });
        }
        this.searchResults = results;
        this.searchState = "done";
      } catch (e) {
        if (req !== this.searchReq) return;
        this.searchError = String(e?.message ?? e);
        this.searchState = "error";
      } finally {
        if (req === this.searchReq) cx.notify();
      }
    });
  }

  usageContent(t) {
    const out = [];
    const data = this.usage ?? {};
    const range = this.range;
    const totals = data.totals?.[range] ?? { sessions: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0 };
    if (this.error) out.push(banner(t, this.error));
    const num = (v) => Number(v) || 0;
    const totalTokens = num(totals.input) + num(totals.output) + num(totals.cacheRead) + num(totals.cacheWrite);
    const cost = num(totals.cost);
    const card = (label, value, color, tip) => v_flex().flex_1().min_w(0).gap(2).px(10).py(8).rounded(8).bg(t.raised).border_1().border_color(t.border)
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .child(div().flex_none().text_size(10.2).text_color(t.dim).truncate().child(label))
      .child(div().flex_none().text_size(15).font_semibold().text_color(color ?? t.foreground).truncate().child(value));
    const rangeLabel = RANGE_LABEL[range] ?? range;
    out.push(v_flex().flex_none().px(12).pt(12).gap(8)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted)
          .child(`${rangeLabel} · ${num(totals.sessions)} session${num(totals.sessions) === 1 ? "" : "s"}`))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(`updated ${relTime(this.loadedAt)}`)))
      .child(h_flex().gap(8).items_stretch()
        .child(card("Total tokens", fmtCompact(totalTokens), t.foreground, fmtFull(totalTokens) + " tokens"))
        .child(card("Input", fmtCompact(totals.input), t.ansi4, fmtFull(totals.input) + " input tokens"))
        .child(card("Output", fmtCompact(totals.output), t.done, fmtFull(totals.output) + " output tokens")))
      .child(h_flex().gap(8).items_stretch()
        .child(card("Cache read", fmtCompact(totals.cacheRead), t.ansi6, fmtFull(totals.cacheRead) + " cached tokens"))
        .child(card("Sessions", fmtFull(totals.sessions), t.foreground))
        .child(card("Cost", cost > 0 ? `$${cost.toFixed(2)}` : "$0.00", t.foreground))));

    const projects = Array.isArray(data.projects?.[range]) ? data.projects[range] : [];
    if (projects.length) {
      out.push(sectionHeading(t, "By project", projects.length));
      const max = Math.max(1, ...projects.map((p) => num(p.tokens)));
      projects.forEach((p, i) => {
        const name = p.directory === home() ? "~" : baseName(p.directory);
        const color = spaceColor({ id: p.directory }, i, t);
        const pct = Math.max(3, Math.min(100, Math.round(num(p.tokens) / max * 100)));
        out.push(h_flex().id(`t3-usage-project-${i}`).flex_none().mx(12).h(34).gap(8).items_center().tooltip(p.directory || name)
          .child(avatar(t, name, color, 18))
          .child(v_flex().flex_1().min_w(0).gap(4)
            .child(h_flex().gap(6).items_center()
              .child(div().min_w(0).flex_1().truncate().text_size(12.2).text_color(t.foreground).child(name))
              .child(div().flex_none().text_size(11.3).text_color(t.muted).child(fmtCompact(p.tokens) + " tok"))
              .child(div().flex_none().text_size(10.8).text_color(t.dim).child(`${num(p.sessions)} sess`)))
            .child(div().h(4).rounded(2).bg(t.hover).w_full()
              .child(div().h(4).rounded(2).bg(color).w(`${pct}%`)))));
      });
    }

    const recent = Array.isArray(data.recent) ? data.recent : [];
    const cutoff = range === "all" ? 0 : Date.now() - (RANGE_MS[range] ?? 0);
    const shown = recent.filter((s) => (Number(s.updated) || 0) >= cutoff).slice(0, 15);
    if (shown.length) {
      out.push(sectionHeading(t, "Recent sessions", shown.length));
      for (const s of shown) {
        const dir = s.directory ? baseName(s.directory) : "~";
        const tok = num(s.input) + num(s.output) + num(s.cacheRead) + num(s.cacheWrite);
        const c = num(s.cost);
        out.push(v_flex().flex_none().mx(12).px(8).py(6).gap(2).rounded(7).hover((x) => x.bg(t.hover))
          .when(Boolean(s.directory), (el) => el.tooltip(s.directory))
          .child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(12.2).text_color(t.foreground).child(s.title || "Untitled session"))
            .child(div().flex_none().text_size(11).text_color(t.muted).child(fmtCompact(tok) + " tok")))
          .child(h_flex().gap(6).items_center().text_size(10.8).text_color(t.dim)
            .child(div().flex_none().max_w(140).truncate().child(dir))
            .child(div().flex_none().child("·"))
            .child(div().min_w(0).flex_1().truncate().child(s.model || "unknown model"))
            .when(c > 0, (el) => el.child(div().flex_none().child(`· $${c.toFixed(2)}`)))
            .child(div().flex_none().child("· " + relTime(s.updated)))));
      }
    }
    if (!projects.length && !shown.length) {
      out.push(stateBox(t, {
        icon: "mods/t3-tools/usage.svg", title: "No usage in this range",
        body: "Start an OpenCode session in this range and refresh to see its tokens here.",
      }));
    }
    out.push(div().h(12).flex_none());
    return out;
  }

  usageSearchBody(t) {
    const q = this.searchQuery;
    if (this.searchState === "error") {
      return [stateBox(t, {
        icon: "mods/workspace-chrome/search.svg", tone: "error", title: "Search failed",
        body: this.searchError, action: "Retry", id: "t3-usages-retry",
        onAction: (_e, cx) => this.runSearch(cx),
      })];
    }
    if (this.searchState === "loading") return [loadingState(t, `Finding usages of “${q}”…`)];
    if (this.searchState === "idle") {
      const loc = location();
      return [stateBox(t, {
        icon: "mods/workspace-chrome/search.svg", title: "Find usages",
        body: "Search the active project for a symbol or text with ripgrep. Press Enter in the search box to run it.",
        note: `Folder: ${baseName(loc.cwd)}${loc.on ? " on " + loc.on : ""}`,
      })];
    }
    if (!this.searchResults.length) {
      return [stateBox(t, {
        icon: "mods/workspace-chrome/search.svg", title: `No usages of “${q}”`,
        body: "Try a shorter symbol or switch to another active project.",
        action: "Search again", id: "t3-usages-again",
        onAction: (_e, cx) => this.runSearch(cx),
      })];
    }
    const out = [];
    const mono = settings().font_family ?? "JetBrains Mono";
    out.push(h_flex().flex_none().px(12).pt(8).pb(4).gap(6).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(11.2).text_color(t.muted)
        .child(`${this.searchResults.length}${this.searchTruncated ? "+" : ""} usages of “${q}”`))
      .child(div().flex_none().text_size(10.8).text_color(t.dim).child(baseName(location().cwd))));
    let lastFile = null;
    let shown = 0;
    for (const r of this.searchResults) {
      if (shown >= 140) break;
      if (r.file !== lastFile) {
        lastFile = r.file;
        const parts = r.file.split("/");
        const name = parts.pop();
        const dir = parts.join("/");
        out.push(h_flex().flex_none().px(12).pt(8).pb(3).gap(5).items_center().min_w(0)
          .child(div().min_w(0).truncate().text_size(11.2).font_medium().text_color(t.foreground).child(name))
          .when(Boolean(dir), (el) => el.child(div().min_w(0).truncate().text_size(10.8).text_color(t.dim).child(dir))));
      }
      out.push(h_flex().flex_none().px(12).min_h(22).py(1).gap(8).items_start()
        .child(div().w(36).flex_none().text_right().text_size(10.8).text_color(t.dim).font_family(mono).child(String(r.line)))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_family(mono).text_color(t.muted).child(r.text || " ")));
      shown++;
    }
    if (this.searchTruncated || this.searchResults.length > shown) {
      out.push(div().px(12).py(8).text_size(11).text_color(t.dim).child(`Showing the first ${shown} matches. Refine the search to see more.`));
    }
    out.push(div().h(12).flex_none());
    return out;
  }

  renderUsage(cx, t) {
    this.maybeActivate(cx);
    const head = v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().h(38).px(12).gap(8).items_center()
        .child(svg("mods/t3-tools/usage.svg").size(15).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground)
          .child(this.mode === "usage" ? "Usage" : "Find usages"))
        .when(this.mode === "usage" && this.loading && this.loaded, (el) => el.child(spinner(t, 12)))
        .when(this.mode === "usage", (el) => el.child(iconButton(t, "t3-usage-refresh", "mods/t3-tools/refresh.svg", "Refresh usage", (_e, cx) => this.refreshUsage(cx), { spin: this.loading && !this.loaded }))))
      .child(h_flex().px(12).pb(8).gap(8).items_center()
        .child(segmented(t, "t3-usage-mode", USAGE_MODES, this.mode, (id, cx) => { this.mode = id; cx.notify(); }))
        .child(div().flex_1())
        .when(this.mode === "usage", (el) => el.child(segmented(t, "t3-usage-range", USAGE_RANGES, this.range, (id, cx) => { this.range = id; cx.notify(); }))));
    let content;
    if (this.mode === "usages") {
      content = this.usageSearchBody(t);
    } else if (this.loading && !this.loaded) {
      content = [loadingState(t, "Reading OpenCode usage…")];
    } else if (!this.loaded && !this.usage) {
      content = [stateBox(t, {
        icon: "mods/t3-tools/usage.svg", tone: this.error ? "error" : "muted",
        title: this.error ? "Couldn't read usage" : "Read OpenCode usage",
        body: this.error ?? "Usage is read from OpenCode's local session database, with nothing sent anywhere.",
        action: "Retry", id: "t3-usage-retry", onAction: (_e, cx) => this.refreshUsage(cx),
      })];
    } else {
      content = this.usageContent(t);
    }
    return v_flex().id("t3-usage").size_full().min_h(0).text_color(t.foreground).text_size(13)
      .child(head)
      .when(this.mode === "usages" && Boolean(this.searchInput), (el) => el.child(h_flex().id("t3-usage-search").mx(12).mt(8).h(34).flex_none().px(10).gap(8).items_center().rounded(8)
        .border_1().border_color(t.border).bg(t.input).cursor_text()
        .child(svg("mods/workspace-chrome/search.svg").size(14).flex_none().text_color(t.dim))
        .child(Input.new(this.searchInput).flex_1().h_full().text_size(12.5).text_color(t.foreground))
        .when(this.searchState === "loading", (x) => x.child(spinner(t, 12)))))
      .child(v_flex().id("t3-usage-list").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").children(content));
  }

  // ---- Inbox ----

  eventFor(a, token, now, cardsByTab) {
    const card = cardsByTab.get(a.tab);
    return {
      key: `${a.address}|${token}`,
      address: a.address,
      space: a.space,
      tab: a.tab,
      status: a.status,
      at: now,
      since: a.since ?? null,
      title: card?.title ?? a.tab_name ?? "Conversation",
      spaceName: a.space_name ?? card?.space?.name ?? "Workspace",
      agent: a.program?.name ?? a.app ?? "agent",
    };
  }

  seedActivity() {
    const list = agents();
    const activity = activityLog();
    const keys = new Set(activity.map((e) => e && e.key).filter(Boolean));
    const now = Date.now();
    let cardsByTab = null;
    let changed = false;
    for (const a of list) {
      this.seen.set(a.address, tokenOf(a));
      if (a.status === "blocked" || a.status === "done") {
        const token = tokenOf(a);
        const key = `${a.address}|${token}`;
        if (keys.has(key)) continue;
        if (!cardsByTab) cardsByTab = new Map(conversationCards().map((c) => [c.tab.id, c]));
        activity.unshift(this.eventFor(a, token, now, cardsByTab));
        keys.add(key);
        changed = true;
      }
    }
    if (changed) {
      activity.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
      setShared("t3.activity", activity.slice(0, 30));
    }
  }

  tickActivity(cx) {
    if (checking() || window()?.visible === false) return;
    const list = agents();
    const byAddr = new Map(list.map((a) => [a.address, a]));
    const now = Date.now();
    const fresh = [];
    for (const a of list) {
      const token = tokenOf(a);
      if (this.seen.get(a.address) !== token) {
        this.seen.set(a.address, token);
        if (a.status === "blocked" || a.status === "done") fresh.push({ a, token });
      }
    }
    const live = new Set(list.map((a) => a.address));
    for (const addr of [...this.seen.keys()]) if (!live.has(addr)) this.seen.delete(addr);

    const existing = activityLog();
    // Auto-clear alerts once the agent resumes working, becomes idle, or is gone.
    let pruned = existing.filter((e) => {
      if (!e || now - (Number(e.at) || 0) >= 7 * 86400000) return false;
      const cur = byAddr.get(e.address);
      if (!cur) return false;
      if (cur.status === "working" || cur.status === "idle") return false;
      return true;
    });
    let changed = pruned.length !== existing.length;
    if (fresh.length) {
      const cardsByTab = new Map(conversationCards().map((c) => [c.tab.id, c]));
      const keys = new Set(pruned.map((e) => e && e.key).filter(Boolean));
      for (const { a, token } of fresh) {
        const key = `${a.address}|${token}`;
        if (keys.has(key)) continue;
        pruned.unshift(this.eventFor(a, token, now, cardsByTab));
        keys.add(key);
        changed = true;
      }
    }
    if (changed) {
      pruned = pruned
        .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
        .slice(0, 30);
      setShared("t3.activity", pruned);
    }

    const dis = dismissedMap();
    const cleaned = {};
    let disChanged = false;
    for (const a of list) {
      if (dis[a.address] === tokenOf(a)) cleaned[a.address] = dis[a.address];
    }
    const oldKeys = Object.keys(dis);
    const newKeys = Object.keys(cleaned);
    if (oldKeys.length !== newKeys.length || newKeys.some((k) => cleaned[k] !== dis[k])) {
      setShared("t3.dismissed", cleaned);
      disChanged = true;
    }
    if (changed || disChanged) cx.notify();
  }

  inboxAttentionCard(t, c) {
    const a = c.agent;
    const blocked = c.status === "blocked";
    const color = blocked ? t.blocked : t.done;
    const space = c.space;
    const when = a?.since ?? c.tab.changed_at;
    return v_flex().id(`t3-inbox-need-${c.tab.id}`).flex_none().rounded(9).px(8).py(7).gap(4)
      .bg(t.raised).border_1().border_color(t.border).hover((s) => s.bg(t.selected)).cursor_pointer()
      .tooltip(`${space.name} / ${c.tab.name}`)
      .on_click((_e, cx) => { jumpToCard(c); cx.notify(); })
      .child(h_flex().gap(6).items_center()
        .child(avatar(t, space.name, spaceColor(space, c.spaceIndex, t), 16))
        .child(div().min_w(0).flex_1().truncate().text_size(11.3).text_color(t.muted).child(space.name))
        .when(Boolean(when), (el) => el.child(div().flex_none().text_size(10.8).text_color(t.dim).child(relTime(when)))))
      .child(h_flex().gap(7).items_center()
        .child(svg(blocked ? "mods/t3-tools/attention.svg" : "mods/workspace-chrome/circle-check.svg").size(14).flex_none().text_color(color))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(c.title))
        .child(pill(t, blocked ? "Needs you" : "Done", color)))
      .child(h_flex().gap(6).items_center().pl(21)
        .child(svg("mods/workspace-chrome/branch.svg").size(11).flex_none().text_color(t.dim))
        .child(div().min_w(0).flex_1().truncate().text_size(11.2).text_color(t.dim).child(folderLabel(space)))
        .child(h_flex().id(`t3-inbox-dismiss-${a?.address ?? c.tab.id}`).h(22).px(7).flex_none().gap(4).items_center().rounded(6)
          .bg(t.hover).text_size(10.8).text_color(t.muted).hover((s) => s.bg(t.selected).text_color(t.foreground)).cursor_pointer()
          .tooltip(blocked ? "Dismiss until this agent needs you again" : "Mark as read")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { if (a) dismissAgent(a); cx.notify(); })
          .child(svg("mods/workspace-chrome/x.svg").size(10).flex_none())
          .child(blocked ? "Dismiss" : "Mark read")));
  }

  inboxWorkingCard(t, c) {
    const space = c.space;
    const since = c.tab.working_since ?? c.agent?.since ?? c.tab.changed_at;
    return v_flex().id(`t3-inbox-working-${c.tab.id}`).flex_none().rounded(8).px(8).py(6).gap(3).hover((s) => s.bg(t.hover)).cursor_pointer()
      .tooltip(`${space.name} / ${c.tab.name}`)
      .on_click((_e, cx) => { jumpToCard(c); cx.notify(); })
      .child(h_flex().gap(6).items_center()
        .child(avatar(t, space.name, spaceColor(space, c.spaceIndex, t), 16))
        .child(div().min_w(0).flex_1().truncate().text_size(11.3).text_color(t.muted).child(space.name))
        .when(Boolean(since), (el) => el.child(div().flex_none().text_size(10.8).text_color(t.dim).child(relTime(since)))))
      .child(h_flex().gap(7).items_center()
        .child(spinner(t, 13, t.working))
        .child(div().flex_1().min_w(0).truncate().text_size(12.6).font_medium().text_color(t.foreground).child(c.title))
        .child(div().flex_none().text_size(11).text_color(t.working).child("Working")));
  }

  inboxRecentRow(t, e, liveCard) {
    const blocked = e.status === "blocked";
    const color = blocked ? t.blocked : t.done;
    const icon = blocked ? "mods/t3-tools/attention.svg" : "mods/workspace-chrome/circle-check.svg";
    const canJump = Boolean(liveCard);
    return h_flex().id(`t3-inbox-recent-${e.key}`).flex_none().gap(8).items_center().rounded(8).px(8).py(5)
      .when(canJump, (el) => el.hover((s) => s.bg(t.hover)).cursor_pointer().on_click((_e, cx) => { jumpToCard(liveCard); cx.notify(); }))
      .tooltip(canJump ? `${e.spaceName} / ${e.title}` : `${e.spaceName} / ${e.title} (closed)`)
      .child(h_flex().size(20).flex_none().items_center().justify_center().rounded(6).bg(t.raised)
        .child(svg(icon).size(12).text_color(color)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(6).items_center()
          .child(div().min_w(0).flex_1().truncate().text_size(12.2).text_color(canJump ? t.foreground : t.muted).child(e.title || "Conversation"))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(relTime(e.at))))
        .child(h_flex().gap(5).items_center().text_size(10.8).text_color(t.dim)
          .child(div().flex_none().text_color(color).child(blocked ? "Needed you" : "Finished"))
          .child(div().flex_none().child("·"))
          .child(div().min_w(0).truncate().child(e.spaceName || "Workspace"))
          .when(Boolean(e.agent), (x) => x.child(div().flex_none().child("· " + e.agent)))));
  }

  inboxConversationRow(t, c, dis) {
    const space = c.space;
    const a = c.agent;
    const wasAttention = c.status === "blocked" || c.status === "done";
    const dismissed = wasAttention && a && isDismissed(a, dis);
    const statusText = c.status === "blocked" ? "Needs you" : c.status === "done" ? "Done" : c.status === "working" ? "Working"
      : c.status === "idle" ? (a?.program?.name ?? "Idle") : (c.lead?.program?.name ?? "shell");
    const statusColor = dismissed ? t.dim : c.status === "blocked" ? t.blocked : c.status === "done" ? t.done : c.status === "working" ? t.working : t.dim;
    const when = a?.since ?? c.tab.changed_at;
    return h_flex().id(`t3-inbox-conv-${c.tab.id}`).flex_none().gap(8).items_center().rounded(8).px(8).py(6).hover((s) => s.bg(t.hover)).cursor_pointer()
      .tooltip(`${space.name} / ${c.tab.name}`)
      .on_click((_e, cx) => { jumpToCard(c); cx.notify(); })
      .child(avatar(t, space.name, spaceColor(space, c.spaceIndex, t), 18))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(6).items_center()
          .child(div().min_w(0).flex_1().truncate().text_size(12.5).text_color(t.foreground).child(c.title))
          .when(Boolean(when), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(relTime(when)))))
        .child(h_flex().gap(5).items_center().text_size(11).text_color(t.dim)
          .child(div().min_w(0).truncate().child(space.name))
          .child(div().flex_none().child("·"))
          .child(div().min_w(0).truncate().child(folderLabel(space)))
          .child(div().flex_1())
          .when(dismissed, (el) => el.child(div().flex_none().text_color(t.dim).child("Dismissed")))
          .when(!dismissed, (el) => el.child(div().flex_none().text_color(statusColor).child(statusText)))));
  }

  renderInbox(cx, t) {
    const cards = conversationCards();
    const dis = dismissedMap();
    const needs = cards.filter((c) => (c.status === "blocked" || c.status === "done") && (c.agent ? !isDismissed(c.agent, dis) : true));
    needs.sort((a, b) => ((a.status === "blocked" ? 0 : 1) - (b.status === "blocked" ? 0 : 1)) || ((b.agent?.since ?? 0) - (a.agent?.since ?? 0)));
    const needKeys = new Set(needs.map((c) => c.tab.id));
    const working = cards.filter((c) => c.status === "working" && !needKeys.has(c.tab.id));
    const workKeys = new Set(working.map((c) => c.tab.id));
    const rest = cards.filter((c) => !needKeys.has(c.tab.id) && !workKeys.has(c.tab.id));
    const liveTabs = new Map(cards.map((c) => [c.tab.id, c]));
    const liveAgents = new Map(agents().map((a) => [a.address, a]));
    const shownKeys = new Set(needs.map((c) => (c.agent ? `${c.agent.address}|${tokenOf(c.agent)}` : "")));
    const cutoff = Date.now() - 24 * 3600000;
    const recent = activityLog()
      .filter((e) => {
        if (!e || (Number(e.at) || 0) < cutoff || shownKeys.has(e.key)) return false;
        const cur = liveAgents.get(e.address);
        // Hide alerts that have already been answered/resolved (working or idle).
        if (!cur || cur.status === "working" || cur.status === "idle") return false;
        return true;
      })
      .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
      .slice(0, 6);

    const out = [];
    if (needs.length) {
      out.push(sectionHeading(t, "Needs you", needs.length, { px: 6, color: t.muted }));
      for (const c of needs) out.push(this.inboxAttentionCard(t, c));
    }
    if (working.length) {
      out.push(sectionHeading(t, "Working", working.length, { px: 6, color: t.muted }));
      for (const c of working) out.push(this.inboxWorkingCard(t, c));
    }
    if (recent.length) {
      out.push(h_flex().h(28).flex_none().px(6).mt(6).gap(6).items_center()
        .child(div().text_size(11.2).font_semibold().text_color(t.muted).child("Recent"))
        .child(div().text_size(11.2).font_semibold().text_color(t.muted).opacity(0.75).child(String(recent.length)))
        .child(div().flex_1())
        .child(div().id("t3-inbox-clear-recent").px(6).py(2).rounded(4).text_size(10.8).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { setShared("t3.activity", []); cx.notify(); })
          .child("Clear")));
      for (const e of recent) out.push(this.inboxRecentRow(t, e, liveTabs.get(e.tab)));
    }
    if (rest.length) {
      out.push(sectionHeading(t, "Conversations", rest.length, { px: 6, color: t.muted }));
      for (const c of rest) out.push(this.inboxConversationRow(t, c, dis));
    }
    if (!cards.length && !recent.length) {
      out.push(stateBox(t, {
        icon: "mods/t3-tools/inbox.svg", title: "Nothing needs you",
        body: "Agent notifications land here: blocked agents, finished work, and every conversation you can jump back to.",
        action: "New space", id: "t3-inbox-new-space", onAction: () => run("space.new"), primary: true,
      }));
    }
    const summary = needs.length
      ? `${needs.length} need${needs.length === 1 ? "s" : ""} you`
      : working.length ? `${working.length} working` : "All caught up";
    return v_flex().id("t3-inbox").size_full().min_h(0).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(svg("mods/t3-tools/inbox.svg").size(15).flex_none().text_color(t.muted))
        .child(div().flex_none().text_size(12.5).font_medium().text_color(t.foreground).child("Inbox"))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(needs.length ? t.muted : t.dim).child(summary))
        .when(needs.length > 0, (el) => el.child(button(t, "t3-inbox-dismiss-all", "Dismiss all", (_e, cx) => {
          dismissAgents(needs.map((c) => c.agent).filter(Boolean));
          cx.notify();
        }))))
      .child(v_flex().id("t3-inbox-list").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").px(8).pb(10).gap(2).children(out));
  }

  // ---- Panel tab strip ----

  renderTabs() {
    const t = theme();
    const info = panelInfo();
    const current = info.active ?? info.last;
    const list = agents(), dis = dismissedMap();
    const needs = list.filter((a) => (a.status === "blocked" || a.status === "done") && !isDismissed(a, dis)).length;
    return h_flex().id("t3-panel-tabs").size_full().px(8).items_center().gap(1).bg(t.background).border_b(1).border_color(t.border)
      .children(PANEL_TABS.map((item) => {
        const on = item.id === current;
        return h_flex().id(`t3-panel-tab-${item.id}`).h(28).px(8).flex_none().gap(5).items_center().rounded(6).cursor_pointer()
          .when(on, (el) => el.bg(t.selected).text_color(t.foreground))
          .when(!on, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { openPanel(item.id); cx.notify(); })
          .child(div().text_size(12).font_medium().child(item.label))
          .when(item.id === "inbox" && needs > 0, (el) => el.child(div().h(16).min_w(16).px(4).flex_none().flex().items_center().justify_center().rounded(8)
            .bg(t.blocked).text_color("#ffffff").text_size(9.5).font_semibold().child(String(needs))));
      }))
      .child(div().flex_1())
      .child(iconButton(t, "t3-panel-close", "mods/workspace-chrome/x.svg", "Hide panel", () => run("layout.hide", { id: "panel" }), { size: 13 }));
  }

  render(cx) {
    const t = theme();
    switch (this.part) {
      case "tabs": return this.renderTabs();
      case "pr":
      case "issues": return this.renderGh(cx, t);
      case "usage": return this.renderUsage(cx, t);
      default: return this.renderInbox(cx, t);
    }
  }
}
