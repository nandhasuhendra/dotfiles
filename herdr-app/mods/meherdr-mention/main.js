// Lightweight, standalone conversation-mention overlay for Meherdr.
// Lets you reference another running conversation inside the focused terminal
// using minimal tokens (pointer-only ref via `hc read`, or a compact cleaned tail).
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { spaces, panes, agents, focused, exec, run, props, closeOverlay, notify, theme, window, home, shared } from "herdr";

const psQuote = (text) => "'" + String(text ?? "").replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&") + "'";

function stripAnsi(s) {
  return String(s ?? "")
    .replace(/\x1B\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1B\][^\x07]*(\x07|\x1B\\)/g, "")
    .replace(/\r/g, "");
}

function shortenPath(p) {
  if (!p) return "";
  const h = home() || "";
  if (h && p.startsWith(h)) return "~" + p.slice(h.length);
  return p;
}

function cleanTail(raw, maxLines = 60, maxChars = 1800) {
  const lines = stripAnsi(raw)
    .split("\n")
    .map((l) => l.replace(/\s+$/g, ""))
    // Drop pure horizontal box-drawing divider lines that waste tokens
    .filter((l) => l.trim().length > 0 && !/^[─━═\-_\s]+$/.test(l));
  const tail = lines.slice(-maxLines);
  let text = tail.join("\n");
  if (text.length > maxChars) {
    text = "…(truncated)\n" + text.slice(text.length - maxChars);
  }
  return text.trim();
}

function buildRefText(target) {
  const label = [target.spaceName, target.title].filter(Boolean).join(" / ");
  const parts = [`[Context ref: ${label}`, `terminal: ${target.terminal}`];
  if (target.cwd) parts.push(`cwd: ${shortenPath(target.cwd)}`);
  return `${parts.join(" | ")}]\nRead only what you need via: \`hc read ${target.terminal} | tail -n 80\`\n`;
}

