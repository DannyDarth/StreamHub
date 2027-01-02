// "Play in StreamHub": the in-app player. One stream at a time, shown full size below the header
// or as a mini-player in the corner while browsing. The video element lives outside the app's
// re-rendered content, so it keeps playing while pages change.
//
// Streamlink (with the ad blocking plugin) finds the stream's ad-free HLS address; hls.js plays
// it. If Twitch puts an ad into the playlist, the player asks Streamlink again with the next
// proxy; with no proxy left it blacks out and mutes the ad instead of showing it.
//
// YouTube: yt-dlp finds the video's stream (no ads: YouTube only adds them in its own player),
// and SponsorBlock segments are skipped or marked on the timeline.

import * as finished from "./finished";
import Hls from "hls.js";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { h } from "./ui";
import type { AdblockStatus, Platform, Settings } from "./types";
import * as sponsorblock from "./sponsorblock";

export interface PlayerCtx {
  settings(): Settings;
  /** The player closed (stopped, or the stream ended): with an error to show, if any. */
  closed(id: number, error: string | null): void;
  /** Play this channel in the external player instead. */
  openExternal(platform: Platform, channel: string): void;
  chatEnabled(): boolean;
  openChat(platform: Platform, channel: string): void;
  closeChat(): void;
}

interface Current {
  id: number;
  platform: Platform;
  /** Twitch/Kick: the channel; YouTube: the video id. */
  channel: string;
  /** What the bar shows: the channel, or the video's title. */
  label: string;
  /** YouTube: SponsorBlock segments, and the ones the user undid. */
  segments: sponsorblock.Segment[];
  sbState?: "loading" | "done" | "failed";
  /** YouTube: the comments shown beside the video. */
  comments?: Comments;
  /** YouTube: a live stream (no resume), and whether it was resumed already. */
  live?: boolean;
  resumed?: boolean;
  undone: Set<string>;
  /** YouTube: the audio tracks (dubs) and the one playing. */
  audioTracks: { id: number; name: string }[];
  audio: number;
  mode: "full" | "mini" | "hidden";
  status: AdblockStatus | null;
  hls: Hls | null;
  /** Which proxy Streamlink tries first (0 = the first in the list). */
  attempt: number;
  /** No other proxy to switch to. */
  last: boolean;
  retries: number;
  /** An ad is on screen right now (blacked out and muted). */
  blocking: boolean;
  resolving: boolean;
  qualities: Quality[];
  /** The quality playing (its name), kept when switching proxies. */
  quality: string | null;
  /** Twitch's pieces have titles ("live", or an ad's): the piece playing decides the ad cover. */
  fragTitles?: boolean;
  /** Twitch: the stream's own playlist, to go back to after an ad break. */
  mainUrl?: string;
  /** Twitch: an ad-free copy (another kind of player's, lower quality) plays during the ad break. */
  onBackup?: boolean;
  backupLooking?: boolean;
  /** When the last search for an ad-free copy found none (not asked again for a while). */
  backupMissed?: number;
  backupTimer?: number;
  /** An ad-free copy search already under way (started when the stream was found). */
  backupPrefetch?: { at: number; promise: Promise<string | null>; settled: boolean };
}

interface Resolved {
  url: string;
  server: string | null;
  last: boolean;
  direct: boolean;
  /** The proxy used (index in the list): after an ad, the next one is tried. */
  index: number;
  qualities: Quality[];
  /** Every proxy had Twitch's ads: the ad break is hidden and muted (never shown). */
  adBreak?: boolean;
}

interface Quality {
  name: string;
  url: string;
}

const VOLUME_KEY = "streamhub.player.volume";

let ctx: PlayerCtx;
let current: Current | null = null;
let fullscreen = false;

const host = h("div", { id: "player-host" });
const bar = h("div", { class: "player-bar" });
const video = h("video", { class: "player-video", controls: true, autoplay: true, playsinline: true });
const notice = h("div", { class: "player-notice" });
const sbBar = h("div", { class: "sb-bar" });
const sbToast = h("div", { class: "sb-toast" });
const commentsPane = h("aside", { class: "player-comments" });
host.append(bar, h("div", { class: "player-main" }, h("div", { class: "player-stage" }, video, notice, sbBar, sbToast), commentsPane));

export function init(context: PlayerCtx): void {
  ctx = context;
  document.body.append(host);
  try {
    const saved = JSON.parse(localStorage.getItem(VOLUME_KEY) ?? "null") as { volume: number; muted: boolean } | null;
    if (saved) {
      video.volume = Math.min(1, Math.max(0, saved.volume));
      video.muted = saved.muted;
    }
  } catch {
    // no saved volume
  }
  savedMuted = video.muted;
  video.addEventListener("volumechange", () => {
    // StreamHub's own muting (an ad break's cover) isn't your choice
    if (ownMute) {
      ownMute = false;
      return;
    }
    if (current?.blocking) {
      // while an ad break is covered the video stays muted; pressing mute (which unmutes it)
      // switches what happens when the stream is back, and the ad stays silent
      if (!video.muted) {
        savedMuted = !savedMuted;
        setMuted(true);
        setNotice(savedMuted ? "Ad break: the stream comes back muted" : "Ad break: the sound comes back with the stream");
      }
    } else {
      savedMuted = video.muted;
    }
    try {
      localStorage.setItem(VOLUME_KEY, JSON.stringify({ volume: video.volume, muted: savedMuted }));
    } catch {
      // storage unavailable
    }
  });
  video.addEventListener("click", (e) => {
    if (current?.mode === "mini") {
      e.preventDefault();
      expand();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && fullscreen) void setFullscreen(false);
  });
  // closed to the tray: the window left full screen (see lib.rs)
  void listen("window-closed-to-tray", () => {
    if (!fullscreen) return;
    fullscreen = false;
    layout();
  });
  video.addEventListener("timeupdate", checkSegments);
  video.addEventListener("timeupdate", savePosition);
  video.addEventListener("loadedmetadata", renderSegments);
  video.addEventListener("loadedmetadata", resumePosition);
  video.addEventListener("durationchange", renderSegments);
}

