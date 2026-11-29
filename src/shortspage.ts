// The Shorts tab as YouTube's own Shorts page inside StreamHub (shorts_page.rs), ads taken out.
// This is the place it fills: StreamHub keeps the page over it while the Shorts tab shows, and
// hides it otherwise (another tab, or StreamHub's player opened over it).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { h } from "./ui";
import * as player from "./player";
import * as watchPage from "./watchpage";
import type { Settings } from "./types";

import { ENGLISH_WORDS, FOREIGN_WORDS } from "./lang";

let getSettings: () => Settings;
let hideChannel: (id: string, name: string) => void;

const slot = h("div", { class: "shorts-page-slot" }, h("div", { class: "shorts-page-loading" }, "Loading Shorts…"));

let last = "";
let lastFilters = "";

function filters(): string {
  const s = getSettings();
  return JSON.stringify({
    hideAi: s.ytHideAi,
    words: s.ytHiddenWords
      .split(",")
      .map((w) => w.trim().toLowerCase())
      .filter(Boolean),
    channels: s.ytHiddenChannels.filter((c) => !c.id.startsWith("name:")).map((c) => c.id),
    names: s.ytHiddenChannels.map((c) => c.name.toLowerCase()),
    english: s.ytShortsEnglish,
    en: ENGLISH_WORDS,
    foreign: FOREIGN_WORDS,
  });
}

/** Keep the page over the slot while it's on screen (and StreamHub's player isn't covering it). */
function sync() {
  if (!getSettings) return;
  const covered = player.covering() || watchPage.isOpen();
  if (!slot.isConnected || covered) {
    if (last !== "hidden") {
      last = "hidden";
      void invoke("ys_hide").catch(() => {});
    }
    return;
  }
  const r = slot.getBoundingClientRect();
  const f = filters();
  const key = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
  if (key === last && f === lastFilters) return;
  last = key;
  lastFilters = f;
  void invoke("ys_show", { x: r.left, y: r.top, width: r.width, height: r.height, filters: f }).catch(() => {
    // still being made: try again
    last = "";
  });
}

export function setUp(settings: () => Settings, hide: (id: string, name: string) => void): void {
  getSettings = settings;
  hideChannel = hide;
  window.setInterval(sync, 200);
  window.addEventListener("resize", sync);
  void listen<{ id: string; name: string }>("shorts-hide-channel", (e) => {
    hideChannel(e.payload.id || `name:${e.payload.name}`, e.payload.name);
    lastFilters = "";
    sync();
  });
}

/** Start over with fresh Shorts (Refresh). */
export function refresh(): void {
  void invoke("ys_reload").catch(() => {});
}

/** The Shorts tab's place for the page. */
export function view(): HTMLElement {
  queueMicrotask(sync);
  return slot;
}
