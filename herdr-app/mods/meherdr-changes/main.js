// Monorepo-aware Changes panel: discovers the root git repo plus nested child
// repos / submodules / worktrees (up to depth 3), shows per-repo status and
// expandable file lists, previews diffs across any repo, and commits per repo.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, checking, shared, setShared } from "herdr";

// Probe Python once per machine: python3/python on Unix and remote hosts,
// including the `py -3` launcher on local Windows.
const pythonCmds = new Map();
function pythonCommand(on = null) {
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

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const rowHeight = (size) => Math.ceil(size * 1.8);
const charWidth = (size) => size * 0.64;
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") { const n = old++; return { kind, number: n, oldNumber: n, text: untab(line.slice(1)) || " " }; }
    if (kind === "+") { const n = next++; return { kind, number: n, newNumber: n, text: untab(line.slice(1)) || " " }; }
    if (kind === " ") { const o = old++; const n = next++; return { kind, number: n, oldNumber: o, newNumber: n, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

function sideBySideRows(rows) {
  const out = [];
  let i = 0;
  while (i < rows.length) {
    const r = rows[i];
    if (r.kind === "@") {
      out.push({ kind: "@", text: r.text });
      i++;
      continue;
    }
    if (r.kind === " ") {
      out.push({
        kind: "pair",
        left: { kind: " ", number: r.oldNumber, text: r.text },
        right: { kind: " ", number: r.newNumber, text: r.text },
      });
      i++;
      continue;
    }
    if (r.kind === "-" || r.kind === "+") {
      const dels = [];
      const adds = [];
      while (i < rows.length && (rows[i].kind === "-" || rows[i].kind === "+")) {
        if (rows[i].kind === "-") dels.push(rows[i]);
        else adds.push(rows[i]);
        i++;
      }
      const len = Math.max(dels.length, adds.length);
      for (let j = 0; j < len; j++) {
        const d = dels[j];
        const a = adds[j];
        out.push({
          kind: "pair",
          left: d ? { kind: "-", number: d.oldNumber, text: d.text } : null,
          right: a ? { kind: "+", number: a.newNumber, text: a.text } : null,
        });
      }
      continue;
    }
    out.push({ kind: "info", text: r.text });
    i++;
  }
  return out;
}

// Fast repo discovery script (runs on local or remote machine via exec).
// Finds root repo (if cwd is inside one) and all child repos/submodules/worktrees up to depth 3.
const DISCOVER_SCRIPT = [
  "import os, sys, json",
  "start = os.path.realpath(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1] else os.getcwd()",
  "skip = {'.git', 'node_modules', 'dist', 'build', '.output', '.tanstack', '.next', '.nuxt', '.turbo', '.cache', 'target', 'vendor', '.venv', 'venv', '__pycache__', 'coverage', 'e2e-results', '.gradle', '.idea', '.vscode', 'out', 'tmp'}",
  "seen = set()",
  "repos = []",
  "max_depth = 3",
  "def add_repo(p):",
  "    rp = os.path.realpath(p)",
  "    if rp in seen:",
  "        return",
  "    seen.add(rp)",
  "    rel = os.path.relpath(rp, start)",
  "    repos.append({'path': rp, 'rel': '.' if rel == '.' else rel.replace(os.sep, '/')})",
  "if os.path.exists(os.path.join(start, '.git')):",
  "    add_repo(start)",
  "for root, dirs, files in os.walk(start):",
  "    rel = os.path.relpath(root, start)",
  "    depth = 0 if rel == '.' else rel.count(os.sep) + 1",
  "    if depth > 0 and ('.git' in dirs or '.git' in files):",
  "        add_repo(root)",
  "    if depth >= max_depth:",
  "        dirs[:] = []",
  "        continue",
  "    dirs[:] = sorted([d for d in dirs if d not in skip and not d.startswith('.git')])",
  "    if len(repos) >= 40:",
  "        break",
  "repos.sort(key=lambda r: (0 if r['rel'] == '.' else 1, r['rel']))",
  "print(json.dumps({'scanRoot': start, 'repos': repos}))",
].join("\n");

function location() {
  const space = spaces().find((s) => s.active);
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null
    ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null)
    : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space };
}
const contextKey = () => {
  const l = location();
  return JSON.stringify([l.on ?? null, l.cwd ?? null]);
};

function baseName(p) {
  if (!p) return "";
  const parts = String(p).split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(p);
}

function repoLabel(repo) {
  if (repo.rel === ".") return baseName(repo.path) || "root";
  return repo.rel;
}

function statusColor(t, status) {
  if (status === "A") return t.ansi2;
  if (status === "D" || status === "U") return t.ansi1;
  return t.ansi3;
}

function fileId(repoPath, filePath) {
  return `${repoPath}::${filePath}`;
}

export default class MeherdrChanges extends View {
  init(_props, cx) {
    this.repos = [];
    this.collapsed = new Map(); // repoPath -> bool (default: clean collapsed, dirty expanded)
    this.selectedRepoPath = null; // null = All repos
    this.onlyDirty = false;
    this.openKey = null; // "repoPath::filePath"
    this.openRepo = null;
    this.openFile = null;
    this.rows = [];
    this.splitRows = [];
    this.longest = 0;
    this.splitLongest = 0;
    this.gutterChars = 4;
    this.diffMode = shared("meherdr.diffMode") === "split" ? "split" : "unified";
    this.message = "";
    this.typing = false;
    this.loading = false;
    this.busy = false;
    this.error = null;
    this.note = null;
    this.scanRoot = null;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const had = Boolean(this.message.trim());
      this.message = this.input.value();
      if (had !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    if (checking()) return;
    this.refresh(cx, true);
    cx.timer.every(1500, (cx) => this.refreshIfDue(cx));
  }

  current(context) {
    return this.context === context && contextKey() === context.key;
  }

  refreshIfDue(cx) {
    if (checking()) return;
    const active = window()?.active !== false;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    const context = this.context;
    if (!context) return;
    if (refocused) context.dirtyAt = Date.now();
    if (!active || this.loading || this.busy) return;
    const now = Date.now();
    if ((context.dirtyAt && now >= context.dirtyAt) || now >= (context.pollAt ?? 0)) {
      this.refresh(cx);
    }
  }

  watch(root, context, cx) {
    if (checking() || context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async (cx) => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 250;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  async scanRepo(repoInfo, on) {
    const cwd = repoInfo.path;
    const git = (args) => exec("git", [...READ, ...args], { cwd, on, timeout: 15000 });
    const [statusRes, branchRes, headRes] = await Promise.all([
      git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]),
      git(["branch", "--show-current"]),
      git(["rev-parse", "--verify", "HEAD"]),
    ]);
    if (statusRes.code !== 0) {
      return { ...repoInfo, branch: "", hasHead: false, files: [], add: 0, del: 0, limited: false, error: (statusRes.stderr || "git status failed").trim() };
    }
    const branch = branchRes.code === 0 ? branchRes.stdout.trim() : "";
    const hasHead = headRes.code === 0;
    const entries = statusRes.stdout.split("\0").filter(Boolean);
    const shown = entries.slice(0, 500);
    const tracked = shown.some((e) => !e.startsWith("??"));
    const stats = {};
    if (tracked) {
      const diffResults = hasHead
        ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])]
        : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
      for (const res of diffResults) {
        if (res.code !== 0) continue;
        for (const entry of res.stdout.split("\0")) {
          const [a, d, ...parts] = entry.split("\t");
          if (!parts.length) continue;
          const p = parts.join("\t");
          const prev = stats[p] ?? { add: 0, del: 0, binary: false };
          stats[p] = {
            add: prev.add + (Number(a) || 0),
            del: prev.del + (Number(d) || 0),
            binary: prev.binary || a === "-",
          };
        }
      }
    }
    const files = [];
    let add = 0, del = 0;
    for (const entry of shown) {
      const xy = entry.slice(0, 2);
      const path = entry.slice(3);
      const fresh = xy === "??";
      const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
      const s = conflict ? "U" : xy.includes("D") ? "D" : (fresh || xy.includes("A")) ? "A" : "M";
      const stat = stats[path] ?? { add: 0, del: 0, binary: false };
      add += stat.add;
      del += stat.del;
      files.push({ path, status: s, fresh, ...stat });
    }
    return {
      ...repoInfo,
      branch,
      hasHead,
      files,
      add,
      del,
      totalFiles: entries.length,
      limited: entries.length > 500,
      error: null,
    };
  }

  refresh(cx, force = false) {
    if (checking()) return;
    const { cwd, on } = location();
    const nextKey = contextKey();
    const visiting = nextKey !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: nextKey, on, dirtyAt: 0, pollAt: 0 };
      this.repos = [];
      this.collapsed = new Map();
      this.selectedRepoPath = null;
      this.openKey = null;
      this.openRepo = null;
      this.openFile = null;
      this.setLines([]);
      this.message = "";
      this.input.set_value("");
      this.error = null;
      this.note = null;
      this.scanRoot = null;
      this.loading = false;
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      this.error = "No active folder";
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) return;
    if (force) context.dirtyAt = 0;
    context.pollAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        // If cwd is inside a git repo, start discovery from its top-level so sibling subrepos inside the monorepo are found too.
        let scanRoot = cwd;
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on, timeout: 10000 }).catch(() => null);
        if (!this.current(context)) return;
        if (top && top.code === 0 && top.stdout.trim()) scanRoot = top.stdout.trim();
        this.watch(scanRoot, context, cx);

        const py = await pythonCommand(on);
        const disc = await exec(py.cmd, [...py.prefix, "-c", DISCOVER_SCRIPT, scanRoot], { cwd: scanRoot, on, timeout: 15000 });
        if (!this.current(context)) return;
        if (disc.code !== 0) {
          throw new Error((disc.stderr || disc.stdout || "Could not scan repositories").trim());
        }
        let parsed;
        try { parsed = JSON.parse(disc.stdout.trim() || "{}"); }
        catch { throw new Error("Failed to parse repository scan output"); }
        const discovered = Array.isArray(parsed?.repos) ? parsed.repos : [];
        this.scanRoot = parsed?.scanRoot ?? scanRoot;
        if (!discovered.length) {
          this.repos = [];
          this.openKey = null;
          this.openRepo = null;
          this.openFile = null;
          this.setLines([]);
          this.error = "No git repository found in this folder";
          return;
        }

        // Scan discovered repos concurrently in small batches so monorepos stay snappy.
        const scanned = [];
        for (let i = 0; i < discovered.length; i += 6) {
          const batch = discovered.slice(i, i + 6);
          const out = await Promise.all(batch.map((r) => this.scanRepo(r, on)));
          if (!this.current(context)) return;
          scanned.push(...out);
        }

        this.repos = scanned;
        this.error = null;
        context.dirtyAt = 0;
        context.pollAt = Date.now() + 12000;

        // Clear stale repo focus if it's no longer in the discovered list.
        if (this.selectedRepoPath && !scanned.some((r) => r.path === this.selectedRepoPath)) {
          this.selectedRepoPath = null;
        }

        // Default collapse: dirty repos expanded, clean repos collapsed.
        for (const r of scanned) {
          if (!this.collapsed.has(r.path)) {
            this.collapsed.set(r.path, r.files.length === 0);
          }
        }

        // Keep open selection if still present, else pick the first changed file in any repo.
        let foundRepo = null, foundFile = null;
        if (this.openKey) {
          for (const r of scanned) {
            const f = r.files.find((x) => fileId(r.path, x.path) === this.openKey);
            if (f) { foundRepo = r; foundFile = f; break; }
          }
        }
        if (!foundFile) {
          for (const r of scanned) {
            if (r.files.length) { foundRepo = r; foundFile = r.files[0]; break; }
          }
        }
        if (foundRepo && foundFile) {
          this.openRepo = foundRepo;
          this.openFile = foundFile;
          this.openKey = fileId(foundRepo.path, foundFile.path);
          try {
            await this.loadDiff(foundRepo, foundFile, on, context);
          } catch {
            if (this.current(context)) this.setLines(["Cannot preview this diff (too large or unreadable)"]);
          }
        } else {
          this.openKey = null;
          this.openRepo = null;
          this.openFile = null;
          this.setLines([]);
        }
      } catch (e) {
        if (this.current(context)) this.error = String(e?.message ?? e);
      } finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  async loadDiff(repo, file, on, context) {
    const k = fileId(repo.path, file.path);
    let lines;
    if (file.fresh || (!repo.hasHead && file.status === "A")) {
      const text = await readTextFile(`${repo.path}/${file.path}`, { on }).catch(() => null);
      if (text === null) lines = ["Cannot preview this file (binary, directory, too large, or unreadable)"];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        const count = countLines(text);
        file.add = count;
        lines = [`@@ -0,0 +1,${count} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map((l) => `+${l}`)];
      }
    } else {
      const args = [...READ, "diff", ...(repo.hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", file.path];
      const r = await exec("git", args, { cwd: repo.path, on, timeout: 15000 });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n");
      const first = all.findIndex((l) => l.startsWith("@@"));
      if (first < 0) {
        if (all.some((l) => l.includes("Subproject commit"))) {
          lines = all.filter((l) => l.startsWith("-") || l.startsWith("+") || l.startsWith("Subproject") || l.startsWith("diff"));
        } else {
          lines = [file.binary ? "Binary file changed" : "No text diff available"];
        }
      } else {
        lines = all.slice(first);
      }
    }
    if (this.current(context) && this.openKey === k) {
      this.setLines(lines.slice(0, 1500).map((line) => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line));
    }
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.splitRows = sideBySideRows(this.rows);
    this.longest = Math.max(0, ...this.rows.map((row) => displayColumns(row.text)));
    this.splitLongest = Math.max(
      0,
      ...this.splitRows.map((row) =>
        row.kind === "pair"
          ? Math.max(row.left ? displayColumns(row.left.text) : 0, row.right ? displayColumns(row.right.text) : 0)
          : displayColumns(row.text || "")
      )
    );
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map((row) => Math.max(row.number ?? 0, row.oldNumber ?? 0, row.newNumber ?? 0)))).length);
  }

  setDiffMode(mode, cx) {
    const next = mode === "split" ? "split" : "unified";
    if (this.diffMode === next) return;
    this.diffMode = next;
    setShared("meherdr.diffMode", next);
    cx.notify();
  }

  pick(repo, file, cx) {
    const k = fileId(repo.path, file.path);
    this.openKey = k;
    this.openRepo = repo;
    this.openFile = file;
    this.setLines([]);
    this.note = null;
    const context = this.context;
    const on = context?.on ?? null;
    cx.spawn(async (cx) => {
      try {
        await this.loadDiff(repo, file, on, context);
      } catch (e) {
        if (this.current(context) && this.openKey === k) {
          this.note = `Cannot preview diff: ${e?.message ?? e}`;
        }
      }
      cx.notify();
    });
    cx.notify();
  }

  selectRepo(repoPath, cx) {
    this.selectedRepoPath = repoPath;
    if (this.scanRoot && repoPath) {
      const prev = shared("meherdr.selectedRepo");
      const next = (prev && typeof prev === "object" && !Array.isArray(prev)) ? { ...prev } : {};
      next[this.scanRoot] = repoPath;
      setShared("meherdr.selectedRepo", next);
    }
    if (repoPath) {
      this.collapsed.set(repoPath, false);
      const repo = this.repos.find((r) => r.path === repoPath);
      if (repo && repo.files.length && this.openRepo?.path !== repoPath) {
        this.pick(repo, repo.files[0], cx);
        return;
      }
    }
    cx.notify();
  }

  targetRepo() {
    if (this.selectedRepoPath) {
      const focused = this.repos.find((r) => r.path === this.selectedRepoPath);
      if (focused && focused.files.length) return focused;
    }
    if (this.openRepo && this.openRepo.files.length) return this.openRepo;
    return this.repos.find((r) => r.files.length) ?? null;
  }

  commit(cx) {
    const target = this.targetRepo();
    if (!target || !this.message.trim() || this.busy || this.loading || this.context?.key !== contextKey()) return;
    const cwd = target.path;
    const on = this.context?.on ?? null;
    const context = this.context;
    const message = this.message.trim();
    this.busy = true;
    this.note = null;
    cx.spawn(async (cx) => {
      try {
        for (const args of [["add", "-A"], ["commit", "-m", message]]) {
          const r = await exec("git", args, { cwd, on, timeout: 30000 });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        if (this.current(context)) {
          this.message = "";
          this.input.set_value("");
        }
      } catch (e) {
        if (this.current(context)) this.note = `Commit failed (${repoLabel(target)}): ${e?.message ?? e}`;
      } finally {
        this.busy = false;
        this.refresh(cx, true);
        cx.notify();
      }
    });
    cx.notify();
  }

  gutter(size) {
    return Math.ceil(this.gutterChars * charWidth(size)) + 2;
  }

  diffRow({ kind, number, text }, t, size) {
    const height = rowHeight(size);
    if (kind === "@") {
      return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    }
    return h_flex().w_full().h(height).flex_none().gap(10)
      .when(kind === "+", (e) => e.bg(t.ansi2 + "18"))
      .when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  splitDiffCell(side, t, size, isLeft) {
    const g = this.gutter(size);
    if (!side) {
      return h_flex().flex_1().min_w(0).h_full().gap(8).px(6)
        .when(isLeft, (e) => e.border_r(1).border_color(t.border))
        .bg(t.raised + "55");
    }
    return h_flex().flex_1().min_w(0).h_full().gap(8).px(6)
      .when(isLeft, (e) => e.border_r(1).border_color(t.border))
      .when(side.kind === "+", (e) => e.bg(t.ansi2 + "18"))
      .when(side.kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(g).flex_none().text_right().text_color(t.dim).child(side.number === undefined ? "" : String(side.number)))
      .child(div().flex_1().min_w(0).truncate().child(side.text));
  }

  splitDiffRow(row, t, size) {
    const height = rowHeight(size);
    if (row.kind === "@") {
      return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(row.text);
    }
    if (row.kind === "info") {
      return div().w_full().px(12).h(height).flex_none().truncate().text_color(t.dim).child(row.text);
    }
    return h_flex().w_full().h(height).flex_none()
      .child(this.splitDiffCell(row.left, t, size, true))
      .child(this.splitDiffCell(row.right, t, size, false));
  }

  renderRepoList(t) {
    const focused = this.selectedRepoPath ? this.repos.filter((r) => r.path === this.selectedRepoPath) : this.repos;
    const visibleRepos = this.onlyDirty && !this.selectedRepoPath ? focused.filter((r) => r.files.length > 0) : focused;
    if (!visibleRepos.length) {
      return [div().px(10).py(12).text_size(12).text_color(t.dim)
        .child(this.error || (this.loading ? "Scanning repositories…" : this.repos.length ? "No uncommitted changes across repos" : "No git repository found"))];
    }
    const items = [];
    const multi = this.repos.length > 1;
    for (const r of visibleRepos) {
      const isCollapsed = this.selectedRepoPath ? false : Boolean(this.collapsed.get(r.path));
      const dirty = r.files.length > 0;
      const name = repoLabel(r);
      if (multi || r.error || !dirty) {
        items.push(h_flex().id(`repo-hdr-${r.path}`).h(27).flex_none().px(6).gap(5).items_center().rounded(6)
          .bg(t.raised).hover((s) => s.bg(t.selected)).cursor_pointer()
          .on_click((_e, cx) => { this.collapsed.set(r.path, !isCollapsed); cx.notify(); })
          .child(svg(isCollapsed ? "mods/files/chevron-right.svg" : "mods/files/chevron-down.svg").size(12).flex_none().text_color(t.dim))
          .child(svg("mods/workspace-chrome/branch.svg").size(11).flex_none().text_color(dirty ? t.foreground : t.dim))
          .child(div().min_w(0).truncate().text_size(11.5).font_semibold().text_color(dirty ? t.foreground : t.muted).child(name))
          .when(Boolean(r.branch), (el) => el.child(div().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(r.branch)))
          .child(div().flex_1())
          .when(Boolean(r.error), (el) => el.child(div().text_size(10.5).text_color(t.blocked).child("err")))
          .when(!r.error && dirty, (el) => el.child(h_flex().gap(5).flex_none().items_center()
            .when(r.add > 0, (x) => x.child(div().text_size(10.5).text_color(t.ansi2).child(`+${r.add}`)))
            .when(r.del > 0, (x) => x.child(div().text_size(10.5).text_color(t.ansi1).child(`−${r.del}`)))
            .child(div().h(16).min_w(16).px(4).flex().items_center().justify_center().rounded(8)
              .bg(t.selected).text_size(10).font_semibold().text_color(t.foreground).child(String(r.totalFiles ?? r.files.length)))))
          .when(!r.error && !dirty, (el) => el.child(div().text_size(10.5).text_color(t.dim).child("clean"))));
      }
      if (!isCollapsed) {
        if (r.error) {
          items.push(div().px(22).py(4).text_size(11).text_color(t.blocked).child(r.error));
        } else if (!dirty) {
          items.push(div().px(22).py(3).text_size(11).text_color(t.dim).child("No uncommitted changes"));
        } else {
          for (const f of r.files) {
            const k = fileId(r.path, f.path);
            const selected = this.openKey === k;
            const parts = f.path.split("/");
            const fname = parts.pop();
            const dir = parts.length ? parts.join("/") + "/" : "";
            items.push(h_flex().id(`chg-${k}`).h(25).flex_none().pl(multi ? 18 : 8).pr(8).gap(7).items_center().rounded(6)
              .cursor_pointer().when(selected, (e) => e.bg(t.selected)).hover((s) => s.bg(selected ? t.selected : t.hover))
              .tooltip(`${name}: ${f.path}`)
              .on_click((_e, cx) => this.pick(r, f, cx))
              .child(div().w(12).flex_none().text_size(10.8).font_semibold().text_color(statusColor(t, f.status)).child(f.status))
              .child(h_flex().flex_1().min_w(0).text_size(12)
                .when(Boolean(dir), (el) => el.child(div().text_color(t.dim).truncate().child(dir)))
                .child(div().max_w(260).min_w(0).truncate().text_color(selected ? t.foreground : t.muted).child(fname)))
              .when(f.add > 0, (e) => e.child(div().flex_none().text_size(10.5).text_color(t.ansi2).child(`+${f.add}`)))
              .when(f.del > 0, (e) => e.child(div().flex_none().text_size(10.5).text_color(t.ansi1).child(`−${f.del}`))));
          }
          if (r.limited) {
            items.push(div().px(multi ? 18 : 8).py(3).text_size(10.5).text_color(t.dim).child(`Showing first 500 of ${r.totalFiles} files`));
          }
        }
      }
    }
    return items;
  }

  render(cx) {
    if (contextKey() !== this.context?.key) this.refresh(cx, true);
    else this.refreshIfDue(cx);
    const t = theme();
    const size = settings().font_size;
    const bare = props()?.bare === true;
    const totalFiles = this.repos.reduce((n, r) => n + (r.totalFiles ?? r.files.length), 0);
    const totalAdd = this.repos.reduce((n, r) => n + r.add, 0);
    const totalDel = this.repos.reduce((n, r) => n + r.del, 0);
    const target = this.targetRepo();
    const enabled = Boolean(this.message.trim() && target && !this.busy && !this.loading);
    const items = this.renderRepoList(t);
    const multi = this.repos.length > 1;
    const dirtyCount = this.repos.filter((r) => r.files.length > 0).length;

    return v_flex().id("meherdr-changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(h_flex().h(bare ? 36 : 42).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().text_size(12.5).font_semibold().child("Changes"))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${totalFiles}`))
        .when(multi, (el) => el.child(div().px(5).py(1).rounded(4).bg(t.raised).text_size(10).text_color(t.muted).child(`${dirtyCount}/${this.repos.length} repos`)))
        .child(div().flex_1())
        .when(totalAdd > 0, (el) => el.child(div().text_size(11).text_color(t.ansi2).child(`+${totalAdd}`)))
        .when(totalDel > 0, (el) => el.child(div().text_size(11).text_color(t.ansi1).child(`−${totalDel}`)))
        .when(multi && !this.selectedRepoPath, (el) => el.child(div().id("meherdr-chg-filter").h(22).px(6).flex_none().flex().items_center().rounded(5)
          .bg(this.onlyDirty ? t.selected : t.raised).text_size(10.5).text_color(this.onlyDirty ? t.foreground : t.muted)
          .cursor_pointer().hover((s) => s.bg(t.selected)).tooltip("Toggle showing clean repos")
          .on_click((_e, cx) => { this.onlyDirty = !this.onlyDirty; cx.notify(); })
          .child(this.onlyDirty ? "Dirty" : "All")))
        .child(div().id("meherdr-chg-refresh").size(24).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip("Refresh all repos")
          .on_click((_e, cx) => this.refresh(cx, true))
          .child(this.loading
            ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900)
            : svg("mods/meherdr-tools/refresh.svg").size(13))))
      .when(multi, (el) => el.child(h_flex().id("meherdr-chg-repo-bar").flex_none().w_full().px(10).py(6).gap(4).items_center().flex_wrap().border_b(1).border_color(t.border)
        .child(h_flex().id("meherdr-chg-repo-all").h(22).px(7).flex_none().items_center().rounded(5).cursor_pointer().text_size(11)
          .when(!this.selectedRepoPath, (x) => x.bg(t.selected).text_color(t.foreground).font_medium())
          .when(Boolean(this.selectedRepoPath), (x) => x.bg(t.raised).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .on_click((_e, cx) => this.selectRepo(null, cx))
          .child("All"))
        .children(this.repos.map((r) => {
          const on = this.selectedRepoPath === r.path;
          const cnt = r.totalFiles ?? r.files.length;
          return h_flex().id(`meherdr-chg-repo-${r.path}`).h(22).px(7).flex_none().gap(4).items_center().rounded(5).cursor_pointer().text_size(11)
            .when(on, (x) => x.bg(t.selected).text_color(t.foreground).font_medium())
            .when(!on, (x) => x.bg(t.raised).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
            .on_click((_e, cx) => this.selectRepo(r.path, cx))
            .child(repoLabel(r))
            .when(cnt > 0, (x) => x.child(div().text_size(9.8).text_color(on ? t.accent : t.dim).child(String(cnt))));
        }))))
      .child(div().flex_1().min_h(80).max_h(260).relative().border_b(1).border_color(t.border)
        .child(v_flex().id("meherdr-changes-list").absolute().inset_0().overflow_y_scroll().p(6).gap(2).children(items))
        .child(Scrollbar.vertical("meherdr-changes-list").absolute().inset_0()))
      .when(Boolean(this.openRepo && this.openFile), (el) => el.child(h_flex().h(28).flex_none().px(10).gap(6).items_center().bg(t.raised).border_b(1).border_color(t.border)
        .when(multi, (x) => x.child(div().px(5).py(1).rounded(4).bg(t.selected).text_size(10).font_medium().text_color(t.foreground).child(repoLabel(this.openRepo))))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(this.openFile.path))
        .child(h_flex().flex_none().p(1.5).gap(1).rounded(5).border_1().border_color(t.border).bg(t.background)
          .child(h_flex().id("meherdr-diff-unified").h(18).px(6).items_center().rounded(3.5).cursor_pointer().text_size(10)
            .when(this.diffMode !== "split", (x) => x.bg(t.selected).text_color(t.foreground).font_medium())
            .when(this.diffMode === "split", (x) => x.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
            .tooltip("Unified diff")
            .on_click((_e, cx) => this.setDiffMode("unified", cx))
            .child("Unified"))
          .child(h_flex().id("meherdr-diff-split").h(18).px(6).items_center().rounded(3.5).cursor_pointer().text_size(10)
            .when(this.diffMode === "split", (x) => x.bg(t.selected).text_color(t.foreground).font_medium())
            .when(this.diffMode !== "split", (x) => x.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
            .tooltip("Side-by-side diff")
            .on_click((_e, cx) => this.setDiffMode("split", cx))
            .child("Split")))))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(div().id("meherdr-changes-diff-x").size_full().overflow_x_scrollbar()
          .child(div()
            .w_full()
            .min_w(
              this.diffMode === "split"
                ? Math.max(520, (this.splitLongest * charWidth(size) + this.gutter(size) + 28) * 2)
                : Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 20)
            )
            .h_full()
            .child(
              this.diffMode === "split"
                ? v_virtual_list("meherdr-changes-diff", this.splitRows.length, rowHeight(size), (i) => `s${i}`,
                    (range) => this.splitRows.slice(range.start, range.end).map((row) => this.splitDiffRow(row, t, size))).size_full()
                : v_virtual_list("meherdr-changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
                    (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size))).size_full()
            )))
        .child(Scrollbar.vertical("meherdr-changes-diff").viewport_from_layout().absolute().inset_0())
        .when(!this.openFile && totalFiles > 0, (e) => e.child(div().absolute().top(8).px(12).text_size(11).text_color(t.dim).child("Select a file to view its diff"))))
      .when(Boolean(this.note), (e) => e.child(div().px(10).py(6).text_size(11).text_color(t.ansi1).child(this.note)))
      .child(h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
        .child(div().id("meherdr-commit-msg").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(8)
          .border_1().border_color(this.typing ? t.accent : t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(div().id("meherdr-commit-btn").h(32).px(12).flex_none().flex().items_center().rounded(8)
          .bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim)
          .text_size(11.5).font_medium().when(enabled, (e) => e.cursor_pointer())
          .tooltip(target ? `Stage all and commit in ${repoLabel(target)}` : "No changed repo")
          .on_click((_e, cx) => this.commit(cx))
          .child(this.busy ? "Committing…" : (multi && target ? `Commit ${baseName(target.path)}` : "Commit"))));
  }
}
