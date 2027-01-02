// YouTube filters: hide videos YouTube labels as made with AI, videos whose title has one of your
// words, and channels you've hidden. Used on Home, Shorts, Subscriptions, search and channel
// pages (not History or Watch later: you picked those).
//
// The AI label isn't in YouTube's lists, only on each video's own page, so it's checked per video
// (youtube.rs) and remembered, so a video is only checked once.

import { invoke } from "@tauri-apps/api/core";
import type { Settings } from "./types";
import { notEnglish } from "./lang";
import { isNews } from "./newsfilter";

export interface Filterable {
  id: string;
  title?: string;
  channelId?: string | null;
}

const CACHE_KEY = "streamhub.yt.aiLabels";
const CACHE_MAX = 6000;

let getSettings: () => Settings = () => {
  throw new Error("ytfilter not set up");
};

const labels = new Map<string, boolean>();
try {
  const saved = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "[]") as [string, boolean][];
  for (const [id, ai] of saved) labels.set(id, ai);
} catch {
  // start empty
}

let saveTimer = 0;
function saveLabels() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const all = [...labels.entries()];
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(all.slice(-CACHE_MAX)));
    } catch {
      // full: keep it in memory
    }
  }, 1000);
}

// ---- YouTube's own category (Settings → YouTube → "Hide News & Politics videos"): each video
//      is looked up once; a channel found posting News & Politics is hidden from then on ----

const CAT_KEY = "streamhub.yt.categories";
const NEWS_CHANNELS_KEY = "streamhub.yt.newsChannels";
const NEWS = "News & Politics";
const categories = new Map<string, string>();
const newsChannels = new Set<string>();
try {
  for (const [id, c] of JSON.parse(localStorage.getItem(CAT_KEY) ?? "[]") as [string, string][]) categories.set(id, c);
  for (const ch of JSON.parse(localStorage.getItem(NEWS_CHANNELS_KEY) ?? "[]") as string[]) newsChannels.add(ch);
} catch {
  // start empty
}
const catPending = new Set<string>();
let catQueue: string[] = [];
let catCallbacks: (() => void)[] = [];
let catTimer = 0;
let catSaveTimer = 0;

function saveCategories() {
  window.clearTimeout(catSaveTimer);
  catSaveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(CAT_KEY, JSON.stringify([...categories.entries()].slice(-CACHE_MAX)));
      localStorage.setItem(NEWS_CHANNELS_KEY, JSON.stringify([...newsChannels]));
    } catch {
      // full: keep it in memory
    }
  }, 1000);
}

function checkCategories(ids: string[], done: () => void) {
  const fresh = ids.filter((id) => !categories.has(id) && !catPending.has(id));
  if (!fresh.length) return;
  for (const id of fresh) catPending.add(id);
  catQueue.push(...fresh);
  catCallbacks.push(done);
  window.clearTimeout(catTimer);
  catTimer = window.setTimeout(() => void flushCategories(), 50);
}

async function flushCategories() {
  const ids = catQueue;
  const callbacks = catCallbacks;
  catQueue = [];
  catCallbacks = [];
  let found = false;
  for (let i = 0; i < ids.length; i += 20) {
    const batch = ids.slice(i, i + 20);
    try {
      const r = await invoke<Record<string, { c: string; ch: string }>>("yt_categories", { ids: batch });
      for (const id of batch) {
        const got = r[id];
        // couldn't tell: shown (asked again next time StreamHub starts)
        if (!got) continue;
        categories.set(id, got.c);
        if (got.c === NEWS) {
          found = true;
          if (got.ch) newsChannels.add(got.ch);
        }
      }
    } catch {
      // couldn't check: shown
    }
    for (const id of batch) catPending.delete(id);
  }
  saveCategories();
  if (found) for (const cb of callbacks) cb();
}

/** A News & Politics video, or from a channel that posts them (known so far). */
function newsCategory(v: Filterable): boolean {
  return categories.get(v.id) === NEWS || (!!v.channelId && newsChannels.has(v.channelId));
}

export function setUp(settings: () => Settings): void {
  getSettings = settings;
}

function words(): string[] {
  return getSettings()
    .ytHiddenWords.split(",")
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
}

