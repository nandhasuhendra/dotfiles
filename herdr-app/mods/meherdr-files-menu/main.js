// Right-click context menu for the Files panel (copy path, rename, new, delete, ...).
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { props, closeOverlay, theme, exec, notify, run, setShared, window } from "herdr";

const isMarkdown = (path) => /\.(md|markdown|mdown|mkd|mdx)$/i.test(path || "");
// PowerShell single-quoted strings are literal (only ' needs doubling).
const psQuote = (text) => "'" + String(text ?? "").replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&") + "'";
const splitPath = (p) => {
  const s = String(p ?? ""), i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return i >= 0 ? [s.slice(0, i), s.slice(i + 1)] : ["", s];
};

export default class FilesMenu extends View {
  init(_p, cx) {
    this.p = props() ?? {};
    this.mode = null;
    this.confirm = false;
  }

  abs(rel) { const r = this.p.root; return rel ? `${r.endsWith("/") || r.endsWith("\\") ? r : r + "/"}${rel}` : r; }
  close() { closeOverlay(this.p.overlay); }
  parent() {
    const { path, dir } = this.p;
    if (!path) return "";
    return dir ? path : splitPath(path)[0];
  }
  winLocal() { return !this.p.on && window()?.platform === "windows"; }

  async sh(cmd, args, done, opts = {}) {
    try {
      const r = await exec(cmd, args, { cwd: this.p.root, on: opts.local ? null : this.p.on, timeout: 15000 });
      notify({ title: r.code === 0 ? done : "Failed", body: r.code === 0 ? (this.p.path || "") : (r.stderr || "").trim().slice(0, 200), level: r.code === 0 ? "info" : "error" });
    } catch (e) { notify({ title: "Failed", body: String(e?.message ?? e).slice(0, 200), level: "error" }); }
    this.close();
  }

