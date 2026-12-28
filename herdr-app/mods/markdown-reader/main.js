import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Editor, EditorState, TextView } from "gpui-base";
import { theme, props, focused, panes, spaces, home, readTextFile, exec, run, closeOverlay, shared, setShared } from "herdr";
import { indexMarkdown, listFolder } from "./files.js";
import { clean, resolvePath, rankFiles, isMarkdown } from "./search.js";

const MAX_BYTES = 1024 * 1024;
const MERMAID_SCRIPT = () => clean(home()) + "/.config/herdr-app/mods/markdown-reader/render_mermaid.mjs";
const MERMAID_CACHE_REL = "mods/markdown-reader/cache";
const MERMAID_CACHE = () => clean(home()) + "/.config/herdr-app/" + MERMAID_CACHE_REL;

function hashCode(str) {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

function splitMermaid(markdown) {
  const re = /```mermaid[^\n]*\n([\s\S]*?)```/gi;
  const parts = [];
  let last = 0;
  let match;
  let idx = 0;
  while ((match = re.exec(markdown)) !== null) {
    if (match.index > last) {
      const before = markdown.slice(last, match.index);
      if (before.trim()) parts.push({ type: "md", text: before, key: `md-${idx}` });
    }
    const code = match[1].trim();
    if (code) parts.push({ type: "mermaid", code, hash: hashCode(code), key: `mm-${idx}` });
    last = re.lastIndex;
    idx++;
  }
  if (last < markdown.length) {
    const rest = markdown.slice(last);
    if (rest.trim()) parts.push({ type: "md", text: rest, key: `md-${idx}` });
  }
  return parts;
}

function currentFolder() {
  const f = focused();
  const space = spaces().find(s => s.active);
  const terminal = panes().find(p => p.tab === f?.tab && p.terminal && p.cwd);
  return { cwd: f?.cwd || terminal?.cwd || space?.folder || home(), on: space?.machine || null };
}

function parentFolder(path) {
  const trimmed = clean(path).replace(/\/+$/, "");
  if (!trimmed || trimmed === "/") return "/";
  const idx = trimmed.lastIndexOf("/");
  if (idx <= 0) return trimmed.includes(":") ? trimmed.slice(0, trimmed.indexOf(":") + 1) + "/" : "/";
  return trimmed.slice(0, idx);
}

function shortPath(path, base) {
  if (!path) return "";
  const normPath = clean(path);
  const normBase = clean(base).replace(/\/+$/, "");
  if (normBase && normPath.startsWith(normBase + "/")) return normPath.slice(normBase.length + 1);
  return normPath;
}

const WELCOME = `# Markdown Reader

A calm reading space beside your terminal.

Type in the bar above to search nearby Markdown files, type a folder path ending with \`/\` to browse it, or paste a full file path and press **Enter**.

## Tips

- Adjust text size with **A−** and **A+**.
- Switch between **Preview** and **Raw** in the top bar.
- Open Markdown files straight from the **Files** tab with **Preview** or **Raw**.
- Open files automatically refresh every **5 seconds**.
`;

export default class MarkdownReader extends View {
  init(_props, cx) {
    const p = props() || {};
    const context = currentFolder();
    this.base = clean(p.cwd || context.cwd);
    this.on = p.on ?? context.on ?? null;
    this.overlay = p.overlay || null;

    this.content = WELCOME;
    this.rawCode = null;
    this.loadedFile = null;
    this.viewMode = "preview";
    this.error = null;
    this.searchError = null;
    this.loading = false;
    this.indexing = false;
    this.fontSize = 14;
    this.index = [];
    this.limited = false;
    this.results = [];
    this.showResults = false;
    this.selected = 0;
    this.lastDocReq = 0;
    this.mermaid = new Map();
    this.mermaidCode = new Set();

    this.input = InputState.new({
      placeholder: "Search Markdown files or enter a path…",
      value: p.file ? clean(p.file) : (p.query || ""),
    });
    this.input.on("change", (_e, cx2) => this.onQueryChange(cx2));
    this.input.on("submit", (_e, cx2) => this.onSubmit(cx2));

    this.reindex(cx);
    if (p.file) this.loadFile(p.file, cx);

    cx.timer.every(500, cx2 => this.checkSharedRequest(cx2));
    cx.timer.every(5000, cx2 => {
      if (this.loadedFile && !this.loading) this.loadFile(this.loadedFile, cx2, { silent: true });
    });
  }

  checkSharedRequest(cx) {
    const req = shared("t3.docRequest");
    if (!req || !req.file || req.ts === this.lastDocReq) return;
    this.lastDocReq = req.ts;
    if (req.cwd) this.base = clean(req.cwd);
    if ("on" in req) this.on = req.on ?? null;
    this.viewMode = req.mode === "raw" ? "raw" : "preview";
    this.input.set_value(shortPath(req.file, this.base));
    this.showResults = false;
    this.loadFile(req.file, cx);
  }

  syncRawEditor() {
    this.rawCode?.release();
    this.rawCode = null;
    if (this.viewMode !== "raw" || !this.loadedFile) return;
    const t = theme();
    this.rawCode = EditorState.new({
      language: "markdown",
      readonly: true,
      value: this.content || "",
      syntax: {
        keyword: t.ansi5,
        string: t.ansi2,
        comment: t.dim,
        function: t.ansi4,
        type: t.ansi3,
        number: t.ansi1,
        constant: t.ansi6,
      },
    });
  }

  setMode(mode, cx) {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    this.syncRawEditor();
    cx.notify();
  }

  useTerminalFolder(cx) {
    const context = currentFolder();
    this.base = clean(context.cwd);
    this.on = context.on ?? null;
    this.reindex(cx);
    cx.notify();
  }

  reindex(cx) {
    const root = this.base;
    const on = this.on;
    this.indexing = true;
    this.searchError = null;
    cx.spawn(async cx2 => {
      try {
        const res = await indexMarkdown(root, on);
        if (this.base !== root || this.on !== on) return;
        this.index = res.files || [];
        this.limited = Boolean(res.limited);
        this.searchError = null;
        if (this.showResults) this.updateResults(this.input.value(), cx2);
      } catch (e) {
        if (this.base !== root || this.on !== on) return;
        this.index = [];
        this.limited = false;
        this.searchError = String(e?.message || e);
      } finally {
        if (this.base === root && this.on === on) {
          this.indexing = false;
          cx2.notify();
        }
      }
    });
  }

  onQueryChange(cx) {
    const value = this.input.value();
    const trimmed = clean(value);
    if (!trimmed) {
      this.results = [];
      this.showResults = false;
      this.selected = 0;
      cx.notify();
      return;
    }
    this.showResults = true;
    this.updateResults(value, cx);
  }

  updateResults(value, cx) {
    const trimmed = clean(value);
    if (!trimmed) {
      this.results = [];
      this.showResults = false;
      cx.notify();
      return;
    }
    if (trimmed.endsWith("/")) {
      const dir = resolvePath(trimmed, this.base, home());
      this.searchError = null;
      cx.spawn(async cx2 => {
        try {
          const entries = await listFolder(dir, this.on);
          if (clean(this.input.value()) !== trimmed) return;
          const sorted = entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.path.localeCompare(b.path));
          this.results = sorted.slice(0, 20).map(e => ({
            path: dir.replace(/\/+$/, "") + "/" + e.path,
            label: e.path + (e.dir ? "/" : ""),
            dir: e.dir,
          }));
          this.selected = 0;
        } catch (e) {
          if (clean(this.input.value()) !== trimmed) return;
          this.results = [];
          this.searchError = String(e?.message || e);
        } finally {
          cx2.notify();
        }
      });
      return;
    }
    const ranked = rankFiles(this.index, trimmed, 12);
    this.results = ranked.map(item => ({
      path: resolvePath(item.path, this.base, home()),
      label: item.path,
      dir: false,
    }));
    this.selected = 0;
    cx.notify();
  }

  onSubmit(cx) {
    const raw = clean(this.input.value());
    if (!raw) return;
    if (this.showResults && this.results.length > 0 && this.results[this.selected]) {
      const item = this.results[this.selected];
      this.pickResult(item, cx);
      return;
    }
    if (raw.endsWith("/")) {
      this.showResults = true;
      this.updateResults(raw, cx);
      return;
    }
    const target = resolvePath(raw, this.base, home());
    this.showResults = false;
    this.loadFile(target, cx);
  }

  pickResult(item, cx) {
    if (item.dir) {
      const next = item.path.replace(/\/+$/, "") + "/";
      this.input.set_value(next);
      this.showResults = true;
      this.updateResults(next, cx);
      return;
    }
    this.showResults = false;
    this.input.set_value(shortPath(item.path, this.base));
    this.loadFile(item.path, cx);
  }

  loadFile(path, cx, { silent = false } = {}) {
    const absPath = resolvePath(path, this.base, home());
    const on = this.on;
    if (!silent) {
      this.loading = true;
      this.error = null;
      cx.notify();
    }
    cx.spawn(async cx2 => {
      try {
        const text = await readTextFile(absPath, { on });
        if (text === null) {
          if (!silent) this.error = "File not found: " + absPath;
          return;
        }
        if (text.length > MAX_BYTES) {
          if (!silent) this.error = "File is larger than 1 MiB limit.";
          return;
        }
        if (text.includes("\0")) {
          if (!silent) this.error = "Binary file cannot be rendered as Markdown.";
          return;
        }
        const changed = this.loadedFile !== absPath || this.content !== text;
        this.content = text;
        this.loadedFile = absPath;
        this.error = null;
        if (changed && this.viewMode === "raw") this.syncRawEditor();
        if (changed) this.scheduleMermaid(text, cx2);
      } catch (e) {
        if (!silent) this.error = "Cannot read file: " + String(e?.message || e);
      } finally {
        this.loading = false;
        cx2.notify();
      }
    });
  }

  scheduleMermaid(markdown, cx) {
    const parts = splitMermaid(markdown || "");
    for (const part of parts) {
      if (part.type !== "mermaid") continue;
      if (this.mermaid.has(part.hash)) continue;
      const fileName = `chart-${part.hash}.png`;
      const outPath = `${MERMAID_CACHE()}/${fileName}`;
      const relPath = `${MERMAID_CACHE_REL}/${fileName}`;
      this.mermaid.set(part.hash, { status: "loading", path: outPath, relPath, error: null });
      cx.spawn(async cx2 => {
        try {
          const script = 'mkdir -p "$2" && if [ ! -s "$3" ]; then tmp=$(mktemp) && printf "%s" "$4" > "$tmp" && node "$1" "$tmp" "$3"; rc=$?; rm -f "$tmp"; [ $rc -ne 0 ] && exit $rc; fi && python3 -c \'import struct,sys; d=open(sys.argv[1],"rb").read(24); w,h=struct.unpack(">II",d[16:24]); print(w,h)\' "$3"';
          const r = await exec("sh", ["-c", script, "sh", MERMAID_SCRIPT(), MERMAID_CACHE(), outPath, part.code], { timeout: 30000 });
          if (r.code === 0) {
            const nums = (r.stdout || "").trim().split(/\s+/).map(Number);
            const w = nums[0] > 0 ? nums[0] : 0;
            const h = nums[1] > 0 ? nums[1] : 0;
            this.mermaid.set(part.hash, { status: "ready", path: outPath, relPath, w, h, error: null });
          } else {
            this.mermaid.set(part.hash, { status: "error", path: outPath, relPath, error: (r.stderr || r.stdout || "Render failed").trim().slice(0, 240) });
          }
        } catch (e) {
          this.mermaid.set(part.hash, { status: "error", path: outPath, relPath, error: String(e?.message || e).slice(0, 240) });
        } finally {
          cx2.notify();
        }
      });
    }
  }

  hasMermaid() {
    return /```mermaid\b/i.test(this.content || "");
  }

  renderMermaidBlock(part, t, cx) {
    const state = this.mermaid.get(part.hash);
    if (!state) this.scheduleMermaid(this.content || "", cx);
    const showCode = this.mermaidCode.has(part.hash);
    const ready = state?.status === "ready";
    return v_flex()
      .my(10)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.surface ?? t.chrome)
      .overflow_hidden()
      .child(
        h_flex()
          .h(28)
          .px(10)
          .gap(6)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .bg(t.chrome ?? t.background)
          .child(div().flex_1().text_size(11).text_color(t.dim).child(
            state?.status === "loading" ? "Mermaid · rendering…" :
            state?.status === "error" ? "Mermaid · render error" :
            "Mermaid diagram"
          ))
          .when(ready, el => el.child(this.btn(`mm-open-${part.hash}`, "Open PNG", t, () => {
            exec("xdg-open", [state.path], { timeout: 5000 });
          })))
          .child(this.btn(`mm-toggle-${part.hash}`, showCode ? "Chart" : "Code", t, cx2 => {
            if (this.mermaidCode.has(part.hash)) this.mermaidCode.delete(part.hash);
            else this.mermaidCode.add(part.hash);
            cx2.notify();
          }))
      )
      .when(showCode || state?.status === "error", el =>
        el.child(
          v_flex()
            .p(12)
            .gap(6)
            .when(state?.status === "error" && Boolean(state.error), box =>
              box.child(div().text_size(11).text_color(t.blocked).child(state.error))
            )
            .child(
              TextView.markdown(`mm-code-${part.hash}`, "```mermaid\n" + part.code + "\n```")
                .w_full()
                .text_size(Math.max(11, this.fontSize - 1))
                .text_color(t.foreground)
                .selectable(true)
                .scrollable(false)
            )
        )
      )
      .when(!showCode && state?.status === "loading", el =>
        el.child(div().p(16).text_size(12).text_color(t.dim).child("Rendering Mermaid chart…"))
      )
      .when(!showCode && ready, el => {
        const availW = Math.max(240, (this.viewWidth || 680) - 62);
        const h = state.w > 0 && state.h > 0 ? Math.max(120, Math.round(availW * (state.h / state.w))) : 360;
        return el.child(
          v_flex()
            .w_full()
            .items_center()
            .p(8)
            .child(image(state.relPath).w(availW).h(h))
        );
      });
  }

  btn(id, label, t, onClick, active = false) {
    return h_flex()
      .id(id)
      .h(26)
      .px(8)
      .flex_none()
      .items_center()
      .rounded(5)
      .cursor_pointer()
      .text_size(11.5)
      .text_color(active ? t.foreground : t.muted)
      .when(active, el => el.bg(t.selected ?? t.surface))
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx2) => onClick(cx2))
      .child(label);
  }

  render(cx) {
    const t = theme();
    const docText = this.content || "*This file is empty.*";
    const fileLabel = this.loadedFile ? shortPath(this.loadedFile, this.base) : "Welcome";
    const words = docText.trim() ? docText.trim().split(/\s+/).length : 0;
    const mins = Math.max(1, Math.ceil(words / 220));
    const showMermaidNote = this.viewMode === "preview" && this.hasMermaid();

    return v_flex()
      .id("markdown-reader")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      // Top search & controls bar
      .child(
        v_flex()
          .flex_none()
          .px(10)
          .py(8)
          .gap(6)
          .border_b(1)
          .border_color(t.border)
          .bg(t.chrome ?? t.background)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                Input.new(this.input)
                  .flex_1()
                  .min_w(0)
                  .h(30)
                  .px(9)
                  .rounded(6)
                  .border_1()
                  .border_color(t.border)
                  .text_size(12.5)
              )
              .child(
                h_flex()
                  .flex_none()
                  .p(2)
                  .gap(2)
                  .rounded(6)
                  .border_1()
                  .border_color(t.border)
                  .bg(t.background)
                  .child(this.btn("md-mode-preview", "Preview", t, cx2 => this.setMode("preview", cx2), this.viewMode === "preview"))
                  .child(this.btn("md-mode-raw", "Raw", t, cx2 => this.setMode("raw", cx2), this.viewMode === "raw"))
              )
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .text_size(11)
              .text_color(t.dim)
              .child(div().flex_1().min_w(0).truncate().child(this.error ? this.error : `${this.base}`))
              .child(this.btn("md-font-dec", "A−", t, cx2 => { this.fontSize = Math.max(11, this.fontSize - 1); cx2.notify(); }))
              .child(this.btn("md-font-inc", "A+", t, cx2 => { this.fontSize = Math.min(24, this.fontSize + 1); cx2.notify(); }))
              .child(this.btn("md-refresh", "Refresh", t, cx2 => {
                this.reindex(cx2);
                if (this.loadedFile) this.loadFile(this.loadedFile, cx2);
              }))
              .child(this.btn("md-cwd", "Folder", t, cx2 => this.useTerminalFolder(cx2)))
              .when(Boolean(this.overlay), el =>
                el.child(this.btn("md-close", "Close", t, () => closeOverlay(this.overlay)))
              )
          )
          .when(this.showResults, el =>
            el.child(
              v_flex()
                .max_h(220)
                .overflow_y_scrollbar()
                .rounded(6)
                .border_1()
                .border_color(t.border)
                .bg(t.background)
                .p(4)
                .gap(2)
                .when(Boolean(this.searchError), box =>
                  box.child(div().px(8).py(5).text_size(11.5).text_color(t.blocked).child(this.searchError))
                )
                .when(!this.searchError && this.results.length === 0, box =>
                  box.child(div().px(8).py(5).text_size(11.5).text_color(t.dim).child(this.indexing ? "Indexing Markdown files…" : "No matching Markdown files"))
                )
                .children(
                  this.results.map((item, i) =>
                    h_flex()
                      .id(`md-res-${i}`)
                      .h(26)
                      .px(8)
                      .gap(6)
                      .items_center()
                      .rounded(5)
                      .cursor_pointer()
                      .when(i === this.selected, el => el.bg(t.selected ?? t.hover))
                      .hover(s => s.bg(t.hover))
                      .on_click((_e, cx2) => this.pickResult(item, cx2))
                      .child(
                        svg(item.dir ? "mods/files/folder.svg" : "mods/files/file.svg")
                          .size(13)
                          .flex_none()
                          .text_color(t.muted)
                      )
                      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(item.label))
                  )
                )
            )
          )
      )
      // Body
      .when(Boolean(this.error), el =>
        el.child(
          v_flex()
            .flex_1()
            .p(16)
            .gap(6)
            .child(div().text_size(13).font_semibold().text_color(t.blocked).child("Unable to open file"))
            .child(div().text_size(12).text_color(t.muted).child(this.error))
        )
      )
      .when(!this.error && this.viewMode === "raw", el =>
        el.child(
          this.rawCode
            ? Editor.new(this.rawCode).flex_1().min_h(0)
            : v_flex().flex_1().min_h(0).p(16).overflow_y_scrollbar().child(div().text_size(this.fontSize).text_color(t.foreground).child(docText))
        )
      )
      .when(!this.error && this.viewMode === "preview", el =>
        el.child(
          v_flex()
            .id("reader-content")
            .flex_1()
            .min_h(0)
            .px(22)
            .py(16)
            .overflow_y_scrollbar()
            .on_size_change(({ width }, cx2) => {
              const w = Math.round(width);
              if (w > 0 && Math.abs(w - (this.viewWidth || 0)) > 2) {
                this.viewWidth = w;
                cx2.notify();
              }
            })
            .children(
              splitMermaid(docText).map((part, idx) =>
                part.type === "mermaid"
                  ? this.renderMermaidBlock(part, t, cx)
                  : TextView.markdown("reader-document-" + (this.loadedFile || "welcome") + "-" + idx, part.text)
                      .w_full()
                      .text_size(this.fontSize)
                      .text_color(t.foreground)
                      .selectable(true)
                      .scrollable(false)
              )
            )
        )
      )
      // Footer
      .child(
        h_flex()
          .flex_none()
          .h(26)
          .px(12)
          .gap(10)
          .items_center()
          .border_t(1)
          .border_color(t.border)
          .bg(t.chrome ?? t.background)
          .text_size(10.5)
          .text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child(fileLabel))
          .child(div().flex_none().child(`${this.index.length}${this.limited ? "+" : ""} docs`))
          .child(div().flex_none().child(`${mins} min read`))
      );
  }
}
