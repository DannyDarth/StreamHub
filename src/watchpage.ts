// YouTube videos on YouTube's own video page inside StreamHub (watch_page.rs), ads taken out.
// StreamHub shows its own bar (Back, the title, StreamHub's player) over the window, and keeps the
// page in the space under it while a video is open.

import * as finished from "./finished";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { h } from "./ui";
import * as sponsorblock from "./sponsorblock";
import type { Settings } from "./types";

export interface WatchCtx {
  settings(): Settings;
  /** Play this video in StreamHub's own player instead. */
  inPlayer(id: string, title: string): void;
}

let ctx: WatchCtx;
let current: { id: string; title: string } | null = null;
let last = "";

const title = h("div", { class: "yt-watch-title" });
// SponsorBlock: how many segments this video has, and a refresh (segments get added after a
// video is out, or SponsorBlock was slow)
const sbButton = h(
  "button",
  {
    class: "small",
    title: "Ask SponsorBlock again for this video's segments",
    onclick: () => {
      if (current) void sendSegments(current.id, true);
    },
  },
  "↻ SponsorBlock",
) as HTMLButtonElement;
const slot = h("div", { class: "yt-watch-slot" }, h("div", { class: "yt-watch-loading" }, "Loading the video…"));
const overlay = h(
  "div",
  { class: "yt-watch" },
  h(
    "div",
    { class: "yt-watch-bar" },
    h("button", { class: "yt-watch-back", title: "Back (Esc)", onclick: () => close() }, "← Back"),
    title,
    sbButton,
    h(
      "button",
      {
        class: "small",
        title: "Play this video in StreamHub's own player (small player, resume…)",
        onclick: () => {
          const v = current;
          if (!v) return;
          close();
          ctx.inPlayer(v.id, v.title);
        },
      },
      "StreamHub's player",
    ),
  ),
  slot,
);

function sync() {
  if (!ctx) return;
  if (!current || !slot.isConnected) {
    if (last !== "hidden") {
      last = "hidden";
      // only hidden (closed when StreamHub leaves the YouTube tab, see main.ts)
      void invoke("yw_hide", { close: false }).catch(() => {});
    }
    return;
  }
  const r = slot.getBoundingClientRect();
  const key = `${current.id}:${ctx.settings().ytBraveAdblock}:${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
  if (key === last) return;
  last = key;
  void invoke("yw_show", { id: current.id, x: r.left, y: r.top, width: r.width, height: r.height, brave: ctx.settings().ytBraveAdblock }).catch(() => {
    // still being made: try again
    last = "";
  });
}

/** SponsorBlock's segments for the video (fresh: asked again, not from what was kept), sent to
 *  the page a few times (it may still be loading). */
async function sendSegments(id: string, fresh = false) {
  const actions = ctx.settings().sbActions;
  let segments: sponsorblock.Segment[] = [];
  let failed = false;
  sbButton.textContent = "↻ Checking…";
  sbButton.disabled = true;
  try {
    sponsorblock.pauseAhead();
    segments = await sponsorblock.segments(id, actions, fresh);
  } catch {
    // SponsorBlock didn't answer: none (so the video doesn't wait for them)
    failed = true;
  }
  if (current?.id === id) {
    sbButton.disabled = false;
    sbButton.textContent = failed
      ? "↻ SponsorBlock: no answer"
      : segments.length
        ? `↻ SponsorBlock: ${segments.length} segment${segments.length === 1 ? "" : "s"}`
        : "↻ SponsorBlock: none yet";
  }
  const payload = JSON.stringify({
    id,
    segments: segments.map((s) => ({
      start: s.start,
      end: s.end,
      action: actions[s.category] ?? "off",
      name: sponsorblock.categoryName(s.category),
      color: sponsorblock.CATEGORIES.find((c) => c.id === s.category)?.color ?? "#00d400",
    })),
  });
  // often at first (the video waits for them, see watch_page.rs), then now and then
  for (let i = 0; i < 20 && current?.id === id; i++) {
    void invoke("yw_segments", { segments: payload }).catch(() => {});
    await new Promise((r) => setTimeout(r, i < 10 ? 300 : 2500));
  }
}

export function setUp(context: WatchCtx): void {
  ctx = context;
  window.setInterval(sync, 200);
  window.addEventListener("resize", sync);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && current) close();
  });
  // the page moved to another video (YouTube's next videos): its SponsorBlock segments
  void listen<string>("yt-finished", (e) => finished.mark(e.payload));
  void listen<string>("yt-watch-video", (e) => {
    if (!current || e.payload === current.id) return;
    current = { id: e.payload, title: "YouTube" };
    // the page shows the new video's title under the player
    title.textContent = "YouTube";
    last = `${current.id}:${last.split(":").slice(1).join(":")}`;
    void sendSegments(e.payload);
  });
}

/** Whether a video is open on YouTube's page (the Shorts page stays hidden meanwhile). */
export function isOpen(): boolean {
  return current !== null;
}

/** Open a video on YouTube's page. */
export function open(id: string, name: string): void {
  current = { id, title: name };
  title.textContent = name;
  if (!overlay.isConnected) document.body.appendChild(overlay);
  // StreamHub's own page doesn't scroll behind the video (one scroll bar: YouTube's page)
  document.documentElement.classList.add("yt-watch-open");
  last = "";
  sync();
  void sendSegments(id);
  // asked again a few minutes in (segments are often added while a new video is being watched)
  window.setTimeout(() => {
    if (current?.id === id) void sendSegments(id, true);
  }, 4 * 60_000);
}

export function close(): void {
  current = null;
  overlay.remove();
  document.documentElement.classList.remove("yt-watch-open");
  sync();
}