// ---- YouTube comments (Settings → YouTube → Show comments) ----

interface Comment {
  id: string;
  author: string;
  avatar: string | null;
  text: string;
  published: string;
  likes: string;
  replies: string;
  pinned: boolean;
  /** YouTube's parameters for replying to it (null: replies are off). */
  reply: string | null;
  /** Replies you posted from StreamHub (shown under it). */
  mine?: string[];
}

interface Comments {
  list: Comment[];
  next: string | null;
  count: string;
  off: boolean;
  loading: boolean;
  error: string;
  started: boolean;
  /** YouTube's parameters for a new comment on the video (null: you can't comment). */
  create: string | null;
  /** The comment a reply box is open under. */
  replyingTo: string | null;
}

/** Comments are hidden for now (the bar's Comments button), without changing the setting. */
let commentsHidden = false;

function commentsWanted(c: Current): boolean {
  return c.platform === "youtube" && ctx.settings().ytComments !== false && !commentsHidden;
}

function loadComments(session: Current) {
  const cm = (session.comments ??= {
    list: [],
    next: null,
    count: "",
    off: false,
    loading: false,
    error: "",
    started: false,
    create: null,
    replyingTo: null,
  });
  if (cm.loading || (cm.started && !cm.next)) return;
  cm.loading = true;
  cm.error = "";
  const token = cm.started ? cm.next : null;
  cm.started = true;
  renderComments();
  invoke<{ comments: Comment[]; next: string | null; count: string; off: boolean; create: string | null }>("yt_comments", {
    id: session.channel,
    token,
  })
    .then((page) => {
      if (current !== session) return;
      const seen = new Set(cm.list.map((x) => x.id));
      cm.list.push(...page.comments.filter((x) => !seen.has(x.id)));
      cm.next = page.next;
      cm.count = page.count || cm.count;
      cm.off = page.off;
      cm.create = page.create ?? cm.create;
    })
    .catch((e) => {
      if (current === session) cm.error = String(e);
    })
    .finally(() => {
      cm.loading = false;
      if (current === session) renderComments();
    });
}

function renderComments() {
  const c = current;
  const show = !!c && c.mode === "full" && !fullscreen && commentsWanted(c);
  host.classList.toggle("with-comments", show);
  if (!show || !c) {
    commentsPane.replaceChildren();
    return;
  }
  const cm = c.comments;
  if (!cm) {
    loadComments(c);
    return;
  }
  const items = cm.list.map((x) =>
    h(
      "div",
      { class: "comment" },
      x.avatar ? h("img", { class: "comment-avatar", src: x.avatar, alt: "", referrerpolicy: "no-referrer", loading: "lazy" }) : h("div", { class: "comment-avatar" }),
      h(
        "div",
        { class: "comment-body" },
        h("div", { class: "comment-head" }, h("strong", {}, x.author), h("span", { class: "muted" }, x.published)),
        h("div", { class: "comment-text" }, x.text),
        h(
          "div",
          { class: "comment-meta muted" },
          x.likes && x.likes !== "0" ? `👍 ${x.likes}` : "",
          x.replies && x.replies !== "0" ? `  ·  ${x.replies} ${x.replies === "1" ? "reply" : "replies"}` : "",
          x.reply
            ? h(
                "button",
                {
                  class: "link comment-reply-link",
                  onclick: () => {
                    cm.replyingTo = cm.replyingTo === x.id ? null : x.id;
                    renderComments();
                  },
                },
                "Reply",
              )
            : null,
        ),
        ...(x.mine ?? []).map((t) => h("div", { class: "comment-mine" }, h("strong", {}, "You: "), t)),
        cm.replyingTo === x.id && x.reply ? commentForm(c, "Reply…", x.reply, true, (t) => (x.mine = [...(x.mine ?? []), t])) : null,
      ),
    ),
  );
  const end = cm.loading
    ? h("p", { class: "muted comments-note" }, "Loading comments…")
    : cm.error
      ? h("p", { class: "comments-note" }, `Couldn't load comments. `, h("button", { class: "link", onclick: () => loadComments(c) }, "Try again"))
      : cm.off
        ? h("p", { class: "muted comments-note" }, "Comments are turned off for this video.")
        : !cm.list.length
          ? h("p", { class: "muted comments-note" }, "No comments yet.")
          : null;
  const scroll = commentsPane.scrollTop;
  const add = cm.create
    ? commentForm(c, "Add a comment…", cm.create, false, (t) =>
        cm.list.unshift({ id: `mine-${Date.now()}`, author: "You", avatar: null, text: t, published: "just now", likes: "", replies: "", pinned: false, reply: null }),
      )
    : null;
  commentsPane.replaceChildren(h("h3", { class: "comments-title" }, cm.count || "Comments"), ...(add ? [add] : []), ...items, ...(end ? [end] : []));
  commentsPane.scrollTop = scroll;
}