/** The filters that don't need YouTube: hidden channels (by id, or name when there's no id) and
 * title words. */
export function quick<T extends Filterable & { channel?: string }>(videos: T[], channels = true): T[] {
  const s = getSettings();
  const hiddenIds = new Set(s.ytHiddenChannels.map((c) => c.id));
  const hiddenNames = new Set(s.ytHiddenChannels.map((c) => c.name.toLowerCase()));
  const ws = words();
  return videos.filter((v) => {
    if (channels) {
      if (v.channelId && hiddenIds.has(v.channelId)) return false;
      // a channel hidden from Shorts before its id was known is hidden by name
      if (v.channel && hiddenNames.has(v.channel.toLowerCase())) {
        const byName = s.ytHiddenChannels.some((c) => c.id.startsWith("name:") && c.name.toLowerCase() === v.channel!.toLowerCase());
        if (byName || !v.channelId) return false;
      }
    }
    const title = (v.title ?? "").toLowerCase();
    if (ws.some((w) => title.includes(w))) return false;
    // news, weather and politics (Settings → YouTube); not on a channel's own page
    if (channels && s.ytHideNews !== false && isNews(v.title, v.channel)) return false;
    // English only (Settings → YouTube); not on a channel's own page
    if (channels && s.ytShortsEnglish && v.title && notEnglish(v.title)) return false;
    return true;
  });
}

const pending = new Set<string>();
let queued: string[] = [];
let waiting: (() => void)[] = [];
let flushTimer = 0;

/** Check these videos' AI labels (batched), then call `done`. */
function check(ids: string[], done: () => void) {
  const fresh = ids.filter((id) => !labels.has(id) && !pending.has(id));
  for (const id of fresh) pending.add(id);
  queued.push(...fresh);
  waiting.push(done);
  window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => void flush(), 30);
}

async function flush() {
  const ids = queued;
  const callbacks = waiting;
  queued = [];
  waiting = [];
  for (let i = 0; i < ids.length; i += 30) {
    const batch = ids.slice(i, i + 30);
    try {
      const r = await invoke<Record<string, boolean>>("yt_ai_check", { ids: batch });
      for (const id of batch) labels.set(id, r[id] === true);
    } catch {
      // couldn't check: show them
      for (const id of batch) labels.set(id, false);
    }
    for (const id of batch) pending.delete(id);
  }
  if (ids.length) saveLabels();
  for (const cb of callbacks) cb();
}

/** Whether these videos are labelled as made with AI (checked once each, then remembered). */
export function aiLabelled(ids: string[]): Promise<Set<string>> {
  return new Promise((resolve) => {
    const finish = () => resolve(new Set(ids.filter((id) => labels.get(id) === true)));
    if (!getSettings().ytHideAi || ids.every((id) => labels.has(id))) return finish();
    check(ids, finish);
  });
}

/**
 * The videos to show now. With "Hide AI-labelled videos" on, a video shows once it's been checked
 * (the check runs in the background and `rerender` is called when it's done).
 * `channels`: also hide hidden channels (not on a channel's own page).
 */
export function visible<T extends Filterable & { channel?: string }>(videos: T[], rerender: () => void, channels = true): T[] {
  let kept = quick(videos, channels);
  // YouTube's category (not on a channel's own page): known ones hidden now, the rest looked up
  // and hidden a moment later if they're News & Politics
  if (channels && getSettings().ytHideNewsCategory) {
    kept = kept.filter((v) => !newsCategory(v));
    const unknown = kept.filter((v) => !categories.has(v.id) && !(v as { live?: boolean }).live).map((v) => v.id);
    if (unknown.length) checkCategories(unknown, rerender);
  }
  if (!getSettings().ytHideAi) return kept;
  const unknown = kept.filter((v) => !labels.has(v.id)).map((v) => v.id);
  if (unknown.length) check(unknown, rerender);
  return kept.filter((v) => labels.get(v.id) === false);
}

/** Whether a list is still being checked (so "no videos" isn't shown too soon). */
export function checking<T extends Filterable>(videos: T[]): boolean {
  return getSettings().ytHideAi && videos.some((v) => !labels.has(v.id));
}
