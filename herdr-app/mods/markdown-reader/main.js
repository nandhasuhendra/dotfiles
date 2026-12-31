import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Editor, EditorState, TextView } from "gpui-base";
import { theme, props, focused, panes, spaces, home, appHome, window, readTextFile, writeTextFile, exec, run, openOverlay, closeOverlay, shared, setShared, settings } from "herdr";
import { indexMarkdown, listFolder } from "./files.js";
import { clean, resolvePath, rankFiles, isMarkdown } from "./search.js";

const MAX_BYTES = 1024 * 1024;
// Standard A4 paper width at 96 DPI (210mm ≈ 794px). All preview content
// (prose, tables, images, and Mermaid diagrams) stays aligned to this page
// width like Word/Google Docs, with per-block zoom controls for wide media.
const A4_WIDTH = 794;
const PAGE_WIDTHS = [
  { id: "a4", label: "A4", hint: "794px", width: 794 },
  { id: "a3", label: "A3", hint: "1123px", width: 1123 },
  { id: "letter", label: "Letter", hint: "816px", width: 816 },
  { id: "narrow", label: "Narrow", hint: "620px", width: 620 },
  { id: "full", label: "Full", hint: "Panel width", width: null },
];
const pageWidthSpec = (id) => PAGE_WIDTHS.find((p) => p.id === id) || PAGE_WIDTHS[0];
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.5;
const ZOOM_STEP = 0.25;
const clampZoom = (z) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(z * 100) / 100));
const MERMAID_SCRIPT = () => clean(appHome()) + "/mods/markdown-reader/render_mermaid.mjs";
const MERMAID_CACHE_REL = "data/markdown-reader/cache";
const MERMAID_CACHE = () => clean(appHome()) + "/" + MERMAID_CACHE_REL;
const psQuote = (text) => "'" + String(text ?? "").replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&") + "'";

// Open a URL or file with the OS default application. On Windows the path is
// passed as a quoted PowerShell literal instead of through `cmd /c start`.
function openExternal(target) {
  const plat = window()?.platform;
  const p = plat === "macos"
    ? exec("open", [target], { timeout: 5000 })
    : plat === "windows"
    ? exec("powershell", ["-NoProfile", "-Command", "Start-Process " + psQuote(target)], { timeout: 8000 })
    : exec("xdg-open", [target], { timeout: 5000 });
  p.catch(() => {});
}

// Locate Node.js once; a macOS GUI launch may not include Homebrew's folder in
// PATH, and nvm/Volta installs live outside the default PATH too.
let nodeProbe = null;
function nodeCommand() {
  if (!nodeProbe) {
    nodeProbe = (async () => {
      const h = clean(home());
      const candidates = window()?.platform === "windows"
        ? ["node"]
        : ["node", "/opt/homebrew/bin/node", "/usr/local/bin/node", h + "/.volta/bin/node", h + "/.local/bin/node"];
      for (const cmd of candidates) {
        try {
          const r = await exec(cmd, ["-e", "console.log(process.versions.node.split('.')[0])"], { timeout: 5000 });
          if (r.code === 0 && Number(String(r.stdout ?? "").trim()) >= 18) return cmd;
        } catch { /* try the next path */ }
      }
      return "node";
    })();
  }
  return nodeProbe;
}

function docPalette(mode) {
  const t = theme();
  if (mode === "light") {
    return {
      isLight: true,
      background: "#eff1f5",
      chrome: "#e6e9ef",
      surface: "#dce0e8",
      border: "#ccd0da",
      foreground: "#4c4f69",
      muted: "#6c6f85",
      dim: "#7c7f93",
      selected: "#bcc0cc",
      hover: "#e6e9ef",
      blocked: "#d20f39",
      ansi1: "#fe640b",
      ansi2: "#40a02b",
      ansi3: "#df8e1d",
      ansi4: "#1e66f5",
      ansi5: "#8839ef",
      ansi6: "#04a5e5",
    };
  }
  return {
    isLight: false,
    background: t.background,
    chrome: t.chrome ?? t.background,
    surface: t.surface ?? t.chrome ?? t.background,
    border: t.border,
    foreground: t.foreground,
    muted: t.muted,
    dim: t.dim,
    selected: t.selected ?? t.surface,
    hover: t.hover,
    blocked: t.blocked,
    ansi1: t.ansi1,
    ansi2: t.ansi2,
    ansi3: t.ansi3,
    ansi4: t.ansi4,
    ansi5: t.ansi5,
    ansi6: t.ansi6,
  };
}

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