const drafts = new Map<string, string>();

/** A box to post a comment or a reply (as your signed-in YouTube account). */
function commentForm(session: Current, placeholder: string, params: string, reply: boolean, posted: (text: string) => void): HTMLElement {
  const box = h("textarea", { class: "comment-input", rows: "2", placeholder, maxlength: "10000" }) as HTMLTextAreaElement;
  // what you've typed survives the list being redrawn (more comments loading)
  box.value = drafts.get(params) ?? "";
  box.addEventListener("input", () => drafts.set(params, box.value));
  const note = h("span", { class: "muted comment-note" }, "");
  const send = h(
    "button",
    {
      class: "player-btn",
      onclick: () => {
        const text = box.value.trim();
        if (!text) return;
        send.setAttribute("disabled", "");
        note.textContent = "Posting…";
        invoke("yt_comment_post", { params, text, reply })
          .then(() => {
            if (current !== session || !session.comments) return;
            posted(text);
            drafts.delete(params);
            if (reply) session.comments.replyingTo = null;
            renderComments();
          })
          .catch((e) => {
            send.removeAttribute("disabled");
            note.textContent = `Couldn't post: ${String(e)}`;
          });
      },
    },
    reply ? "Reply" : "Comment",
  );
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send.click();
  });
  return h("div", { class: "comment-form" }, box, h("div", { class: "comment-form-row" }, note, send));
}

commentsPane.addEventListener("scroll", () => {
  const c = current;
  if (!c?.comments?.next) return;
  if (commentsPane.scrollTop + commentsPane.clientHeight > commentsPane.scrollHeight - 600) loadComments(c);
});

// ---- Resume where you left off (YouTube videos) ----

const POSITIONS_KEY = "streamhub.ytPositions";
const hints = new Map<string, number>();
let lastSave = 0;

type Positions = Record<string, { t: number; at: number }>;

function positions(): Positions {
  try {
    return JSON.parse(localStorage.getItem(POSITIONS_KEY) ?? "{}") as Positions;
  } catch {
    return {};
  }
}

function storePositions(all: Positions) {
  // the 300 most recent videos
  const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 300);
  try {
    localStorage.setItem(POSITIONS_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // storage full: fine
  }
}

/** How far you've watched a video on YouTube (any device, in percent), from its thumbnail. */
export function resumeHint(videoId: string, percent: number) {
  if (percent > 0) hints.set(videoId, percent);
  else hints.delete(videoId);
}

/** Where you were in this video: here (saved by StreamHub) or on YouTube, whichever is further. */
function resumePosition() {
  const session = current;
  if (!session || session.platform !== "youtube" || session.resumed || session.live) return;
  const duration = video.duration;
  if (!isFinite(duration) || duration < 120) return;
  session.resumed = true;
  const local = positions()[session.channel]?.t ?? 0;
  const youtube = ((hints.get(session.channel) ?? 0) / 100) * duration;
  const at = Math.max(local, youtube);
  // not for the first seconds, or a video you'd nearly finished
  if (at < 20 || at > duration - 30) return;
  video.currentTime = at;
  toast(`Resumed at ${clock(at)}`, () => {
    video.currentTime = 0;
  });
}

/** Every few seconds while a YouTube video plays: remember where you are (finished: forget). */
function savePosition() {
  const session = current;
  if (!session || session.platform !== "youtube" || session.live) return;
  const now = Date.now();
  if (now - lastSave < 5000) return;
  lastSave = now;
  const duration = video.duration;
  if (!isFinite(duration) || duration < 120 || video.currentTime < 5) return;
  const all = positions();
  if (video.currentTime > duration - 30 || video.currentTime >= duration * 0.9) finished.mark(session.channel);
  if (video.currentTime > duration - 30) delete all[session.channel];
  else all[session.channel] = { t: Math.floor(video.currentTime), at: now };
  storePositions(all);
}

function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

// ---- SponsorBlock ----

let toastTimer: number | undefined;

function toast(text: string, undo?: () => void) {
  window.clearTimeout(toastTimer);
  sbToast.replaceChildren(h("span", {}, text));
  if (undo) {
    sbToast.append(h("button", { class: "link", onclick: () => { undo(); sbToast.classList.remove("visible"); } }, "Undo"));
  }
  sbToast.classList.add("visible");
  toastTimer = window.setTimeout(() => sbToast.classList.remove("visible"), 5000);
}

function renderSegments() {
  const d = video.duration;
  if (!current || !current.segments.length || !Number.isFinite(d) || d <= 0) {
    sbBar.replaceChildren();
    return;
  }
  sbBar.replaceChildren(
    ...current.segments.map((s) =>
      h("span", {
        class: "sb-mark",
        title: sponsorblock.categoryName(s.category),
        style: `left:${(s.start / d) * 100}%;width:${Math.max(0.4, ((s.end - s.start) / d) * 100)}%;background:${sponsorblock.categoryColor(s.category)}`,
      }),
    ),
  );
}

