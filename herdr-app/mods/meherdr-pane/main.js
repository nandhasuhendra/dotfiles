// Flat, seamless pane header for Meherdr: compact single line with a subtle
// bottom accent bar on the focused pane, program icon, title, branch, status,
// and hover actions.
import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home } from "herdr";

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint
    ? svg(p.icon).size(size).flex_none().text_color(color)
    : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const norm = (p) => String(p ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
  const c = norm(cwd), h = norm(home());
  const cl = c.toLowerCase(), hl = h.toLowerCase();
  if (cl === hl) return "~";
  if (cl.startsWith(hl + "/")) return "~" + c.slice(h.length);
  return cwd;
}

function programInk(base, background) {
  const rgb = [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16));
  const linear = (channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = (weight) => "#" + rgb.map((channel) =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...base, foreground, muted: mix(0.86), dim: mix(0.65), hover: mix(0.14),
    border: mix(0.18), accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

function hexAlpha(color, alpha) {
  const base = /^#[0-9a-f]{6}/i.exec(color ?? "");
  return base ? base[0] + alpha : color;
}

export default class MeherdrPane extends View {
  init() {
    this.hovered = false;
  }

  button(t, id, iconName, tip, command, args) {
    return div()
      .id(id)
      .size(22)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_color(t.dim)
      .cursor_pointer()
      .tooltip(tip)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${iconName}.svg`).size(12.5));
  }

  render() {
    const pane = props()?.pane;
    const all = panes();
    const p = all.find((x) => x.pane === pane);
    if (!p) return div();
    const base = theme();
    const background = p.program_background;
    const t = background ? programInk(base, background) : base;
    const tabPanes = all.filter((o) => o.tab === p.tab);
    const isSplit = tabPanes.length > 1;
    const active = Boolean(p.focused && isSplit);

    const rawTitle = p.title && p.title !== p.terminal && !/^t\d+$/.test(p.title) ? p.title : null;
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || rawTitle || p.program?.name || "terminal";
    const pic = icon(p.program, 13.5, p.focused ? t.foreground : t.dim);
    const st = p.status;
    const pathText = folder(p.cwd);

    return h_flex()
      .id(`meherdr-pane-head-${pane}`)
      .relative()
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .when(!background, (el) => el.bg(p.focused ? t.background : t.surface))
      .border_b(active ? 2 : 1)
      .border_color(active ? t.accent : t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))
      .child(div().flex_none().truncate().max_w(240).font_medium()
        .text_color(p.focused ? t.foreground : t.muted).child(name))
      .when(p.zoomed, (el) => el.child(h_flex().id(`mph-zoomed-${pane}`).flex_none().h(18).px(6).gap(4).items_center().rounded(4)
        .bg(hexAlpha(t.accent, "24")).text_size(10.5).font_medium().text_color(t.accent).cursor_pointer()
        .hover((s) => s.bg(hexAlpha(t.accent, "38"))).tooltip("Show all panes")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/pane/unzoom.svg").size(11).text_color(t.accent))
        .child(`Zoomed · ${tabPanes.length}`)))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        .when(Boolean(pathText), (el) => el.child(div().min_w(0).truncate().text_size(11.3).text_color(t.dim).child(pathText)))
        .when(Boolean(p.branch), (el) => el.child(h_flex().flex_none().gap(3.5).items_center().text_size(11).text_color(t.muted)
          .child(svg("mods/workspace-chrome/branch.svg").size(10.5).flex_none().text_color(t.dim))
          .child(p.branch))))
      .when(st === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", (el) => el.child(div().flex_none().px(6).h(17).flex().items_center().rounded(4)
        .bg(hexAlpha(t.blocked, "28")).text_size(10).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, (el) => el.child(h_flex().flex_none().gap(2).items_center()
        .child(this.button(t, `mph-r-${pane}`, "split-right", "Split right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `mph-d-${pane}`, "split-down", "Split down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `mph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", p.zoomed ? "Restore" : "Zoom", "pane.zoom", { pane }))
        .child(this.button(t, `mph-x-${pane}`, "close", "Close pane", "pane.close", { pane }))));
  }
}
