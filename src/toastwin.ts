// The floating notifications window (toast_window.rs): the same cards as inside StreamHub, in
// the corner of the screen on top of everything. The window takes the cards' size.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import * as toasts from "./toasts";

const box = toasts.container();

function fit() {
  const cards = box.querySelectorAll(".toast").length;
  void invoke("toast_fit", { height: cards ? Math.ceil(box.getBoundingClientRect().height) : 0 }).catch(() => {});
}

new ResizeObserver(fit).observe(box);
new MutationObserver(fit).observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });

void listen<{ items: toasts.LiveToast[]; seconds: number }>("toast-show", (e) => {
  toasts.show(
    e.payload.items,
    e.payload.seconds,
    (t) => void invoke("toast_action", { action: { kind: "watch", platform: t.platform, channel: t.channel } }),
    () => void invoke("toast_action", { action: { kind: "more" } }),
  );
  fit();
}).then(() => invoke("toast_ready"));