function checkSegments() {
  const c = current;
  if (!c || !c.segments.length || video.seeking) return;
  const t = video.currentTime;
  const actions = ctx.settings().sbActions;
  for (const s of c.segments) {
    if (t < s.start || t >= s.end - 0.3 || c.undone.has(s.uuid)) continue;
    if ((actions[s.category] ?? "off") !== "skip") continue;
    const from = t;
    video.currentTime = s.end;
    toast(`Skipped ${sponsorblock.categoryName(s.category).toLowerCase()}`, () => {
      c.undone.add(s.uuid);
      video.currentTime = from;
    });
    return;
  }
}

/** SponsorBlock's segments, fetched as soon as the video is opened (alongside finding its stream). */
async function loadSegments(session: Current) {
  session.sbState = "loading";
  try {
    sponsorblock.pauseAhead();
    const segs = await sponsorblock.segments(session.channel, ctx.settings().sbActions);
    if (current !== session) return;
    session.segments = segs;
    session.sbState = "done";
  } catch {
    // no SponsorBlock: the video still plays
    if (current !== session) return;
    session.sbState = "failed";
  }
  showSegmentsStatus(session);
  renderSegments();
  renderBar();
}

function showSegmentsStatus(session: Current) {
  if (!session.status || session.status.detail === "Live") return;
  const n = session.segments.length;
  const detail =
    session.sbState === "done"
      ? `${n} SponsorBlock segment${n === 1 ? "" : "s"}`
      : session.sbState === "failed"
        ? "SponsorBlock unavailable"
        : "Loading SponsorBlock…";
  session.status = { ...session.status, detail };
}

export function supported(): boolean {
  return Hls.isSupported();
}

/** StreamHub's player is open full size (over the page). */
export function covering(): boolean {
  return current?.mode === "full";
}

export function activeId(): number | null {
  return current?.id ?? null;
}

function setNotice(text: string) {
  notice.textContent = text;
  notice.classList.toggle("visible", Boolean(text));
}

function destroyPlayer() {
  if (!current?.hls) return;
  try {
    current.hls.destroy();
  } catch {
    // already gone
  }
  current.hls = null;
}

function status(level: AdblockStatus["level"], label: string, detail: string, server: string | null = null): AdblockStatus {
  return { level, label, detail, server, adsCovered: 0, adsGotThrough: 0 };
}

/** Twitch marks the ads it puts into a playlist (the same markers the iOS app and the plugin look for). */
function playlistHasAds(details: unknown): boolean {
  const d = details as {
    dateRanges?: Record<string, { id?: string; class?: string; attr?: Record<string, string> }>;
    fragments?: { title?: string | null; tagList?: string[][] }[];
  };
  // the newest 6 pieces decide (titled "live", or an ad: "Amazon|…", "DCM|…"): after an ad break
  // its pieces and markers stay at the top of the playlist for a minute or more while the stream
  // is already back at the end, where the player starts (see tailHasAds)
  const titles = (d.fragments ?? []).map((f) => (typeof f.title === "string" ? f.title.trim() : ""));
  const verdict = newestAreAds(titles);
  if (verdict !== null) return verdict;
  for (const range of Object.values(d.dateRanges ?? {})) {
    const cls = range.class ?? range.attr?.CLASS ?? "";
    if (cls === "twitch-stitched-ad" || String(range.id ?? "").startsWith("stitched-ad")) return true;
    if (Object.keys(range.attr ?? {}).some((k) => k.startsWith("X-TV-TWITCH-AD"))) return true;
  }
  return false;
}

/** Black out and mute an ad that got through (no proxy left to switch to). */
function setBlocking(on: boolean) {
  if (current && current.blocking !== on) applyBlocking(on);
  // look for an ad-free copy to play instead (after the cover is up)
  if (on && current?.platform === "twitch" && !current.onBackup) void playBackup(current);
}

/** Set when StreamHub (not you) mutes or unmutes the video, until its volumechange event. */
let ownMute = false;

function setMuted(on: boolean) {
  if (video.muted === on) return;
  ownMute = true;
  video.muted = on;
}

function applyBlocking(on: boolean) {
  // only Twitch has ad breaks: a Twitch stream's leftover work can't mute or cover another stream
  if (!current || (on && current.platform !== "twitch")) return;
  current.blocking = on;
  host.classList.toggle("blocking", on);
  setMuted(on ? true : savedMuted);
  if (on) {
    current.status = status("warn", "Ad blocked", "Hidden and muted until the stream is back");
    setNotice("Ad break: hidden until the stream is back");
  } else {
    setNotice("");
  }
  renderBar();
}

let savedMuted = false;

/** Whether the newest pieces' titles are an ad (null: they have no titles). The newest 6, as
 *  the player starts 3 pieces back from the end: all of what it plays first must be the stream. */
function newestAreAds(titles: string[]): boolean | null {
  const newest = titles.slice(-6);
  if (!newest.some((t) => t !== "")) return null;
  return newest.some((t) => t !== "" && !/^live/i.test(t));
}

/** Whether what plays next in a media playlist's text is an ad (as playlistHasAds, before hls.js
 *  reads it): the newest pieces decide, not the ad's pieces still listed above them. */
