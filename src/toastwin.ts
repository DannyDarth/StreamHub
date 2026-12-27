// The floating notifications window (toast_window.rs): the same cards as inside StreamHub, in
// the corner of the screen on top of everything. The window takes the cards' size.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import * as toasts from "./toasts";

const box = toasts.container();

function fit() {
  const cards = [...box.querySelectorAll<HTMLElement>(".toast")];
  // the cards' places: only they take the mouse, the rest of the window lets it through. Where
  // they're laid out, not where their slide-in animation has them right now (off to the right
  // at first, which cut the window to nothing once they'd slid in)
  const rects = cards.map((c) => [c.offsetLeft, c.offsetTop, c.offsetWidth, c.offsetHeight]);
  void invoke("toast_fit", { height: cards.length ? Math.ceil(box.getBoundingClientRect().height) : 0, rects }).catch(() => {});
}

new ResizeObserver(fit).observe(box);
// the window's size settles after a move to a screen with other scaling: fit again
window.addEventListener("resize", () => window.setTimeout(fit, 50));
new MutationObserver(fit).observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });

void listen<{ items: toasts.LiveToast[]; seconds: number }>("toast-show", (e) => {
  toasts.show(
    e.payload.items,
    e.payload.seconds,
    (t) => void invoke("toast_action", { action: { kind: "watch", platform: t.platform, channel: t.channel } }),
    () => void invoke("toast_action", { action: { kind: "more" } }),
  );
  fit();
  // again once the new card is laid out and drawn, and when it has slid in
  requestAnimationFrame(() => fit());
  window.setTimeout(fit, 600);
}).then(() => invoke("toast_ready"));
