import { invoke } from "@tauri-apps/api/core";
import type { Settings } from "./types";

// Settings → Twitch → "Get streams ready ahead of time" (StreamHub's own player only): the hidden
// Twitch page loads at start-up, and the ad-free stream of a channel you're likely to open is
// looked for beforehand, so it starts at once.

function on(settings: Settings): boolean {
  return settings.twitchWarmUp !== false && settings.proxyEnabled && settings.playIn === "app";
}

let warmed = false;

/** Load the hidden Twitch page (once per start; it closes again if unused). */
export function warmPage(settings: Settings) {
  if (warmed || !on(settings)) return;
  warmed = true;
  void invoke("twitch_page_warm").catch(() => {});
}

/** Look for a channel's ad-free stream now (kept for about a minute). */
export function prefetch(settings: Settings, channel: string) {
  if (!on(settings)) return;
  void invoke("prefetch_stream", { channel, settings }).catch(() => {});
}

let hoverTimer = 0;

/** The pointer rests on a channel for a moment: get its stream ready. */
export function hover(settings: Settings, channel: string | null) {
  window.clearTimeout(hoverTimer);
  if (channel) hoverTimer = window.setTimeout(() => prefetch(settings, channel), 300);
}