function textHasAds(text: string): boolean {
  const titles = [...text.matchAll(/#EXTINF:[\d.]+,([^\n]*)/g)].map((m) => m[1].trim());
  const verdict = newestAreAds(titles);
  if (verdict !== null) return verdict;
  return /twitch-stitched-ad|X-TV-TWITCH-AD|"stitched-ad-/i.test(text);
}

const BACKUP_RETRY_MS = 5_000;

/** During an ad break, play an ad-free copy of the stream (another kind of player's, in a lower
 *  quality) instead of the black screen, and go back to the stream when the ad break is over.
 *  When there's no ad-free copy the ad stays hidden and muted. */
/** Look for an ad-free copy (started as soon as the stream is opened, so an ad break doesn't wait).
 *  When every copy has the ad right now, the copies are watched (every 2 s, up to 3 minutes): each
 *  copy's ad break can end before the stream's own, and the first that's ad-free is used. */
function findBackup(session: Current): Promise<string | null> {
  const entry: { at: number; promise: Promise<string | null>; settled: boolean } = {
    at: Date.now(),
    settled: false,
    promise: Promise.resolve(null),
  };
  entry.promise = (async () => {
    let found: { url: string | null; waiting: string[] };
    try {
      found = await invoke<{ url: string | null; waiting: string[] }>("twitch_backup", { channel: session.channel, proxies: ctx.settings().proxies ?? [] });
    } catch (e) {
      console.info("No ad-free copy:", String(e));
      return null;
    }
    if (found.url) return found.url;
    // every copy has the ad right now: the ad stays hidden while they're watched
    if (current === session && session.blocking) setNotice("Ad break: hidden until the stream is back");
    const until = Date.now() + 180_000;
    while (Date.now() < until && current === session && session.backupPrefetch === entry) {
      for (const u of found.waiting) {
        try {
          const text = await (await fetch(u, { cache: "no-store" })).text();
          if (text.includes("#EXTINF") && !textHasAds(text)) return u;
        } catch {
          // try again
        }
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    return null;
  })().finally(() => {
    entry.settled = true;
  });
  session.backupPrefetch = entry;
  return entry.promise;
}

async function playBackup(session: Current, switching = false) {
  if (session.onBackup || session.backupLooking || !session.mainUrl) return;
  if (session.backupMissed && Date.now() - session.backupMissed < BACKUP_RETRY_MS) return;
  session.backupLooking = true;
  setNotice("Ad break: looking for an ad-free copy…");
  let url: string | null = null;
  try {
    // a search still under way, or one from the last 20 s, is used, else a new one
    const pre = session.backupPrefetch;
    url = pre && (!pre.settled || Date.now() - pre.at < 20_000) ? await pre.promise : await findBackup(session);
    session.backupPrefetch = undefined;
    if (!url) {
      session.backupMissed = Date.now();
      if (current === session && session.blocking) setNotice("Ad break: hidden until the stream is back");
    }
  } finally {
    session.backupLooking = false;
  }
  if (!url && switching && current === session) {
    // the copy got the ad and there's no other: the stream's own playlist, hidden until it's back
    play(session.mainUrl);
    return;
  }
  // gone, or the ad break ended meanwhile
  if (!url || current !== session || !session.blocking) return;
  startBackup(session, url);
}

/** Play the ad-free copy until the stream's own playlist is ad-free again. */
function startBackup(session: Current, url: string) {
  session.onBackup = true;
  const mainUrl = session.mainUrl;
  setBlocking(false);
  session.status = status("warn", "Ad break skipped", "Playing an ad-free copy (lower quality) until the stream is back");
  renderBar();
  play(url);
  setNotice("Ad break: playing an ad-free copy (lower quality)");
  window.clearInterval(session.backupTimer);
  let cleanChecks = 0;
  session.backupTimer = window.setInterval(async () => {
    if (current !== session || !session.onBackup) {
      window.clearInterval(session.backupTimer);
      return;
    }
    try {
      const text = await (await fetch(mainUrl!, { cache: "no-store" })).text();
      if (!text.includes("#EXTINF") || textHasAds(text)) {
        cleanChecks = 0;
        return;
      }
    } catch {
      return;
    }
    // ad-free twice in a row (6 s) before going back, so a gap between ads doesn't count
    if (++cleanChecks < 2) return;
    // the ad break is over: back to the stream
    window.clearInterval(session.backupTimer);
    session.onBackup = false;
    session.status = status("ok", "Ad-free stream", "Back from the ad break", null);
    renderBar();
    play(mainUrl!);
  }, 3000);
}

/** Ask Streamlink for the stream's ad-free address (with the proxy for this attempt) and play it. */
async function resolve() {
  const session = current;
  if (!session || session.resolving) return;
  session.resolving = true;
  setNotice(session.attempt > 0 ? "Switching to another ad-free server…" : "Finding the stream…");
  if (session.platform === "youtube") {
    try {
      const r = await invoke<{ kind: "hls" | "file"; url: string; title: string; channel: string; live: boolean }>("yt_stream", {
        id: session.channel,
        quality: ctx.settings().quality,
      });
      if (current !== session) return;
      if (r.title) session.label = r.title;
      session.live = r.live;
      session.status = status("ok", "No ads", r.live ? "Live" : "Loading SponsorBlock…");
      if (!r.live) showSegmentsStatus(session);
      renderBar();
      if (r.kind === "file") playFile(r.url);
      else play(r.url);
      // Settings → YouTube: add it to your YouTube watch history (signed in only; no ads involved)
      if (ctx.settings().ytAddToHistory !== false) void invoke("yt_mark_watched", { id: session.channel }).catch(() => {});

    } catch (e) {
      if (current === session) close(String(e));
    } finally {
      session.resolving = false;
    }
    return;
  }
  // opening a Twitch stream: the ad-free copy is looked for at the same time, in case the stream
  // starts with an ad (it's ready then, with no extra wait)
  if (session.platform === "twitch" && !session.mainUrl && !session.backupPrefetch) void findBackup(session);
  try {
    const settings = ctx.settings();
    const r = await invoke<Resolved>("resolve_stream", {
      platform: session.platform,
      channel: session.channel,
      // keep the quality picked in the player (then the setting's, as a fallback)
      settings: session.quality ? { ...settings, quality: `${session.quality},${settings.quality}` } : settings,
      attempt: session.attempt,
    });
    if (current !== session) return;
    session.attempt = r.index;
    session.last = r.last;
    session.mainUrl = r.url;
    session.onBackup = false;
    window.clearInterval(session.backupTimer);
    session.qualities = r.qualities;
    session.quality = r.qualities.find((q) => q.url === r.url)?.name ?? session.quality;
    session.status =
      session.platform === "kick"
        ? null
        : r.direct
          ? status("warn", "Direct through your VPN", "No proxy worked")
          : r.adBreak
            ? status("warn", "Ad break hidden", "Twitch has ads on every server right now: hidden and muted until the stream is back", r.server)
            : status("ok", "Ad-free stream", r.server ? `via ${r.server}` : "", r.server);
    renderBar();
    if (r.adBreak && session.platform === "twitch") {
      // every server has the ad: straight to the ad-free copy (looked for since the stream was
      // opened), without loading the ad first; the stream itself only if there's no copy soon
      if (!session.backupPrefetch) void findBackup(session);
      applyBlocking(true);
      const pre = session.backupPrefetch!;
      const url = await Promise.race([pre.promise, new Promise<null>((r) => setTimeout(() => r(null), 6000))]);
      if (current !== session) return;
      if (url) {
        session.backupPrefetch = undefined;
        startBackup(session, url);
        return;
      }
      play(r.url);
      setBlocking(true);
      return;
    }
    play(r.url);
  } catch (e) {
    if (current === session) close(String(e));
  } finally {
    session.resolving = false;
  }
}

function play(url: string) {
  const session = current;
  if (!session) return;
  destroyPlayer();
  const hls = new Hls({
    lowLatencyMode: false,
    liveSyncDurationCount: 3,
    maxBufferLength: 30,
    backBufferLength: 30,
    manifestLoadingMaxRetry: 2,
    levelLoadingMaxRetry: 4,
  });
  session.hls = hls;
  hls.on(Hls.Events.MANIFEST_PARSED, () => {
    if (current !== session || session.platform !== "youtube" || hls.levels.length < 2) return;
    // YouTube: the qualities are the master playlist's levels
    const levels = hls.levels.map((l, i) => {
      const fps = Number((l as unknown as { frameRate?: number }).frameRate ?? 0);
      return { i, height: l.height, name: `${l.height}p${fps >= 45 ? Math.round(fps) : ""}` };
    });
    levels.sort((a, b) => b.height - a.height);
    session.qualities = [];
    for (const l of levels) {
      if (!session.qualities.some((q) => q.name === l.name)) session.qualities.push({ name: l.name, url: `level:${l.i}` });
    }
    const wanted = (session.quality ?? ctx.settings().quality).split(",")[0];
    const match = wanted === "best" ? session.qualities[0] : session.qualities.find((q) => q.name === wanted || q.name.startsWith(wanted.replace(/p.*/, "p")));
    const pick = match ?? session.qualities[0];
    session.quality = pick.name;
    hls.currentLevel = Number(pick.url.slice(6));
    renderBar();
  });
  hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
    if (current !== session || session.platform !== "youtube") return;
    const tracks = hls.audioTracks.map((t, i) => ({ i, name: t.name || t.lang || `Track ${i + 1}`, lang: (t.lang || "").toLowerCase(), def: Boolean(t.default) }));
    session.audioTracks = tracks.map((t) => ({ id: t.i, name: t.name }));
    if (tracks.length < 2) return;
    // YouTube adds dubbed audio tracks: play the language from Settings (English by default),
    // preferring the original recording, else the original language
    const want = ctx.settings().audioLanguage || "en";
    const score = (t: (typeof tracks)[number]) => {
      const original = /original/i.test(t.name);
      if (want !== "original" && (t.lang.startsWith(want) || t.name.toLowerCase().startsWith(languageName(want)))) return original ? 4 : 3;
      if (original) return 2;
      return t.def ? 1 : 0;
    };
    const best = tracks.reduce((a, b) => (score(b) > score(a) ? b : a));
    session.audio = best.i;
    if (hls.audioTrack !== best.i) hls.audioTrack = best.i;
    renderBar();
  });
  hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
    if (current !== session || session.platform !== "twitch") return;
    const ads = playlistHasAds(data.details);
    if (session.onBackup) {
      // the ad-free copy got ads too: hide them (and look for another copy later)
      if (ads) {
        // look for another ad-free copy straight away, behind the cover; the stream's own
        // playlist only comes back when none is left
        session.onBackup = false;
        window.clearInterval(session.backupTimer);
        session.backupMissed = undefined;
        session.backupPrefetch = undefined;
        applyBlocking(true);
        void playBackup(session, true);
      }
      return;
    }
    if (ads && !session.last && !ctx.settings().direct) {
      // switch proxies before the ad plays (and look for the ad-free copy meanwhile, in case every
      // server has the ad)
      const pre = session.backupPrefetch;
      if (!pre || (pre.settled && Date.now() - pre.at > 20_000)) void findBackup(session);
      session.attempt += 1;
      session.status = status("warn", "Switching proxy", "Ad detected, trying the next server");
      // covered while switching (this playlist has the ad)
      if (!session.blocking) applyBlocking(true);
      renderBar();
      void resolve();
    } else if (!session.fragTitles) {
      // (once the pieces' titles are known, the piece playing decides: below)
      setBlocking(ads);
    }
  });
  // hidden exactly while an ad piece plays: Twitch titles its pieces "live", ads otherwise
  // ("Amazon|…"), so the stream shows the moment the ad break ends
  // (also on the ad-free copy and before the last server: an ad piece that plays is never shown)
  hls.on(Hls.Events.FRAG_CHANGED, (_event, data) => {
    if (current !== session || session.platform !== "twitch") return;
    const title = (data.frag as { title?: string | null }).title ?? "";
    if (!title) return;
    session.fragTitles = true;
    const ad = !/^live/i.test(title);
    if (session.onBackup) {
      // the copy plays an ad piece: covered (its playlist check then looks for another copy)
      if (ad !== Boolean(session.blocking)) applyBlocking(ad);
      return;
    }
    setBlocking(ad);
  });
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (current !== session || !data.fatal) return;
    session.retries += 1;
    if (session.retries > 5) {
      const d = data as unknown as { details?: string; response?: { code?: number } };
      const why = [d.details, d.response?.code ? `HTTP ${d.response.code}` : ""].filter(Boolean).join(", ");
      close(`The stream stopped (it may have ended)${why ? `: ${why}` : ""}.`);
      return;
    }
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      hls.recoverMediaError();
    } else {
      // the address may have expired, or the stream restarted: ask Streamlink again
      void resolve();
    }
  });
  video.addEventListener(
    "playing",
    () => {
      if (current === session) {
        session.retries = 0;
        if (!session.blocking) setNotice("");
      }
    },
    { once: true },
  );
  hls.loadSource(url);
  hls.attachMedia(video);
  void video.play().catch(() => {
    // autoplay blocked: the user can press play
  });
}

