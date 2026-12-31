// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Input, InputState, TextView } from "gpui-base";
import { openOverlay, spaces, panes, focused, exec, readTextFile, writeTextFile, watchFolder, theme, settings, window, props, shared } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") || root.endsWith("\\") ? root : root + "/"}${path}`;
// PowerShell single-quoted strings are literal (only ' needs doubling).
const psQuote = (text) => "'" + String(text ?? "").replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&") + "'";
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const isMarkdown = (path) => /\.(md|markdown|mdown|mkd|mdx)$/i.test(path || "");
const PER_FOLDER = 500, TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.lastFilesReq = 0;
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  checkFilesRequest(cx) {
    const req = shared("meherdr.filesRequest");
    if (!req || !req.ts || req.ts === this.lastFilesReq) return;
    this.lastFilesReq = req.ts;
    const context = this.context;
    const root = (this.root || "").replace(/\\/g, "/").replace(/\/+$/, "");
    const rawFile = req.file ? String(req.file).replace(/\\/g, "/") : "";
    const rawFolder = req.folder ? String(req.folder).replace(/\\/g, "/").replace(/\/+$/, "") : "";
    const toRel = (abs) => {
      if (!root || !abs) return null;
      if (abs === root) return "";
      if (abs.startsWith(root + "/")) return abs.slice(root.length + 1);
      return null;
    };
    const relFile = toRel(rawFile);
    const relFolder = relFile !== null
      ? (relFile.includes("/") ? relFile.slice(0, relFile.lastIndexOf("/")) : "")
      : toRel(rawFolder);
    if (relFolder === null || !context) return;
    // Only reveal the folder path; clear any previously opened file preview.
    if (this.file) this.show(null);
    const dirs = [];
    if (relFolder) {
      const parts = relFolder.split("/").filter(Boolean);
      let acc = "";
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        dirs.push(acc);
        this.folders.add(acc);
      }
    }
    cx.spawn(async cx2 => {
      try {
        for (const d of dirs) {
          if (!this.current(context)) return;
          await this.loadFolder(d, context);
        }
      } catch (e) {
        if (this.current(context)) this.error = String(e);
      } finally {
        cx2.notify();
      }
    });
  }

  refreshIfDue(cx) {
    this.checkFilesRequest(cx);
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx, mode = null) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null; this.fileText = null;
    this.fileRawFull = null; this.fileTruncated = false; this.fileSaving = false; this.fileSaveMsg = null;
    if (path && isMarkdown(path)) this.mdMode = mode || this.mdMode || "preview";
    else this.mdMode = "raw";
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.fileTruncated = text.length > 400000;
        this.fileRawFull = text;
        this.fileText = this.fileTruncated ? text.slice(0, 400000) + "\n… (file truncated)" : text;
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: this.fileTruncated || Boolean(on),
          value: this.fileText,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
        this.code.on("change", (_e, cx2) => {
          if (this.fileSaveMsg === "Saved") this.fileSaveMsg = null;
          cx2.notify();
        });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  isFileDirty() {
    return Boolean(this.code && this.file && !this.fileTruncated && !this.on && this.code.value() !== this.fileText);
  }

  saveFile(cx) {
    if (!this.code || !this.file || this.fileSaving || this.fileTruncated || this.on) return;
    const next = this.code.value();
    const expected = this.fileRawFull;
    const target = under(this.root, this.file);
    this.fileSaving = true;
    this.fileSaveMsg = "Saving…";
    cx.notify();
    cx.spawn(async cx2 => {
      try {
        await writeTextFile(target, next, expected);
        this.fileRawFull = next;
        this.fileText = next;
        this.fileSaveMsg = "Saved";
        this.refresh(cx2);
      } catch (e) {
        this.fileSaveMsg = "Save failed: " + String(e?.message || e).slice(0, 120);
      } finally {
        this.fileSaving = false;
        cx2.notify();
      }
    });
  }

  menu(target) {
    openOverlay({ mod: "meherdr-files-menu", kind: "popup", width: 220, props: { root: this.root, on: this.on, ...target } });
  }

  abs(p) { return under(this.root, p); }
  parentOf(sel) {
    if (!sel) return "";
    if (sel.dir) return sel.path;
    return sel.path.includes("/") ? sel.path.slice(0, sel.path.lastIndexOf("/")) : "";
  }
  winLocal() { return !this.on && window()?.platform === "windows"; }

  say(msg, cx) { this.msg = msg; cx.notify(); }

  async run(cx, cmd, args, done) {
    try {
      const r = await exec(cmd, args, { cwd: this.root, on: this.on, timeout: 15000 });
      this.say(r.code === 0 ? done : (r.stderr || "Failed").trim().slice(0, 160), cx);
    } catch (e) { this.say(String(e?.message ?? e).slice(0, 160), cx); }
    this.op = null; this.refresh(cx);
  }

  copy(text, cx) {
    const plat = window()?.platform;
    const p = plat === "macos"
      ? exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", text], { timeout: 5000 })
      : plat === "windows"
      ? exec("powershell", ["-NoProfile", "-Command", "Set-Clipboard -Value " + psQuote(text)], { timeout: 8000 })
      : exec("sh", ["-c", 'if command -v wl-copy >/dev/null 2>&1; then printf %s "$1" | wl-copy; elif command -v xclip >/dev/null 2>&1; then printf %s "$1" | xclip -selection clipboard; else printf %s "$1" | xsel --clipboard --input; fi', "sh", text], { timeout: 5000 });
    p.then((r) => this.say(r.code === 0 ? "Copied: " + text : "Copy failed", cx)).catch((e) => this.say(String(e?.message ?? e).slice(0, 160), cx));
  }

  openExternal(cx, path) {
    const plat = window()?.platform;
    if (!this.on && plat === "macos") this.run(cx, "open", [path], "Opened");
    else if (!this.on && plat === "windows") this.run(cx, "powershell", ["-NoProfile", "-Command", "Start-Process " + psQuote(path)], "Opened");
    else this.run(cx, "xdg-open", [path], "Opened");
  }

  renamePath(cx, src, dst) {
    if (!this.winLocal()) return this.run(cx, "mv", ["-n", "--", src, dst], "Renamed");
    const script = [
      "$src = " + psQuote(src) + "; $dst = " + psQuote(dst),
      "if ([IO.File]::Exists($dst) -or [IO.Directory]::Exists($dst)) { Write-Error 'A file or folder with that name already exists.'; exit 1 }",
      "if ([IO.Directory]::Exists($src)) { [IO.Directory]::Move($src, $dst) }",
      "elseif ([IO.File]::Exists($src)) { [IO.File]::Move($src, $dst) }",
      "else { Write-Error 'Path not found'; exit 1 }",
    ].join("; ");
    return this.run(cx, "powershell", ["-NoProfile", "-Command", script], "Renamed");
  }

  newFilePath(cx, target) {
    if (!this.winLocal()) return this.run(cx, "sh", ["-c", 'mkdir -p -- "$(dirname -- "$1")" && touch -- "$1"', "sh", target], "Created file");
    const script = [
      "$p = " + psQuote(target),
      "$d = [IO.Path]::GetDirectoryName($p)",
      "if ($d) { [IO.Directory]::CreateDirectory($d) | Out-Null }",
      "[IO.File]::Open($p, [IO.FileMode]::OpenOrCreate).Close()",
    ].join("; ");
    return this.run(cx, "powershell", ["-NoProfile", "-Command", script], "Created file");
  }

  newFolderPath(cx, target) {
    if (!this.winLocal()) return this.run(cx, "mkdir", ["-p", "--", target], "Created folder");
    const script = "$p = " + psQuote(target) + "; [IO.Directory]::CreateDirectory($p) | Out-Null";
    return this.run(cx, "powershell", ["-NoProfile", "-Command", script], "Created folder");
  }

  trashPath(cx, path) {
    if (this.winLocal()) {
      const script = [
        "Add-Type -AssemblyName Microsoft.VisualBasic",
        "$p = " + psQuote(path),
        "if ([IO.Directory]::Exists($p)) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin) }",
        "elseif ([IO.File]::Exists($p)) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin) }",
        "else { Write-Error 'Path not found'; exit 1 }",
      ].join("; ");
      return this.run(cx, "powershell", ["-NoProfile", "-Command", script], "Moved to trash");
    }
    if (!this.on && window()?.platform === "macos") {
      const script = 'if command -v trash >/dev/null 2>&1; then trash "$1"; else osascript -e \'on run argv\' -e \'tell application "Finder" to delete POSIX file (item 1 of argv)\' -e \'end run\' -- "$1"; fi';
      return this.run(cx, "sh", ["-c", script, "sh", path], "Moved to trash");
    }
    const script = 'if command -v gio >/dev/null 2>&1; then gio trash -- "$1"; elif command -v trash-put >/dev/null 2>&1; then trash-put -- "$1"; elif command -v trash >/dev/null 2>&1; then trash -- "$1"; else echo "Install gio (glib) or trash-cli to move files to trash." >&2; exit 1; fi';
    return this.run(cx, "sh", ["-c", script, "sh", path], "Moved to trash");
  }

  startOp(mode, cx) {
    const sel = this.sel;
    if (mode !== "new-file" && mode !== "new-folder" && !sel) return;
    this.op = mode; this.msg = null;
    const initial = mode === "rename" ? sel.path.split("/").pop() : "";
    this.opInput = InputState.new({ placeholder: mode === "rename" ? "New name" : mode === "new-file" ? "File name" : "Folder name", value: initial });
    this.opInput.on("submit", (_e, cx2) => this.submitOp(cx2));
    cx.notify();
    cx.timer.after(1, () => { this.opInput?.focus(); this.opInput?.set_selected_range({ start: 0, end: initial.length }); });
  }

  submitOp(cx) {
    const name = this.opInput.value().trim(), sel = this.sel, mode = this.op;
    if (!name || /[\\/]/.test(name) || name === "." || name === "..") { this.say("Enter a valid name (no slashes)", cx); return; }
    const parent = mode === "rename" ? this.parentOf(sel?.dir ? { path: sel.path.includes("/") ? sel.path.slice(0, sel.path.lastIndexOf("/")) : "", dir: true } : sel) : this.parentOf(sel);
    const target = this.abs(parent ? `${parent}/${name}` : name);
    if (mode === "rename") this.renamePath(cx, this.abs(sel.path), target);
    else if (mode === "new-file") this.newFilePath(cx, target);
    else this.newFolderPath(cx, target);
  }

  actions(t, cx) {
    const sel = this.sel;
    const btn = (id, label, fn, danger) => div().id(`fa-${id}`).h(24).px(8).flex_none().flex().items_center().rounded(5).text_size(11.5).cursor_pointer()
      .text_color(danger ? t.blocked : t.muted).hover(s => s.bg(t.hover).text_color(danger ? t.blocked : t.foreground))
      .on_click((_e, cx2) => fn(cx2)).child(label);
    const box = v_flex().flex_none().px(8).py(6).gap(5).border_b(1).border_color(t.border).bg(t.chrome ?? t.background);
    box.child(div().text_size(11).text_color(t.dim).truncate().child(sel ? (sel.dir ? "Folder: " : "File: ") + sel.path : "Select a file or folder (New works in project root)"));
    box.child(h_flex().gap(2).flex_wrap()
      .child(btn("path", "Copy path", c => sel ? this.copy(this.abs(sel.path), c) : this.copy(this.root, c)))
      .child(btn("rel", "Copy relative", c => sel && this.copy(sel.path, c)))
      .child(btn("rename", "Rename", c => this.startOp("rename", c)))
      .child(btn("newf", "New file", c => this.startOp("new-file", c)))
      .child(btn("newd", "New folder", c => this.startOp("new-folder", c)))
      .child(btn("reveal", "Open externally", c => this.openExternal(c, this.abs(sel ? sel.path : ""))))
      .child(this.confirmDel ? btn("delc", "Confirm trash", c => { this.confirmDel = false; sel && this.trashPath(c, this.abs(sel.path)); }, true)
        : btn("del", "Delete", c => { if (sel) { this.confirmDel = true; this.say("Click “Confirm trash” to move to trash", c); } }, true)));
    if (this.op && this.opInput) box.child(Input.new(this.opInput).h(28).px(8).rounded(6).border_1());
    if (this.msg) box.child(div().text_size(11).text_color(t.dim).truncate().child(this.msg));
    return box;
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .when(this.sel?.path === path, el => el.bg(t.selected ?? t.hover))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.sel = { path, dir: entry.dir }; cx.notify(); this.menu({ path, dir: entry.dir }); })
        .on_click((_e, cx) => { this.sel = { path, dir: entry.dir }; this.confirmDel = false; this.op = null; this.msg = null; return entry.dir ? this.toggle(path, cx) : this.show(path, cx); })
        .child(entry.dir ? svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.fileSaveMsg ?? this.file ?? this.root?.split(/[\\/]/).pop() ?? ""))
        .when(Boolean(this.file) && !this.fileTruncated && !this.on && !(isMarkdown(this.file) && this.mdMode === "preview"), el => el.child(
          div().id("files-save").h(22).px(8).flex_none().flex().items_center().rounded(5).cursor_pointer().text_size(11).font_medium()
            .bg(this.isFileDirty() ? t.selected ?? t.surface : t.chrome ?? t.background)
            .text_color(this.isFileDirty() ? t.foreground : t.muted)
            .border_1().border_color(this.isFileDirty() ? t.accent : t.border)
            .hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx2) => this.saveFile(cx2))
            .child(this.fileSaving ? "Saving…" : (this.isFileDirty() ? "Save •" : "Save"))
        ))
        .when(Boolean(this.file) && isMarkdown(this.file), el => el.child(
          h_flex().flex_none().p(2).gap(2).rounded(6).border_1().border_color(t.border).bg(t.chrome ?? t.background)
            .child(div().id("files-md-preview").h(20).px(7).flex().items_center().rounded(4).cursor_pointer().text_size(11)
              .text_color(this.mdMode === "preview" ? t.foreground : t.muted)
              .when(this.mdMode === "preview", el => el.bg(t.selected ?? t.surface))
              .hover(s => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx2) => { this.mdMode = "preview"; cx2.notify(); })
              .child("Preview"))
            .child(div().id("files-md-raw").h(20).px(7).flex().items_center().rounded(4).cursor_pointer().text_size(11)
              .text_color(this.mdMode === "raw" ? t.foreground : t.muted)
              .when(this.mdMode === "raw", el => el.bg(t.selected ?? t.surface))
              .hover(s => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx2) => { this.mdMode = "raw"; cx2.notify(); })
              .child("Raw"))
        )))
            .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().on_mouse_down("right", () => this.menu({})).min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file) && isMarkdown(this.file) && this.mdMode === "preview", el => el.child(this.fileText !== null
        ? v_flex().id("files-md-view").flex_1().min_h(0).px(18).py(14).overflow_y_scrollbar()
            .child(TextView.markdown("files-md-" + this.file, this.fileText || "*This file is empty.*")
              .w_full().text_size(14).text_color(t.foreground).selectable(true).scrollable(false))
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")))
      .when(Boolean(this.file) && !(isMarkdown(this.file) && this.mdMode === "preview"), el => el.child(this.code
        ? div().flex_1().min_h(0).flex().flex_col()
            .on_key_down((e, cx2) => {
              const mod = e.modifiers?.platform || e.modifiers?.control;
              if (mod && String(e.key).toLowerCase() === "s") {
                cx2.stop_propagation();
                this.saveFile(cx2);
              }
            })
            .child(Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0))
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