async function copyToClipboard(text) {
  const plat = window()?.platform;
  if (plat === "macos") {
    return exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", text], { timeout: 5000 });
  }
  if (plat === "windows") {
    return exec("powershell", ["-NoProfile", "-Command", "Set-Clipboard -Value " + psQuote(text)], { timeout: 8000 });
  }
  return exec("sh", ["-c", 'if command -v wl-copy >/dev/null 2>&1; then printf %s "$1" | wl-copy; elif command -v xclip >/dev/null 2>&1; then printf %s "$1" | xclip -selection clipboard; elif command -v xsel >/dev/null 2>&1; then printf %s "$1" | xsel --clipboard --input; else exit 1; fi', "sh", text], { timeout: 5000 });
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

function allTargets() {
  const allSpaces = spaces();
  const allPanes = panes();
  const allAgents = agents();
  const f = focused();
  const focusedTerm = f?.terminal ?? null;
  const titles = shared("meherdr.titles");

  const out = [];
  for (const space of allSpaces) {
    for (const tab of space.tabs ?? []) {
      const lead = allPanes.find((p) => p.tab === tab.id && p.program?.agent) ?? allPanes.find((p) => p.tab === tab.id);
      const term = lead?.terminal;
      if (!term || term === focusedTerm) continue;
      const ag = allAgents.find((a) => a.address === term || a.tab === tab.id);
      const prog = lead?.program?.name ?? ag?.program?.name ?? "Terminal";
      const cwd = lead?.cwd || space.folder || "";
      let title = tab.named && tab.name ? tab.name : (lead?.name || "");
      if (!title && lead?.program?.agent && titles && typeof titles === "object" && !space.machine && cwd) {
        title = lead.program.key === "antigravity" ? titles.agy?.[cwd]
          : lead.program.key === "opencode" ? titles.opencode?.[cwd] : "";
      }
      title = stripAgentPrefix(title, prog) || (tab.position ? `Tab ${tab.position}` : (tab.name || term));
      out.push({
        terminal: term,
        tabId: tab.id,
        spaceId: space.id,
        spaceName: space.name || "Workspace",
        title,
        program: prog,
        status: tab.status ?? ag?.status ?? null,
        cwd,
      });
    }
  }
  return out;
}

export default class MeherdrMention extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.overlay = p.overlay ?? null;
    this.target = p.target ?? null;
    this.targets = allTargets();
    this.busy = false;
    this.error = null;
    this.query = "";
    this.search = InputState.new({ placeholder: "Filter conversations to mention…" });
    this.search.on("change", (_e, cx2) => {
      this.query = String(this.search.value() ?? "").trim().toLowerCase();
      cx2.notify();
    });
    if (!this.target) {
      cx.timer.after(1, () => this.search?.focus());
    }
  }

  close() {
    if (this.overlay) closeOverlay(this.overlay);
  }

  pasteText(text, label, cx) {
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx2) => {
      try {
        const r = await copyToClipboard(text);
        if (r.code !== 0) {
          this.error = (r.stderr || "Clipboard copy failed").trim().slice(0, 120);
          return;
        }
        run("terminal.paste");
        notify({ title: "Mention inserted", body: label, level: "info" });
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e).slice(0, 120);
      } finally {
        this.busy = false;
        cx2.notify();
      }
    });
  }

  copyOnly(text, label, cx) {
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx2) => {
      try {
        const r = await copyToClipboard(text);
        if (r.code !== 0) {
          this.error = (r.stderr || "Clipboard copy failed").trim().slice(0, 120);
          return;
        }
        notify({ title: "Reference copied", body: label, level: "info" });
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e).slice(0, 120);
      } finally {
        this.busy = false;
        cx2.notify();
      }
    });
  }

  insertCompactTail(target, cx) {
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx2) => {
      try {
        const r = await exec("hc", ["read", target.terminal], { timeout: 10000 });
        if (r.code !== 0) {
          this.error = (r.stderr || `hc read failed (${r.code})`).trim().slice(0, 140);
          return;
        }
        const snippet = cleanTail(r.stdout, 55, 1800);
        const header = `[Context from ${target.spaceName} / ${target.title} | terminal: ${target.terminal}${target.cwd ? ` | cwd: ${shortenPath(target.cwd)}` : ""}]`;
        const payload = `${header}\n\`\`\`text\n${snippet || "(empty)"}\n\`\`\`\n(Full buffer: \`hc read ${target.terminal}\`)\n`;
        const c = await copyToClipboard(payload);
        if (c.code !== 0) {
          this.error = (c.stderr || "Clipboard copy failed").trim().slice(0, 120);
          return;
        }
        run("terminal.paste");
        notify({ title: "Compact context inserted", body: `${target.spaceName} / ${target.title}`, level: "info" });
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e).slice(0, 140);
      } finally {
        this.busy = false;
        cx2.notify();
      }
    });
  }

  renderTargetActions(t, target) {
    const refText = buildRefText(target);
    const shortLabel = `${target.spaceName} / ${target.title}`;
    const actionBtn = (id, title, desc, badge, onClick, primary = false) =>
      v_flex().id(id).flex_none().p(10).gap(3).rounded(8).cursor_pointer()
        .bg(primary ? t.selected : t.raised)
        .border_1().border_color(primary ? t.accent : t.border)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { if (!this.busy) onClick(cx); })
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).text_size(12.2).font_semibold().text_color(t.foreground).child(title))
          .child(div().px(5).py(1).rounded(4).bg(t.surface).text_size(9.8).font_medium().text_color(primary ? t.accent : t.dim).child(badge)))
        .child(div().text_size(11).text_color(t.muted).child(desc));

    return v_flex().size_full().bg(t.popover).border_1().border_color(t.border).rounded(10).overflow_hidden()
      .child(h_flex().h(40).px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .when(!props()?.target, (el) => el.child(div().id("mention-back").px(5).py(2).rounded(4).cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.target = null; this.error = null; cx.notify(); }).child("←")))
        .child(div().text_size(13).font_semibold().text_color(t.accent).child("@"))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(12.2).font_medium().text_color(t.foreground).child(target.title))
          .child(div().truncate().text_size(10.5).text_color(t.dim).child(`${target.spaceName} · ${target.terminal}${target.cwd ? ` · ${shortenPath(target.cwd)}` : ""}`)))
        .child(div().id("mention-close").px(5).py(2).rounded(4).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => this.close()).child(svg("mods/workspace-chrome/x.svg").size(12).text_color(t.dim))))
      .child(v_flex().flex_1().p(10).gap(7).overflow_y_scrollbar()
        .child(actionBtn(
          "mention-ref",
          "Insert pointer reference",
          "Pastes terminal id + `hc read` command without dumping history.",
          "~30 tok",
          (cx) => this.pasteText(refText, shortLabel, cx),
          true,
        ))
        .child(actionBtn(
          "mention-tail",
          "Insert compact tail",
          "Pastes the last ~55 cleaned lines (ANSI & dividers stripped).",
          "~250 tok",
          (cx) => this.insertCompactTail(target, cx),
        ))
        .child(actionBtn(
          "mention-copy",
          "Copy reference only",
          "Copies the compact pointer reference to your clipboard.",
          "clipboard",
          (cx) => this.copyOnly(refText, shortLabel, cx),
        ))
        .when(Boolean(this.error), (el) => el.child(div().px(4).text_size(11).text_color(t.blocked).child(this.error)))
        .when(this.busy, (el) => el.child(div().px(4).text_size(11).text_color(t.dim).child("Working…"))));
  }

  render(cx) {
    const t = theme();
    if (this.target) return this.renderTargetActions(t, this.target);
    const filtered = this.targets.filter((it) => {
      if (!this.query) return true;
      const hay = `${it.spaceName} ${it.title} ${it.program} ${it.terminal} ${it.cwd}`.toLowerCase();
      return hay.includes(this.query);
    });
    return v_flex().size_full().bg(t.popover).border_1().border_color(t.border).rounded(10).overflow_hidden()
      .on_key_down((e) => { if (e.key === "escape") this.close(); })
      .child(h_flex().h(40).px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().text_size(13).font_semibold().text_color(t.accent).child("@"))
        .child(div().flex_1().text_size(12.5).font_semibold().text_color(t.foreground).child("Mention conversation"))
        .child(div().id("mention-close").px(5).py(2).rounded(4).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => this.close()).child(svg("mods/workspace-chrome/x.svg").size(12).text_color(t.dim))))
      .child(h_flex().h(34).mx(10).mt(8).px(9).gap(7).items_center().rounded(6).bg(t.input).border_1().border_color(t.border)
        .child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.dim))
        .child(Input.new(this.search).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .child(v_flex().id("mention-list").flex_1().min_h(0).p(8).gap(2).overflow_y_scrollbar()
        .when(filtered.length === 0, (el) => el.child(div().p(12).text_size(11.8).text_color(t.dim)
          .child(this.targets.length === 0 ? "No other running conversations to mention." : "No matching conversations.")))
        .children(filtered.map((it) => {
          const dotColor = it.status === "blocked" ? t.blocked : it.status === "done" ? t.done : it.status === "working" ? t.working : null;
          return h_flex().id(`mention-item-${it.terminal}`).flex_none().px(9).py(7).gap(8).items_center().rounded(7).cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx2) => { this.target = it; this.error = null; cx2.notify(); })
            .child(v_flex().flex_1().min_w(0).gap(1)
              .child(h_flex().gap(6).items_center()
                .child(div().min_w(0).truncate().text_size(12.2).font_medium().text_color(t.foreground).child(it.title))
                .when(Boolean(dotColor), (el) => el.child(div().size(6).rounded_full().flex_none().bg(dotColor))))
              .child(div().truncate().text_size(10.5).text_color(t.dim).child(`${it.spaceName} · ${it.program} · ${it.terminal}`)))
            .child(div().flex_none().text_size(10.5).text_color(t.muted).child("@"));
        })));
  }
}