/** A single video file (YouTube, when there's no HLS stream). */
function playFile(url: string) {
  const session = current;
  if (!session) return;
  destroyPlayer();
  video.src = url;
  video.addEventListener("playing", () => current === session && setNotice(""), { once: true });
  video.addEventListener("error", () => current === session && close("The video couldn't be played."), { once: true });
  void video.play().catch(() => {
    // autoplay blocked: the user can press play
  });
}

/** Close the player, telling the app why (null: stopped by the user). */
function close(error: string | null) {
  pausedByHiding = false;
  if (!current) return;
  if (current.platform === "twitch") void invoke("twitch_page_keep", { on: false }).catch(() => {});
  // remember where you stopped
  lastSave = 0;
  savePosition();
  const id = current.id;
  window.clearInterval(current.backupTimer);
  destroyPlayer();
  if (fullscreen) void setFullscreen(false);
  host.classList.remove("blocking");
  if (current.blocking) setMuted(savedMuted);
  current = null;
  video.removeAttribute("src");
  video.load();
  setNotice("");
  sbBar.replaceChildren();
  sbToast.classList.remove("visible");
  layout();
  ctx.closed(id, error);
}

function chip(status: AdblockStatus | null, platform: Platform): HTMLElement | null {
  if (!status) return platform === "kick" ? h("span", { class: "chip kick" }, "Kick") : h("span", { class: "chip info" }, "Starting…");
  const extra = status.server ? ` · ${status.server}` : platform === "youtube" && status.detail ? ` · ${status.detail}` : "";
  return h("span", { class: `chip ${status.level}`, title: status.detail }, status.label, extra);
}

