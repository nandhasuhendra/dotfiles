// Right-click context menu for the Files panel (copy path, rename, new, delete, ...).
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { props, closeOverlay, theme, exec, notify, run, setShared } from "herdr";

const isMarkdown = (path) => /\.(md|markdown|mdown|mkd|mdx)$/i.test(path || "");

export default class FilesMenu extends View {
  init(_p, cx) {
    this.p = props() ?? {};
    this.mode = null;
    this.confirm = false;
  }

  abs(rel) { const r = this.p.root; return rel ? `${r.endsWith("/") ? r : r + "/"}${rel}` : r; }
  close() { closeOverlay(this.p.overlay); }
  parent() {
    const { path, dir } = this.p;
    if (!path) return "";
    return dir ? path : (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
  }

  async sh(cmd, args, done, opts = {}) {
    try {
      const r = await exec(cmd, args, { cwd: this.p.root, on: opts.local ? null : this.p.on, timeout: 15000 });
      notify({ title: r.code === 0 ? done : "Failed", body: r.code === 0 ? (this.p.path || "") : (r.stderr || "").trim().slice(0, 200), level: r.code === 0 ? "info" : "error" });
    } catch (e) { notify({ title: "Failed", body: String(e?.message ?? e).slice(0, 200), level: "error" }); }
    this.close();
  }

  copy(text) {
    this.sh("sh", ["-c", 'if command -v wl-copy >/dev/null 2>&1; then printf %s "$1" | wl-copy; else printf %s "$1" | xclip -selection clipboard; fi', "sh", text], "Copied", { local: true });
  }

  ask(mode, cx) {
    this.mode = mode;
    const initial = mode === "rename" ? this.p.path.split("/").pop() : "";
    this.input = InputState.new({ placeholder: mode === "rename" ? "New name" : mode === "file" ? "New file name" : "New folder name", value: initial });
    this.input.on("submit", () => this.submit());
    cx.notify();
    cx.timer.after(1, () => { this.input.focus(); this.input.set_selected_range({ start: 0, end: initial.length }); });
  }

  submit() {
    const name = this.input.value().trim();
    if (!name || name.includes("/")) { notify({ title: "Invalid name", body: "No slashes, not empty", level: "error" }); return; }
    const par = this.mode === "rename"
      ? (this.p.path.includes("/") ? this.p.path.slice(0, this.p.path.lastIndexOf("/")) : "")
      : this.parent();
    const target = this.abs(par ? `${par}/${name}` : name);
    if (this.mode === "rename") this.sh("mv", ["-n", "--", this.abs(this.p.path), target], "Renamed");
    else if (this.mode === "file") this.sh("touch", ["--", target], "File created");
    else this.sh("mkdir", ["-p", "--", target], "Folder created");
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
      return box.child(div().px(10).py(6).text_size(11.5).text_color(t.dim).child(`Move “${this.p.path.split("/").pop()}” to trash?`))
        .child(item("yes", "Move to trash", () => this.sh("gio", ["trash", "--", this.abs(this.p.path)], "Moved to trash"), true))
        .child(item("no", "Cancel", () => this.close()));
    }
    return box
      .when(has && !this.p.dir && isMarkdown(this.p.path), (el) => el
        .child(item("md-preview", "Open in Docs (Preview)", () => {
          setShared("t3.docRequest", { file: this.abs(this.p.path), cwd: this.p.root, on: this.p.on, mode: "preview", ts: Date.now() });
          run("layout.select", { stack: "panel-body", child: "docs" });
          run("layout.show", { id: "panel" });
          this.close();
        }))
        .child(item("md-raw", "Open in Docs (Raw)", () => {
          setShared("t3.docRequest", { file: this.abs(this.p.path), cwd: this.p.root, on: this.p.on, mode: "raw", ts: Date.now() });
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
      .child(item("open", "Open externally", () => this.sh("xdg-open", [this.abs(this.p.path || "")], "Opened")))
      .when(has, (el) => el.child(sep()).child(item("del", "Delete…", (c) => { this.confirm = true; c.notify(); }, true)));
  }
}