  copy(text) {
    const plat = window()?.platform;
    if (plat === "macos") this.sh("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", text], "Copied", { local: true });
    else if (plat === "windows") this.sh("powershell", ["-NoProfile", "-Command", "Set-Clipboard -Value " + psQuote(text)], "Copied", { local: true });
    else this.sh("sh", ["-c", 'if command -v wl-copy >/dev/null 2>&1; then printf %s "$1" | wl-copy; elif command -v xclip >/dev/null 2>&1; then printf %s "$1" | xclip -selection clipboard; else printf %s "$1" | xsel --clipboard --input; fi', "sh", text], "Copied", { local: true });
  }

  openExternal(path) {
    const plat = window()?.platform;
    if (!this.p.on && plat === "macos") this.sh("open", [path], "Opened");
    else if (!this.p.on && plat === "windows") this.sh("powershell", ["-NoProfile", "-Command", "Start-Process " + psQuote(path)], "Opened");
    else this.sh("xdg-open", [path], "Opened");
  }

  renamePath(src, dst) {
    if (!this.winLocal()) return this.sh("mv", ["-n", "--", src, dst], "Renamed");
    const script = [
      "$src = " + psQuote(src) + "; $dst = " + psQuote(dst),
      "if ([IO.File]::Exists($dst) -or [IO.Directory]::Exists($dst)) { Write-Error 'A file or folder with that name already exists.'; exit 1 }",
      "if ([IO.Directory]::Exists($src)) { [IO.Directory]::Move($src, $dst) }",
      "elseif ([IO.File]::Exists($src)) { [IO.File]::Move($src, $dst) }",
      "else { Write-Error 'Path not found'; exit 1 }",
    ].join("; ");
    return this.sh("powershell", ["-NoProfile", "-Command", script], "Renamed");
  }

  newFilePath(target) {
    if (!this.winLocal()) return this.sh("sh", ["-c", 'mkdir -p -- "$(dirname -- "$1")" && touch -- "$1"', "sh", target], "File created");
    const script = [
      "$p = " + psQuote(target),
      "$d = [IO.Path]::GetDirectoryName($p)",
      "if ($d) { [IO.Directory]::CreateDirectory($d) | Out-Null }",
      "[IO.File]::Open($p, [IO.FileMode]::OpenOrCreate).Close()",
    ].join("; ");
    return this.sh("powershell", ["-NoProfile", "-Command", script], "File created");
  }

  newFolderPath(target) {
    if (!this.winLocal()) return this.sh("mkdir", ["-p", "--", target], "Folder created");
    const script = "$p = " + psQuote(target) + "; [IO.Directory]::CreateDirectory($p) | Out-Null";
    return this.sh("powershell", ["-NoProfile", "-Command", script], "Folder created");
  }

  trashPath(path) {
    if (this.winLocal()) {
      const script = [
        "Add-Type -AssemblyName Microsoft.VisualBasic",
        "$p = " + psQuote(path),
        "if ([IO.Directory]::Exists($p)) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin) }",
        "elseif ([IO.File]::Exists($p)) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin) }",
        "else { Write-Error 'Path not found'; exit 1 }",
      ].join("; ");
      return this.sh("powershell", ["-NoProfile", "-Command", script], "Moved to trash");
    }
    if (!this.p.on && window()?.platform === "macos") {
      const script = 'if command -v trash >/dev/null 2>&1; then trash "$1"; else osascript -e \'on run argv\' -e \'tell application "Finder" to delete POSIX file (item 1 of argv)\' -e \'end run\' -- "$1"; fi';
      return this.sh("sh", ["-c", script, "sh", path], "Moved to trash");
    }
    const script = 'if command -v gio >/dev/null 2>&1; then gio trash -- "$1"; elif command -v trash-put >/dev/null 2>&1; then trash-put -- "$1"; elif command -v trash >/dev/null 2>&1; then trash -- "$1"; else echo "Install gio (glib) or trash-cli to move files to trash." >&2; exit 1; fi';
    return this.sh("sh", ["-c", script, "sh", path], "Moved to trash");
  }

  ask(mode, cx) {
    this.mode = mode;
    const initial = mode === "rename" ? splitPath(this.p.path)[1] : "";
    this.input = InputState.new({ placeholder: mode === "rename" ? "New name" : mode === "file" ? "New file name" : "New folder name", value: initial });
    this.input.on("submit", () => this.submit());
    cx.notify();
    cx.timer.after(1, () => { this.input.focus(); this.input.set_selected_range({ start: 0, end: initial.length }); });
  }

  submit() {
    const name = this.input.value().trim();
    if (!name || /[\\/]/.test(name) || name === "." || name === "..") { notify({ title: "Invalid name", body: "No slashes, not empty", level: "error" }); return; }
    const par = this.mode === "rename" ? splitPath(this.p.path)[0] : this.parent();
    const target = this.abs(par ? `${par}/${name}` : name);
    if (this.mode === "rename") this.renamePath(this.abs(this.p.path), target);
    else if (this.mode === "file") this.newFilePath(target);
    else this.newFolderPath(target);
  }

  render(cx) {
    const t = theme(), has = Boolean(this.p.path);
    const item = (id, label, fn, danger) => h_flex().id(`fm-${id}`).h(28).px(10).items_center().rounded(5).cursor_pointer().text_size(12.5)
      .text_color(danger ? t.blocked : t.foreground).hover((s) => s.bg(t.hover))
      .on_click((_e, c) => fn(c)).child(label);
    const sep = () => div().h(1).my(3).bg(t.border);
    const box = v_flex().p(4).bg(t.popover ?? t.background);
    if (this.mode) {
      return box.p(8).gap(6)
        .child(div().text_size(11).text_color(t.dim).child(this.mode === "rename" ? "Rename" : this.mode === "file" ? "New file" : "New folder"))
        .child(Input.new(this.input).h(30).px(8).rounded(6).border_1())
        .child(div().text_size(10.5).text_color(t.dim).child("Enter to confirm · Esc to cancel"));
    }
    if (this.confirm) {
      return box.child(div().px(10).py(6).text_size(11.5).text_color(t.dim).child(`Move “${splitPath(this.p.path)[1]}” to trash?`))
        .child(item("yes", "Move to trash", () => this.trashPath(this.abs(this.p.path)), true))
        .child(item("no", "Cancel", () => this.close()));
    }
    return box
      .when(has && !this.p.dir && isMarkdown(this.p.path), (el) => el
        .child(item("md-preview", "Open in Docs (Preview)", () => {
          setShared("meherdr.docRequest", { file: this.abs(this.p.path), cwd: this.p.root, on: this.p.on, mode: "preview", ts: Date.now() });
          run("layout.select", { stack: "panel-body", child: "docs" });
          run("layout.show", { id: "panel" });
          this.close();
        }))
        .child(item("md-raw", "Open in Docs (Raw)", () => {
          setShared("meherdr.docRequest", { file: this.abs(this.p.path), cwd: this.p.root, on: this.p.on, mode: "raw", ts: Date.now() });
          run("layout.select", { stack: "panel-body", child: "docs" });
          run("layout.show", { id: "panel" });
          this.close();
        }))
        .child(sep()))
      .when(has, (el) => el
        .child(item("path", "Copy path", () => this.copy(this.abs(this.p.path))))
        .child(item("rel", "Copy relative path", () => this.copy(this.p.path)))
        .child(sep())
        .child(item("rename", "Rename…", (c) => this.ask("rename", c))))
      .child(item("newf", "New file…", (c) => this.ask("file", c)))
      .child(item("newd", "New folder…", (c) => this.ask("folder", c)))
      .when(!has, (el) => el.child(item("pathroot", "Copy folder path", () => this.copy(this.abs("")))))
      .child(sep())
      .child(item("open", "Open externally", () => this.openExternal(this.abs(this.p.path || ""))))
      .when(has, (el) => el.child(sep()).child(item("del", "Delete…", (c) => { this.confirm = true; c.notify(); }, true)));
  }
}