function qualitySelect(c: Current): HTMLElement {
  const select = h(
    "select",
    {
      class: "player-quality",
      title: "Stream quality",
      onchange: (e) => {
        const name = (e.target as HTMLSelectElement).value;
        const q = c.qualities.find((x) => x.name === name);
        if (!q || current !== c) return;
        c.quality = q.name;
        if (q.url.startsWith("level:") && c.hls) {
          c.hls.currentLevel = Number(q.url.slice(6));
          return;
        }
        setNotice(`Switching to ${q.name}…`);
        play(q.url);
      },
    },
    ...c.qualities.map((q) => h("option", { value: q.name, selected: q.name === c.quality }, q.name)),
  );
  return select;
}

const LANGUAGE_NAMES: Record<string, string> = {
  en: "english",
  es: "spanish",
  pt: "portuguese",
  fr: "french",
  de: "german",
  it: "italian",
  ja: "japanese",
  ko: "korean",
  ru: "russian",
  hi: "hindi",
};

function languageName(code: string): string {
  return LANGUAGE_NAMES[code] ?? code;
}

function audioSelect(c: Current): HTMLElement {
  return h(
    "select",
    {
      class: "player-quality",
      title: "Audio language",
      onchange: (e) => {
        const id = Number((e.target as HTMLSelectElement).value);
        if (current !== c || !c.hls) return;
        c.audio = id;
        c.hls.audioTrack = id;
      },
    },
    ...c.audioTracks.map((t) => h("option", { value: String(t.id), selected: t.id === c.audio }, t.name)),
  );
}