function cleanInline(s) {
  return String(s || "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1");
}

function parseTableRow(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map(c => c.trim());
}

function isTableSep(line) {
  return /^\s*\|?[\s:-]+\|[\s|:-]+\s*$/.test(line);
}

function selectableText(id, text, size, color) {
  return TextView.markdown(id, String(text ?? ""))
    .w_full()
    .text_size(size)
    .text_color(color)
    .selectable(true)
    .scrollable(false);
}

// In Light mode convert inline code backticks to bold so GPUI's global dark
// theme never paints dark rectangles behind inline code. Dark mode keeps them.
function formatInline(text, doc) {
  const s = String(text ?? "");
  return doc?.isLight ? s.replace(/`([^`]+)`/g, "**$1**") : s;
}

function renderInline(text, doc, size, keyPrefix) {
  return selectableText(keyPrefix, formatInline(text, doc), size, doc.foreground);
}

function zoomBar(id, label, zoom, doc, onZoom) {
  const pct = `${Math.round(zoom * 100)}%`;
  const ctrl = (cid, text, tip, onClick) =>
    h_flex()
      .id(cid)
      .h(20)
      .px(6)
      .flex_none()
      .items_center()
      .rounded(4)
      .cursor_pointer()
      .text_size(10.5)
      .text_color(doc.muted)
      .tooltip(tip)
      .hover(s => s.bg(doc.hover).text_color(doc.foreground))
      .on_click((_e, cx2) => onClick(cx2))
      .child(text);
  return h_flex()
    .h(26)
    .px(8)
    .gap(4)
    .items_center()
    .border_b(1)
    .border_color(doc.border)
    .bg(doc.chrome)
    .child(div().flex_1().text_size(10.5).text_color(doc.dim).child(label))
    .child(ctrl(`${id}-out`, "−", "Zoom out", cx2 => onZoom(clampZoom(zoom - ZOOM_STEP), cx2)))
    .child(ctrl(`${id}-reset`, pct, "Reset zoom to 100%", cx2 => onZoom(1, cx2)))
    .child(ctrl(`${id}-in`, "+", "Zoom in", cx2 => onZoom(clampZoom(zoom + ZOOM_STEP), cx2)));
}

function renderMarkdown(markdown, doc, fontSize, keyPrefix, mediaOpts = {}) {
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  const getZoom = mediaOpts.getZoom || (() => 1);
  const setZoom = mediaOpts.setZoom || (() => {});
  const pageW = Math.max(240, mediaOpts.pageWidth || A4_WIDTH);
  const blocks = [];
  let i = 0;
  let k = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) { i++; continue; }

    // Fenced code block
    const fence = line.match(/^\s*```([^\s]*)/);
    if (fence) {
      const lang = fence[1] || "code";
      const codeLines = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        v_flex()
          .my(6)
          .w_full()
          .rounded(7)
          .border_1()
          .border_color(doc.border)
          .bg(doc.chrome)
          .overflow_hidden()
          .when(Boolean(lang && lang !== "code"), el =>
            el.child(
              div()
                .px(10)
                .py(4)
                .border_b(1)
                .border_color(doc.border)
                .bg(doc.surface)
                .text_size(10.5)
                .text_color(doc.muted)
                .child(lang)
            )
          )
          .child(
            div()
              .p(10)
              .child(selectableText(`${keyPrefix}-code-${k}`, codeLines.join("  \n"), Math.max(11, fontSize - 1), doc.foreground))
          )
      );
      k++;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      blocks.push(div().w_full().h(1).my(10).bg(doc.border));
      i++;
      continue;
    }

    // Heading
    const hMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (hMatch) {
      const lvl = hMatch[1].length;
      const text = cleanInline(hMatch[2]);
      const sz = lvl === 1 ? fontSize + 10 : lvl === 2 ? fontSize + 6 : lvl === 3 ? fontSize + 3 : fontSize + 1;
      blocks.push(
        v_flex()
          .w_full()
          .mt(lvl <= 2 ? 14 : 10)
          .mb(4)
          .when(lvl <= 2, el => el.pb(4).border_b(1).border_color(doc.border))
          .child(selectableText(`${keyPrefix}-h-${k}`, `**${text}**`, sz, doc.foreground))
      );
      i++;
      k++;
      continue;
    }

    // Table (A4 page width by default, zoomable with horizontal scroll)
    if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const header = parseTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(parseTableRow(lines[i]));
        i++;
      }
      const tblId = `${keyPrefix}-tbl-${k}`;
      const zoom = getZoom(tblId);
      const cellSize = Math.max(10, Math.round((fontSize - 1) * Math.min(1.5, Math.max(0.7, zoom)) * 10) / 10);
      const inner = v_flex()
        .when(zoom === 1, el => el.w_full())
        .when(zoom !== 1, el => el.w(Math.max(240, Math.round((pageW - 2) * zoom))))
        .child(
          h_flex()
            .w_full()
            .bg(doc.surface)
            .border_b(1)
            .border_color(doc.border)
            .children(
              header.map((cell, ci) =>
                div()
                  .flex_1()
                  .min_w(0)
                  .px(10)
                  .py(7)
                  .child(selectableText(`${keyPrefix}-th-${k}-${ci}`, `**${cleanInline(cell)}**`, cellSize, doc.foreground))
              )
            )
        )
        .children(
          rows.map((row, ri) =>
            h_flex()
              .w_full()
              .bg(ri % 2 === 1 ? doc.chrome : doc.background)
              .when(ri < rows.length - 1, el => el.border_b(1).border_color(doc.border))
              .children(
                header.map((_, ci) =>
                  div()
                    .flex_1()
                    .min_w(0)
                    .px(10)
                    .py(7)
                    .child(selectableText(`${keyPrefix}-td-${k}-${ri}-${ci}`, formatInline(row[ci] ?? "", doc), cellSize, doc.foreground))
                )
              )
          )
        );
      blocks.push(
        v_flex()
          .my(8)
          .w_full()
          .rounded(7)
          .border_1()
          .border_color(doc.border)
          .overflow_hidden()
          .child(zoomBar(tblId, "Table", zoom, doc, (z, cx2) => setZoom(tblId, z, cx2)))
          .child(div().w_full().overflow_x_scroll().child(inner))
      );
      k++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push(
        h_flex()
          .my(6)
          .w_full()
          .pl(12)
          .pr(10)
          .py(8)
          .rounded(4)
          .bg(doc.chrome)
          .border_l(3)
          .border_color(doc.ansi5)
          .child(div().flex_1().min_w(0).child(selectableText(`${keyPrefix}-q-${k}`, formatInline(qLines.join(" "), doc), fontSize, doc.muted)))
      );
      k++;
      continue;
    }

    // Task list item (- [ ] / - [x])
    const taskMatch = line.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (taskMatch) {
      const indent = Math.min(4, Math.floor(taskMatch[1].length / 2)) * 16;
      const checked = taskMatch[2].toLowerCase() === "x";
      const text = taskMatch[3];
      blocks.push(
        h_flex()
          .w_full()
          .pl(8 + indent)
          .py(2.5)
          .gap(8)
          .items_start()
          .child(
            h_flex()
              .mt(Math.max(1, Math.round((fontSize - 11) / 2)))
              .size(14)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(3.5)
              .border_1()
              .border_color(checked ? doc.ansi2 : doc.border)
              .bg(checked ? doc.ansi2 : doc.background)
              .when(checked, el => el.child(div().text_size(9.5).font_bold().text_color("#eff1f5").child("✓")))
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .child(selectableText(`${keyPrefix}-task-${k}`, formatInline(text, doc), fontSize, checked ? doc.muted : doc.foreground))
          )
      );
      i++;
      k++;
      continue;
    }

    // List item (unordered / ordered)
    const ulMatch = line.match(/^(\s*)[-*+]\s+(.*)$/);
    const olMatch = line.match(/^(\s*)(\d+\.)\s+(.*)$/);
    if (ulMatch || olMatch) {
      const indent = Math.min(4, Math.floor(((ulMatch ? ulMatch[1] : olMatch[1]).length) / 2)) * 16;
      const marker = ulMatch ? "•" : olMatch[2];
      const text = ulMatch ? ulMatch[2] : olMatch[3];
      blocks.push(
        h_flex()
          .w_full()
          .pl(8 + indent)
          .py(2)
          .gap(8)
          .items_start()
          .child(div().flex_none().text_size(fontSize).text_color(doc.muted).child(marker))
          .child(div().flex_1().min_w(0).child(renderInline(text, doc, fontSize, `${keyPrefix}-li-${k}`)))
      );
      i++;
      k++;
      continue;
    }

    // Paragraph (images fit A4 page width by default, with zoom controls)
    const pLines = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(```|#{1,6}\s|>\s?|[-*+]\s|\d+\.\s|([-*_])\s*\2\s*\2)/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]))
    ) {
      pLines.push(lines[i]);
      i++;
    }
    const pText = pLines.join(" ");
    const hasImage = /!\[[^\]]*\]\([^)]+\)/.test(pText);
    if (hasImage) {
      const imgId = `${keyPrefix}-img-${k}`;
      const zoom = getZoom(imgId);
      const inner = div()
        .p(8)
        .when(zoom === 1, el => el.w_full())
        .when(zoom !== 1, el => el.w(Math.max(180, Math.round((pageW - 18) * zoom))))
        .child(renderInline(pText, doc, fontSize, `${keyPrefix}-p-${k}`));
      blocks.push(
        v_flex()
          .my(8)
          .w_full()
          .rounded(7)
          .border_1()
          .border_color(doc.border)
          .overflow_hidden()
          .child(zoomBar(imgId, "Image", zoom, doc, (z, cx2) => setZoom(imgId, z, cx2)))
          .child(div().w_full().overflow_x_scroll().child(inner))
      );
    } else {
      blocks.push(
        div()
          .my(4)
          .w_full()
          .child(renderInline(pText, doc, fontSize, `${keyPrefix}-p-${k}`))
      );
    }
    k++;
  }

  return v_flex().w_full().gap(2).children(blocks);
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
    if (p.menu === "page-size") {
      this.menu = "page-size";
      this.overlay = p.overlay || null;
      this.menuFocus = cx.focus_handle();
      this.menuFocus.focus();
      return;
    }
    const context = currentFolder();
    this.base = clean(p.cwd || context.cwd);
    this.on = p.on ?? context.on ?? null;
    this.overlay = p.overlay || null;

    this.content = WELCOME;
    this.rawCode = null;
    this.loadedFile = null;
    this.viewMode = "preview";
    this.docTheme = shared("meherdr.docTheme") === "light" ? "light" : "dark";
    this.pageSize = pageWidthSpec(shared("meherdr.docWidth")).id;
    this.folderBrowsing = false;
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
    this.mediaZoom = new Map();
    this.cachedDocText = null;
    this.cachedParts = [];
    this.saving = false;
    this.saveMsg = null;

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
    const req = shared("meherdr.docRequest");
    if (!req || !req.file || req.ts === this.lastDocReq) return;
    this.lastDocReq = req.ts;
    if (req.cwd) this.base = clean(req.cwd);
    if ("on" in req) this.on = req.on ?? null;
    this.viewMode = req.mode === "raw" ? "raw" : "preview";
    this.input.set_value(shortPath(req.file, this.base));
    this.showResults = false;
    this.folderBrowsing = false;
    this.loadFile(req.file, cx);
  }

  syncRawEditor() {
    this.rawCode?.release();
    this.rawCode = null;
    if (this.viewMode !== "raw" || !this.loadedFile) return;
    const t = docPalette(this.docTheme);
    this.rawCode = EditorState.new({
      language: "markdown",
      readonly: false,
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
    this.rawCode.on("change", (_e, cx2) => {
      if (this.saveMsg === "Saved") this.saveMsg = null;
      cx2.notify();
    });
  }

  isDirty() {
    return Boolean(this.rawCode && this.loadedFile && this.rawCode.value() !== (this.content || ""));
  }

  saveDoc(cx) {
    if (!this.rawCode || !this.loadedFile || this.saving) return;
    if (this.on) { this.saveMsg = "Saving remote docs is not supported yet"; cx.notify(); return; }
    const next = this.rawCode.value();
    const expected = this.content;
    const target = this.loadedFile;
    this.saving = true;
    this.saveMsg = "Saving…";
    cx.notify();
    cx.spawn(async cx2 => {
      try {
        await writeTextFile(target, next, expected);
        this.content = next;
        this.saveMsg = "Saved";
        this.error = null;
        this.scheduleMermaid(next, cx2);
      } catch (e) {
        this.saveMsg = "Save failed: " + String(e?.message || e).slice(0, 120);
      } finally {
        this.saving = false;
        cx2.notify();
      }
    });
  }

  setMode(mode, cx) {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    this.syncRawEditor();
    cx.notify();
  }

  setDocTheme(mode, cx) {
    const next = mode === "light" ? "light" : "dark";
    if (this.docTheme === next) return;
    this.docTheme = next;
    setShared("meherdr.docTheme", next);
    this.syncRawEditor();
    if (this.content) this.scheduleMermaid(this.content, cx);
    cx.notify();
  }

  refreshAll(cx) {
    this.error = null;
    this.saveMsg = "Refreshing…";
    for (const [k, v] of this.mermaid.entries()) {
      if (v?.status === "error") this.mermaid.delete(k);
    }
    this.reindex(cx, { notifyDone: !this.loadedFile });
    if (this.loadedFile) {
      if (this.viewMode === "raw" && this.isDirty()) {
        this.saveMsg = "Index refreshed (unsaved edits kept)";
        cx.notify();
        return;
      }
      this.loadFile(this.loadedFile, cx, { force: true });
    } else {
      cx.notify();
    }
  }

  useTerminalFolder(cx) {
    const targetFile = this.loadedFile || null;
    const targetFolder = targetFile ? parentFolder(targetFile) : this.base;
    setShared("meherdr.filesRequest", {
      file: targetFile,
      folder: targetFolder,
      cwd: this.base,
      on: this.on ?? null,
      ts: Date.now(),
    });
    setShared("meherdr.panel", "files");
    run("layout.select", { stack: "panel-body", child: "files" });
    run("layout.show", { id: "panel" });
    cx.notify();
  }

  reindex(cx, { notifyDone = false } = {}) {
    const root = this.base;
    const on = this.on;
    this.indexing = true;
    this.searchError = null;
    cx.notify();
    cx.spawn(async cx2 => {
      try {
        const res = await indexMarkdown(root, on);
        if (this.base !== root || this.on !== on) return;
        this.index = res.files || [];
        this.limited = Boolean(res.limited);
        this.searchError = null;
        if (notifyDone) this.saveMsg = "Refreshed";
        if (this.showResults) this.updateResults(this.input.value(), cx2);
      } catch (e) {
        if (this.base !== root || this.on !== on) return;
        this.index = [];
        this.limited = false;
        this.searchError = String(e?.message || e);
        if (notifyDone) this.saveMsg = null;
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
    if (!trimmed.endsWith("/")) this.folderBrowsing = false;
    if (!trimmed) {
      this.results = [];
      this.showResults = false;
      this.folderBrowsing = false;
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
    this.folderBrowsing = false;
    this.input.set_value(shortPath(item.path, this.base));
    this.loadFile(item.path, cx);
  }

  loadFile(path, cx, { silent = false, force = false } = {}) {
    const absPath = resolvePath(path, this.base, home());
    const on = this.on;
    const prevLoading = this.loading;
    const prevError = this.error;
    let changed = false;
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
        changed = this.loadedFile !== absPath || this.content !== text;
        // Never clobber unsaved inline edits during background silent polls.
        if (silent && changed && this.viewMode === "raw" && this.isDirty()) return;
        this.content = text;
        this.loadedFile = absPath;
        this.error = null;
        if (force) this.saveMsg = "Refreshed";
        if (changed && this.viewMode === "raw") this.syncRawEditor();
        if (changed || force) this.scheduleMermaid(text, cx2);
      } catch (e) {
        if (!silent) this.error = "Cannot read file: " + String(e?.message || e);
      } finally {
        const wasLoading = this.loading;
        this.loading = false;
        // Avoid unconditional rerenders on 5s silent polls when nothing changed.
        if (!silent || changed || wasLoading !== prevLoading || this.error !== prevError) {
          cx2.notify();
        }
      }
    });
  }

  scheduleMermaid(markdown, cx) {
    const mode = this.docTheme === "light" ? "light" : "dark";
    const parts = splitMermaid(markdown || "");
    for (const part of parts) {
      if (part.type !== "mermaid") continue;
      const cacheKey = `${part.hash}:${mode}`;
      if (this.mermaid.has(cacheKey)) continue;
      const fileName = mode === "light" ? `chart-${part.hash}-light.png` : `chart-${part.hash}.png`;
      const outPath = `${MERMAID_CACHE()}/${fileName}`;
      const relPath = `${MERMAID_CACHE_REL}/${fileName}`;
      this.mermaid.set(cacheKey, { status: "loading", path: outPath, relPath, error: null });
      cx.spawn(async cx2 => {
        try {
          const node = await nodeCommand();
          const r = await exec(node, [MERMAID_SCRIPT(), "--out", outPath, "--mode", mode, "--code", part.code], { timeout: 30000 });
          if (r.code === 0) {
            const nums = (r.stdout || "").trim().split(/\s+/).map(Number);
            const w = nums[0] > 0 ? nums[0] : 0;
            const h = nums[1] > 0 ? nums[1] : 0;
            this.mermaid.set(cacheKey, { status: "ready", path: outPath, relPath, w, h, error: null });
          } else {
            this.mermaid.set(cacheKey, { status: "error", path: outPath, relPath, error: (r.stderr || r.stdout || "Render failed").trim().slice(0, 240) });
          }
        } catch (e) {
          this.mermaid.set(cacheKey, { status: "error", path: outPath, relPath, error: String(e?.message || e).slice(0, 240) });
        } finally {
          cx2.notify();
        }
      });
    }
  }

  hasMermaid() {
    return /```mermaid\b/i.test(this.content || "");
  }

  getMediaZoom(id) {
    return this.mediaZoom.get(id) ?? 1;
  }

  setMediaZoom(id, zoom, cx) {
    const next = clampZoom(zoom);
    if (next === 1) this.mediaZoom.delete(id);
    else this.mediaZoom.set(id, next);
    cx.notify();
  }

  setPageSize(id, cx) {
    const next = pageWidthSpec(id).id;
    if (this.pageSize !== next) {
      this.pageSize = next;
      setShared("meherdr.docWidth", next);
    }
    cx.notify();
  }

  openPageMenu(e) {
    const pos = e?.position;
    const local = e?.local_position;
    const zoom = settings().zoom || 1;
    // Anchor the floating popup 4px below the trigger button's bottom edge
    // so it never overlaps the button or neighboring toolbar icons.
    const at = (typeof pos?.x === "number" && typeof pos?.y === "number")
      ? {
          x: Math.max(8, Math.round(pos.x - (Number(local?.x) || 0))),
          y: Math.round(pos.y + Math.max(0, Math.round(26 * zoom) - (Number(local?.y) || 0)) + 4),
        }
      : "pointer";
    openOverlay({
      mod: "markdown-reader",
      kind: "popup",
      width: 176,
      height: PAGE_WIDTHS.length * 28 + 10,
      at,
      props: { menu: "page-size" },
    });
  }

  renderPageSizeMenu() {
    const ui = theme();
    const current = pageWidthSpec(shared("meherdr.docWidth")).id;
    const close = () => { if (this.overlay) closeOverlay(this.overlay); };
    return v_flex()
      .id("md-page-size-menu")
      .track_focus(this.menuFocus)
      .w_full()
      .p(5)
      .gap(2)
      .bg(ui.popover ?? ui.chrome ?? ui.background)
      .on_key_down((e, cx2) => {
        if (e.key === "escape") {
          cx2.stop_propagation();
          close();
        }
      })
      .children(
        PAGE_WIDTHS.map((pw) => {
          const active = current === pw.id;
          return h_flex()
            .id(`md-pw-${pw.id}`)
            .h(26)
            .px(8)
            .gap(8)
            .items_center()
            .rounded(5)
            .cursor_pointer()
            .when(active, item => item.bg(ui.selected ?? ui.hover))
            .hover(s => s.bg(ui.hover))
            .on_click(() => {
              setShared("meherdr.docWidth", pw.id);
              close();
            })
            .child(
              h_flex().size(12).flex_none().items_center().justify_center()
                .when(active, box => box.child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(ui.accent)))
            )
            .child(div().flex_1().text_size(12).text_color(active ? ui.foreground : ui.muted).child(pw.label))
            .child(div().flex_none().text_size(10.5).text_color(ui.dim).child(pw.hint));
        })
      );
  }

  pageWidth() {
    const avail = Math.max(240, (this.viewWidth || A4_WIDTH) - 44);
    const spec = pageWidthSpec(this.pageSize);
    return spec.width ? Math.min(avail, spec.width) : avail;
  }

  renderMermaidBlock(part, t, _cx) {
    const mode = this.docTheme === "light" ? "light" : "dark";
    const cacheKey = `${part.hash}:${mode}`;
    const state = this.mermaid.get(cacheKey);
    const showCode = this.mermaidCode.has(part.hash);
    const ready = state?.status === "ready";
    const zoomId = `mm-${part.hash}`;
    const zoom = this.getMediaZoom(zoomId);
    const pct = `${Math.round(zoom * 100)}%`;
    return v_flex()
      .my(10)
      .w_full()
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.surface ?? t.chrome)
      .overflow_hidden()
      .child(
        h_flex()
          .h(28)
          .px(10)
          .gap(4)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .bg(t.chrome ?? t.background)
          .child(div().flex_1().text_size(11).text_color(t.dim).child(
            state?.status === "loading" ? "Mermaid · rendering…" :
            state?.status === "error" ? "Mermaid · render error" :
            "Mermaid diagram"
          ))
          .when(ready && !showCode, el =>
            el
              .child(this.btn(`${zoomId}-out`, "−", t, cx2 => this.setMediaZoom(zoomId, zoom - ZOOM_STEP, cx2)))
              .child(this.btn(`${zoomId}-reset`, pct, t, cx2 => this.setMediaZoom(zoomId, 1, cx2)))
              .child(this.btn(`${zoomId}-in`, "+", t, cx2 => this.setMediaZoom(zoomId, zoom + ZOOM_STEP, cx2)))
          )
          .when(ready, el => el.child(this.btn(`mm-open-${part.hash}`, "Open PNG", t, () => openExternal(state.path))))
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
        const baseW = Math.max(200, this.pageWidth() - 18);
        const w = Math.max(120, Math.round(baseW * zoom));
        const h = state.w > 0 && state.h > 0 ? Math.max(80, Math.round(w * (state.h / state.w))) : Math.round(360 * zoom);
        return el.child(
          div()
            .w_full()
            .overflow_x_scroll()
            .child(
              v_flex()
                .when(zoom <= 1, box => box.w_full())
                .when(zoom > 1, box => box.w(w + 16))
                .items_center()
                .p(8)
                .child(image(state.relPath).w(w).h(h))
            )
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

  iconBtn(id, iconPath, tip, t, onClick, { active = false, spin = false, dirty = false } = {}) {
    const color = active ? t.foreground : t.muted;
    return h_flex()
      .id(id)
      .relative()
      .size(26)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .cursor_pointer()
      .tooltip(tip)
      .accessibility_label(tip)
      .text_color(color)
      .when(active, el => el.bg(t.selected ?? t.surface))
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx2) => onClick(cx2))
      .child(svg(iconPath).size(13.5).flex_none().text_color(color).when(spin, el => el.spin(900)))
      .when(dirty, el => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent)));
  }

  render(cx) {
    if (this.menu === "page-size") return this.renderPageSizeMenu();
    this.pageSize = pageWidthSpec(shared("meherdr.docWidth")).id;
    const ui = theme();
    const doc = docPalette(this.docTheme);
    const t = doc;
    const docText = this.content || "*This file is empty.*";
    if (this.cachedDocText !== docText) {
      this.cachedDocText = docText;
      this.cachedParts = splitMermaid(docText);
    }
    const parts = this.cachedParts;
    const fileLabel = this.loadedFile ? shortPath(this.loadedFile, this.base) : "Welcome";
    const words = docText.trim() ? docText.trim().split(/\s+/).length : 0;
    const mins = Math.max(1, Math.ceil(words / 220));
    const showMermaidNote = this.viewMode === "preview" && parts.some(p => p.type === "mermaid");

    return v_flex()
      .id("markdown-reader")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(doc.background)
      .text_color(doc.foreground)
      // Top search & controls bar (keeps host UI theme for consistency with tab bar)
      .child(
        v_flex()
          .flex_none()
          .px(10)
          .py(8)
          .gap(6)
          .border_b(1)
          .border_color(ui.border)
          .bg(ui.chrome ?? ui.background)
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
                  .border_color(ui.border)
                  .text_size(12.5)
              )
              .child(
                h_flex()
                  .flex_none()
                  .p(2)
                  .gap(2)
                  .rounded(6)
                  .border_1()
                  .border_color(ui.border)
                  .bg(ui.background)
                  .child(this.iconBtn("md-mode-preview", "mods/markdown-reader/eye.svg", "Preview", ui, cx2 => this.setMode("preview", cx2), { active: this.viewMode === "preview" }))
                  .child(this.iconBtn("md-mode-raw", "mods/workspace-chrome/square-pen.svg", this.isDirty() ? "Edit (unsaved changes)" : "Edit", ui, cx2 => this.setMode("raw", cx2), { active: this.viewMode === "raw", dirty: this.isDirty() }))
              )
              .when(this.viewMode === "raw" && Boolean(this.loadedFile) && !this.on, el =>
                el.child(this.btn("md-save", this.saving ? "Saving…" : (this.isDirty() ? "Save •" : "Save"), ui, cx2 => this.saveDoc(cx2), this.isDirty()))
              )
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .flex_wrap()
              .text_size(11)
              .text_color(ui.dim)
              .child(div().flex_1().min_w(80).truncate().child(this.error ? this.error : this.saveMsg ? this.saveMsg : `${this.base}`))
              .when(this.viewMode === "preview", el => {
                const cur = pageWidthSpec(this.pageSize);
                return el.child(
                  h_flex()
                    .id("md-page-size-trigger")
                    .h(26)
                    .px(8)
                    .flex_none()
                    .gap(5)
                    .items_center()
                    .rounded(6)
                    .border_1()
                    .border_color(ui.border)
                    .bg(ui.background)
                    .cursor_pointer()
                    .tooltip("Paper size")
                    .text_size(11.5)
                    .text_color(ui.foreground)
                    .hover(s => s.bg(ui.hover))
                    .on_click((e) => this.openPageMenu(e))
                    .child(div().child(cur.label))
                    .child(svg("mods/workspace-chrome/chevron-down.svg").size(12).flex_none().text_color(ui.muted))
                );
              })
              .child(
                h_flex()
                  .flex_none()
                  .p(2)
                  .gap(2)
                  .rounded(6)
                  .border_1()
                  .border_color(ui.border)
                  .bg(ui.background)
                  .child(this.iconBtn("md-theme-dark", "mods/markdown-reader/moon.svg", "Dark mode", ui, cx2 => this.setDocTheme("dark", cx2), { active: this.docTheme === "dark" }))
                  .child(this.iconBtn("md-theme-light", "mods/markdown-reader/sun.svg", "Light mode", ui, cx2 => this.setDocTheme("light", cx2), { active: this.docTheme === "light" }))
              )
              .child(this.btn("md-font-dec", "A−", ui, cx2 => { this.fontSize = Math.max(11, this.fontSize - 1); cx2.notify(); }))
              .child(this.btn("md-font-inc", "A+", ui, cx2 => { this.fontSize = Math.min(24, this.fontSize + 1); cx2.notify(); }))
              .child(this.iconBtn("md-refresh", "mods/meherdr-tools/refresh.svg", "Refresh", ui, cx2 => this.refreshAll(cx2), { spin: this.indexing || this.loading }))
              .child(this.iconBtn("md-cwd", "mods/workspace-chrome/folder.svg", "Open location in Files", ui, cx2 => this.useTerminalFolder(cx2)))
              .when(Boolean(this.overlay), el =>
                el.child(this.btn("md-close", "Close", ui, () => closeOverlay(this.overlay)))
              )
          )
          .when(this.showResults, el =>
            el.child(
              v_flex()
                .max_h(220)
                .overflow_y_scrollbar()
                .rounded(6)
                .border_1()
                .border_color(ui.border)
                .bg(ui.background)
                .p(4)
                .gap(2)
                .when(Boolean(this.searchError), box =>
                  box.child(div().px(8).py(5).text_size(11.5).text_color(ui.blocked).child(this.searchError))
                )
                .when(!this.searchError && this.results.length === 0, box =>
                  box.child(div().px(8).py(5).text_size(11.5).text_color(ui.dim).child(this.indexing ? "Indexing Markdown files…" : "No matching Markdown files"))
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
                      .when(i === this.selected, el => el.bg(ui.selected ?? ui.hover))
                      .hover(s => s.bg(ui.hover))
                      .on_click((_e, cx2) => this.pickResult(item, cx2))
                      .child(
                        svg(item.dir ? "mods/files/folder.svg" : "mods/files/file.svg")
                          .size(13)
                          .flex_none()
                          .text_color(ui.muted)
                      )
                      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(ui.foreground).child(item.label))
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
            ? div().flex_1().min_h(0).flex().flex_col()
                .on_key_down((e, cx2) => {
                  const mod = e.modifiers?.platform || e.modifiers?.control;
                  if (mod && String(e.key).toLowerCase() === "s") {
                    cx2.stop_propagation();
                    this.saveDoc(cx2);
                  }
                })
                .child(Editor.new(this.rawCode).flex_1().min_h(0))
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
            .items_center()
            .overflow_y_scrollbar()
            .on_size_change(({ width }, cx2) => {
              const zoom = settings().zoom || 1;
              const w = Math.round(width / zoom);
              if (w > 0 && Math.abs(w - (this.viewWidth || 0)) > 16) {
                this.viewWidth = w;
                // Only rerender when Mermaid images need the new container width.
                if (this.hasMermaid()) cx2.notify();
              }
            })
            .child(
              v_flex()
                .w_full()
                .when(Boolean(pageWidthSpec(this.pageSize).width), box => box.max_w(pageWidthSpec(this.pageSize).width))
                .min_w(0)
                .children(
                  parts.map((part, idx) =>
                    part.type === "mermaid"
                      ? this.renderMermaidBlock(part, doc, cx)
                      : renderMarkdown(
                          part.text,
                          doc,
                          this.fontSize,
                          `md-${this.loadedFile || "welcome"}-${this.docTheme}-${idx}`,
                          {
                            pageWidth: this.pageWidth(),
                            getZoom: (id) => this.getMediaZoom(id),
                            setZoom: (id, z, cx2) => this.setMediaZoom(id, z, cx2),
                          }
                        )
                  )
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