function renderBar() {
  if (!current) {
    bar.replaceChildren();
    return;
  }
  const c = current;
  const button = (label: string, title: string, onclick: () => void, cls = "player-btn") =>
    h("button", { class: cls, title, onclick }, label);
  const items: (Node | null)[] = [
    c.mode === "full" && !fullscreen ? button("‹ Back", "Keep watching in the corner and browse", () => minimize()) : null,
    h("strong", { class: "player-name", title: c.label }, c.label),
    chip(c.status, c.platform),
    h("span", { class: "player-spacer" }),
    c.mode === "mini" ? button("⤢", "Show the stream", () => expand()) : null,
    c.mode === "full" && c.audioTracks.length > 1 ? audioSelect(c) : null,
    c.mode === "full" && c.qualities.length > 1 ? qualitySelect(c) : null,
    c.mode === "full" && ctx.chatEnabled() && !fullscreen && c.platform !== "youtube"
      ? button("Chat", "Open chat", () => ctx.openChat(c.platform, c.channel))
      : null,
    c.mode === "full" && !fullscreen && c.platform === "youtube" && ctx.settings().ytComments !== false
      ? button(commentsHidden ? "Comments" : "Hide comments", "Show or hide the comments beside the video", () => {
          commentsHidden = !commentsHidden;
          renderComments();
          renderBar();
        })
      : null,
    c.mode === "full" ? button(fullscreen ? "Exit full screen" : "Full screen", "Full screen (Esc to leave)", () => void setFullscreen(!fullscreen)) : null,
    c.mode === "full" && !fullscreen && c.platform !== "youtube"
      ? button("Open in player", "Watch in your video player instead", () => toExternal())
      : null,
    button(c.mode === "mini" ? "×" : "Stop", "Stop the stream", () => stopCurrent(), "player-btn stop"),
  ];
  bar.replaceChildren(...items.filter((n): n is Node => n !== null));
}

function layout() {
  host.className = current ? `${current.mode}${fullscreen ? " fullscreen" : ""}` : "";
  document.body.classList.toggle("player-full", current?.mode === "full");
  renderBar();
  renderComments();
}

/** The player has StreamHub's window in full screen. */
export function isFullscreen(): boolean {
  return fullscreen;
}

async function setFullscreen(on: boolean) {
  if (!current) return;
  fullscreen = on;
  if (on) ctx.closeChat();
  try {
    await getCurrentWindow().setFullscreen(on);
  } catch {
    // the app's window stays as it is; the player still fills it
  }
  layout();
}

let nextId = -1;

/** Start playing a stream in StreamHub (replacing the one playing). Returns its id. */
export function open(platform: Platform, channel: string, label = channel): number {
  if (current) close(null);
  // a Twitch stream: StreamHub's hidden Twitch page stays loaded while it plays (ad breaks)
  if (platform === "twitch") void invoke("twitch_page_keep", { on: true }).catch(() => {});
  const id = nextId--;
  current = {
    id,
    platform,
    channel,
    label,
    segments: [],
    undone: new Set(),
    audioTracks: [],
    audio: -1,
    mode: "full",
    status: null,
    hls: null,
    attempt: 0,
    last: false,
    retries: 0,
    blocking: false,
    resolving: false,
    qualities: [],
    quality: null,
  };
  layout();
  // YouTube: SponsorBlock loads at the same time as the stream, not after it
  if (platform === "youtube") void loadSegments(current);
  void resolve();
  return id;
}

/** Paused because the player was hidden (Settings → small player off): Show resumes it. */
let pausedByHiding = false;

export function minimize(): void {
  if (!current || current.mode !== "full") return;
  if (fullscreen) void setFullscreen(false);
  const choice = ctx.settings().miniPlayer ?? "corner";
  current.mode = choice === "corner" ? "mini" : "hidden";
  if (choice === "pause" && !video.paused) {
    video.pause();
    pausedByHiding = true;
  }
  layout();
}

export function expand(): void {
  if (!current) return;
  if (pausedByHiding) {
    pausedByHiding = false;
    void video.play().catch(() => {});
  }
  current.mode = "full";
  layout();
  window.scrollTo(0, 0);
}

export function isPlaying(id: number): boolean {
  return current?.id === id;
}

/** Stop the stream in the player. */
export function stop(id: number): void {
  if (current?.id === id) close(null);
}

function stopCurrent() {
  close(null);
}

function toExternal() {
  if (!current) return;
  const { platform, channel } = current;
  close(null);
  ctx.openExternal(platform, channel);
}
