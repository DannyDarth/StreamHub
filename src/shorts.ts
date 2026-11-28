// YouTube Shorts: one vertical video at a time, looping; the mouse wheel, ↑ ↓ or the buttons move
// to the next or previous Short. The feed comes from YouTube's own Shorts sequence (youtube.rs,
// only real Shorts, no ads); each Short plays through yt-dlp like any other video (no ads), with
// SponsorBlock.
//
// Speed: the next Shorts are found and start buffering (paused, in their own video element) while
// one plays, so moving on swaps in a video that's already loaded. The feed and the first Shorts
// are got ready as soon as the YouTube tab opens. Quality: the highest YouTube has, from the start.

import Hls from "hls.js";
import { invoke } from "@tauri-apps/api/core";
import { h } from "./ui";
import * as sponsorblock from "./sponsorblock";
import * as ytfilter from "./ytfilter";
import type { Settings } from "./types";

export interface ShortsCtx {
  settings(): Settings;
  /** Open a Short in StreamHub's normal player. */
  openInPlayer(id: string, title: string): void;
  /** Hide a channel everywhere in YouTube. */
  hideChannel(id: string, name: string): void;
}

interface Stream {
  kind: "hls" | "file";
  url: string;
  title: string;
  channel: string;
  channelId?: string | null;
  spokenLanguage?: string | null;
  audioLanguage?: string | null;
  language?: string | null;
  description?: string;
}

/** A Short's video element, loading or loaded. */
interface Media {
  video: HTMLVideoElement;
  hls: Hls | null;
}

interface Short {
  id: string;
  thumb: string;
  stream?: Promise<Stream>;
  info?: Stream;
  media?: Media;
  segments?: sponsorblock.Segment[];
  marked?: boolean;
}

const MUTED_KEY = "streamhub.shorts.muted";
/** How many Shorts after the one showing are loaded ahead (and how many before are kept). */
const AHEAD = 3;
const BEHIND = 1;

let ctx: ShortsCtx | null = null;
const list: Short[] = [];
let index = 0;
let next: string | null = null;
let started = false;
let loadingMore: Promise<void> | null = null;
let feedError = "";
let shown: Short | null = null;
let lastWheel = 0;
let muted = localStorage.getItem(MUTED_KEY) === "1";
const VOLUME_KEY = "streamhub.shorts.volume";
/** 0–1; starts at half (Shorts are often very loud). */
let volume = Math.min(1, Math.max(0, Number(localStorage.getItem(VOLUME_KEY) ?? "0.5") || 0));
/** Paused because the tab was left (so coming back plays again); a pause by you stays. */
let autoPaused = false;

const poster = h("img", { class: "shorts-poster", alt: "", referrerpolicy: "no-referrer" }) as HTMLImageElement;
const slot = h("div", { class: "shorts-slot" });
const title = h("div", { class: "shorts-title" });
const channel = h("div", { class: "shorts-channel" });
const bar = h("div", { class: "shorts-progress-fill" });
const notice = h("div", { class: "shorts-notice" });
const toastEl = h("div", { class: "shorts-toast" });
const muteBtn = h("button", { class: "shorts-btn", title: "Sound on/off (M); volume: ← → or the slider", onclick: () => toggleMute() });
const volumeSlider = h("input", {
  class: "shorts-volume",
  type: "range",
  min: "0",
  max: "100",
  step: "1",
  value: String(Math.round(volume * 100)),
  title: "Volume",
  "aria-label": "Volume",
  oninput: (e: Event) => setVolume(Number((e.target as HTMLInputElement).value) / 100),
}) as HTMLInputElement;
volumeSlider.addEventListener("wheel", (e) => {
  // the wheel over the slider turns the volume instead of moving to the next Short
  e.preventDefault();
  e.stopPropagation();
  setVolume(Math.min(1, Math.max(0, volume + (e.deltaY < 0 ? 0.05 : -0.05))));
}, { passive: false });
const stage = h(
  "div",
  { class: "shorts-stage" },
  poster,
  slot,
  notice,
  toastEl,
  h("div", { class: "shorts-info" }, title, channel),
  h("div", { class: "shorts-progress" }, bar),
);
const root = h(
  "div",
  { class: "shorts" },
  stage,
  h(
    "div",
    { class: "shorts-controls" },
    h("button", { class: "shorts-btn", title: "Previous Short (↑)", onclick: () => void go(-1) }, "▲"),
    h("button", { class: "shorts-btn", title: "Next Short (↓)", onclick: () => void go(1) }, "▼"),
    muteBtn,
    volumeSlider,
    h("button", { class: "shorts-btn", title: "Copy the link", onclick: () => share() }, "⤴"),
    h("button", { class: "shorts-btn", title: "Hide this channel (its Shorts and videos stop showing)", onclick: () => hideChannel() }, "⊘"),
    h(
      "button",
      {
        class: "shorts-btn",
        title: "Open in the player",
        onclick: () => {
          const s = list[index];
          if (!s || !ctx) return;
          pause();
          ctx.openInPlayer(s.id, s.info?.title || "YouTube Short");
        },
      },
      "⛶",
    ),
  ),
);

updateMute();

function active(): HTMLVideoElement | null {
  return shown?.media?.video ?? null;
}

stage.addEventListener("click", () => togglePause());
root.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (Math.abs(e.deltaY) < 8 || Date.now() - lastWheel < 450) return;
    lastWheel = Date.now();
    void go(e.deltaY > 0 ? 1 : -1);
  },
  { passive: false },
);
document.addEventListener("keydown", (e) => {
  if (!root.isConnected) return;
  const t = e.target as HTMLElement | null;
  if (t && (["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || t.isContentEditable)) return;
  if (e.key === "ArrowDown") void go(1);
  else if (e.key === "ArrowUp") void go(-1);
  else if (e.key === "m" || e.key === "M") toggleMute();
  else if (e.key === "ArrowLeft" || e.key === "-") setVolume(Math.max(0, volume - 0.1));
  else if (e.key === "ArrowRight" || e.key === "+" || e.key === "=") setVolume(Math.min(1, volume + 0.1));
  else if (e.key === " ") togglePause();
  else return;
  e.preventDefault();
});

function togglePause() {
  const v = active();
  if (!v) return;
  if (v.paused) void v.play().catch(() => {});
  else v.pause();
}

function setNotice(text: string) {
  notice.textContent = text;
  notice.classList.toggle("visible", Boolean(text));
}

let toastTimer = 0;
function toast(text: string) {
  toastEl.textContent = text;
  toastEl.classList.add("visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("visible"), 1800);
}

function updateMute() {
  muteBtn.textContent = muted ? "🔇" : "🔊";
}

function setVolume(v: number) {
  volume = v;
  localStorage.setItem(VOLUME_KEY, String(v));
  volumeSlider.value = String(Math.round(v * 100));
  const a = active();
  if (a) a.volume = v;
  // turning it up turns the sound on
  if (v > 0 && muted) toggleMute();
}

function toggleMute() {
  muted = !muted;
  localStorage.setItem(MUTED_KEY, muted ? "1" : "0");
  const v = active();
  if (v) v.muted = muted;
  updateMute();
}

function hideChannel() {
  const s = list[index];
  const info = s?.info;
  if (!s || !ctx) return;
  if (!info?.channel) {
    toast("Wait a moment: the channel isn't known yet");
    return;
  }
  // hidden by id when known, else by name (Settings → YouTube lists it to undo)
  ctx.hideChannel(info.channelId || `name:${info.channel}`, info.channel);
  toast(`${info.channel} hidden`);
  // take that channel's Shorts out (the ones whose channel is known) and move on
  for (const other of [...list]) {
    if (other !== s && other.info && other.info.channel === info.channel) {
      list.splice(list.indexOf(other), 1);
      release(other);
    }
  }
  const at = list.indexOf(s);
  list.splice(at, 1);
  release(s);
  index = Math.min(at, Math.max(0, list.length - 1));
  shown = null;
  void show();
}

function share() {
  const s = list[index];
  if (!s) return;
  void navigator.clipboard
    .writeText(`https://www.youtube.com/shorts/${s.id}`)
    .then(() => toast("Link copied"))
    .catch(() => toast("Couldn't copy the link"));
}

function loadMore(): Promise<void> {
  if (loadingMore) return loadingMore;
  if (started && !next) return Promise.resolve();
  loadingMore = (async () => {
    try {
      const r = await invoke<{ shorts: { id: string; thumb: string }[]; next: string | null }>("yt_shorts", { token: started ? next : null });
      started = true;
      next = r.next;
      feedError = "";
      const have = new Set(list.map((s) => s.id));
      const fresh = r.shorts.filter((s) => !have.has(s.id));
      // Shorts YouTube labels as made with AI are left out (Settings → YouTube)
      const ai = await ytfilter.aiLabelled(fresh.map((s) => s.id));
      // and Shorts not in English, from hidden channels or with hidden words: told from YouTube's
      // own player data, so they're never looked up with yt-dlp (many lookups bring YouTube's bot
      // check)
      let info: Record<string, { title: string; channel: string; channelId: string | null; spoken: string | null; description: string }> = {};
      try {
        if (fresh.length) info = await invoke("yt_short_info", { ids: fresh.map((s) => s.id) });
      } catch {
        // couldn't tell: they're checked when they're looked up
      }
      for (const s of fresh) {
        if (ai.has(s.id)) continue;
        const i = info[s.id];
        if (i) {
          if (notEnglish({ title: i.title, description: i.description, spokenLanguage: i.spoken })) continue;
          if (!ytfilter.quick([{ id: s.id, title: i.title, channel: i.channel, channelId: i.channelId }]).length) continue;
        }
        list.push({ id: s.id, thumb: s.thumb });
      }
    } catch (e) {
      feedError = String(e) === "not-signed-in" ? "YouTube didn't give any Shorts." : `Couldn't load Shorts: ${String(e)}`;
    } finally {
      loadingMore = null;
    }
  })();
  return loadingMore;
}

// Common words, to tell English text from other languages written in the same letters.
export const ENGLISH_WORDS =
  "the a an and or but is are was were be been to of in on at for with this that these those it its you your i my me we our they their he she his her what how why when who not no yes do does did can will just so if all get got have has had from by about out up like one new day time love when here there more most best video watch wait vs how top first make made try trying funny cute food cat dog life world people man woman girl boy guy kids baby game car house never ever every only really now today still after before over why perfect satisfying amazing insane crazy part challenge prank fail win epic real good bad big little old back look see know think want need go going come take give say said don didn isn won t s m ll ve re skills shorts tutorial tips hack hacks recipe home work school family friend friends mom dad wife husband would could should than then them him us viral funny fyp foryou trending edit edits meme memes comedy music song dance gaming gameplay cats dogs animals pets cute moments best clip clips movie movies anime football soccer basketball nba nfl sports cooking asmr art diy fitness gym motivation fashion beauty makeup travel nature science tech news reaction reacts story storytime ai shorts short youtube".split(" ");
const ENGLISH = new Set(ENGLISH_WORDS);
export const FOREIGN_WORDS =
  "el la los las un una unos y o pero es son fue ser de del en con por para que qué como cómo cuando muy más mi tu su sus nuestro lo le se no sí ya hay este esta eso aquí pra não é você eu meu minha uma com por isso essa esse mais muito também le les des du et est sont avec pour dans sur pas je tu il elle nous vous ce cette qui quoi der die das und ist sind mit für nicht ich du ein eine auf zu im den dem il lo gli e è sono di da per che non io tu ma nel della degli del ve bir bu ne ile için çok ben sen ya da ang ng mga sa na at ay ko mo siya hindi ako ikaw yang dan di ini itu tidak saya kamu apa ada untuk dengan".split(" ");
const FOREIGN = new Set(FOREIGN_WORDS);

/**
 * English only (Settings → YouTube): a Short is skipped unless it looks English. YouTube's own
 * language for it decides when there is one (the video's, its captions' or its audio's);
 * otherwise its title and description must have English words and not mostly another language's
 * words, letters or alphabet.
 */
function notEnglish(r: {
  title: string;
  description?: string;
  spokenLanguage?: string | null;
  audioLanguage?: string | null;
  language?: string | null;
}): boolean {
  if (!ctx?.settings().ytShortsEnglish) return false;
  const en = (l: string) => l.toLowerCase().startsWith("en");
  // what was actually said decides; then the original audio's language
  if (r.spokenLanguage) return !en(r.spokenLanguage);
  if (r.audioLanguage) return !en(r.audioLanguage);
  // the language set on the video is often just the channel's default: trust it only when it
  // isn't English, and check the words too (YouTube may give an English translation of the title)
  if (r.language && !en(r.language)) return true;
  const text = `${r.title} ${r.description ?? ""}`.replace(/https?:\/\/\S+/g, " ").replace(/@\S+/g, " ").replace(/#/g, " ");
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length >= 4) {
    const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
    if (latin / letters.length < 0.8) return true;
    // ñ, ã, ç, ß, accented vowels…: rare in English
    const marked = letters.filter((c) => /[^a-zA-Z]/.test(c) && /\p{Script=Latin}/u.test(c)).length;
    if (marked / letters.length > 0.02) return true;
  }
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const english = words.filter((w) => ENGLISH.has(w)).length;
  const foreign = words.filter((w) => FOREIGN.has(w) && !ENGLISH.has(w)).length;
  if (foreign > english) return true;
  // words that aren't common English (names, other languages' words): mostly those is not English
  const other = words.filter((w) => !ENGLISH.has(w) && !/^\d+$/.test(w)).length;
  if (other >= 3 && other > english * 2) return true;
  // three or more words (hashtags count) and not one of them English: not English
  return words.length >= 3 && english === 0;
}

/** The language StreamHub went by, shown under the channel (so a wrong one can be reported). */
function languageLabel(r?: Stream): string {
  if (!r) return "";
  if (r.spokenLanguage) return `${r.spokenLanguage.toUpperCase()} (speech)`;
  if (r.audioLanguage) return `${r.audioLanguage.toUpperCase()} (audio)`;
  if (r.language) return `${r.language.toUpperCase()} (set by channel)`;
  return "language not given";
}

/** Find the Short's stream (yt-dlp) once, and its SponsorBlock segments. */
function stream(s: Short): Promise<Stream> {
  if (!s.segments && ctx) {
    s.segments = [];
    sponsorblock
      .segments(s.id, ctx.settings().sbActions)
      .then((segs) => (s.segments = segs))
      .catch(() => {});
  }
  if (s.stream) return s.stream;
  const p = invoke<Stream>("yt_stream", { id: s.id, quality: ctx?.settings().quality ?? "best", fast: true }).then((r) => {
    s.info = r;
    return r;
  });
  s.stream = p;
  // try again next time it's needed
  p.catch(() => {
    if (s.stream === p) s.stream = undefined;
  });
  return p;
}

/** Start loading the Short's video (paused, muted) so it's ready to play. */
async function prepare(s: Short): Promise<Media | null> {
  if (s.media) return s.media;
  const r = await stream(s);
  if (s.media) return s.media;
  // it'll be skipped: don't load its video
  if (notEnglish(r) || !ytfilter.quick([{ id: s.id, title: r.title, channel: r.channel, channelId: r.channelId ?? null }]).length) {
    return null;
  }
  const video = h("video", { class: "shorts-video", loop: true, playsinline: true, preload: "auto" }) as HTMLVideoElement;
  video.muted = true;
  const media: Media = { video, hls: null };
  if (r.kind === "hls" && Hls.isSupported()) {
    const hls = new Hls({
      maxBufferLength: 15,
      // start at the top quality instead of working up from the lowest
      capLevelToPlayerSize: false,
      abrEwmaDefaultEstimate: 25_000_000,
      testBandwidth: false,
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      let best = 0;
      hls.levels.forEach((l, i) => {
        if (l.height * l.width > hls.levels[best].height * hls.levels[best].width) best = i;
      });
      hls.startLevel = best;
      hls.nextLevel = best;
    });
    hls.loadSource(r.url);
    hls.attachMedia(video);
    media.hls = hls;
  } else {
    video.src = r.url;
  }
  video.addEventListener("timeupdate", () => {
    if (video !== active()) return;
    bar.style.width = video.duration ? `${(video.currentTime / video.duration) * 100}%` : "0";
    if (!s.segments?.length || video.seeking || !ctx) return;
    const actions = ctx.settings().sbActions;
    for (const seg of s.segments) {
      if (video.currentTime < seg.start || video.currentTime >= seg.end - 0.3) continue;
      if ((actions[seg.category] ?? "off") !== "skip") continue;
      video.currentTime = seg.end;
      toast(`Skipped ${sponsorblock.categoryName(seg.category).toLowerCase()}`);
      return;
    }
  });
  video.addEventListener("playing", () => {
    if (video === active()) {
      setNotice("");
      poster.classList.add("hidden");
    }
  });
  video.addEventListener("error", () => {
    if (video === active()) setNotice("This Short couldn't be played. Press ↓ for the next one.");
  });
  s.media = media;
  return media;
}

function release(s: Short) {
  const m = s.media;
  if (!m) return;
  s.media = undefined;
  m.video.pause();
  try {
    m.hls?.destroy();
  } catch {
    // already gone
  }
  m.video.removeAttribute("src");
  m.video.load();
  m.video.remove();
}

function prepareAhead() {
  for (const s of list.slice(index + 1, index + 1 + AHEAD)) void prepare(s).catch(() => {});
}

/** Load the Shorts around the one showing; let go of the rest. */
function keepAround() {
  list.forEach((s, i) => {
    if (i < index - BEHIND || i > index + AHEAD) release(s);
  });
  prepareAhead();
  if (index >= list.length - AHEAD - 2) void loadMore().then(prepareAhead);
}

async function show() {
  const s = list[index];
  if (!s) {
    setNotice(feedError || "Loading Shorts…");
    return;
  }
  const previous = shown;
  shown = s;
  if (previous && previous !== s) previous.media?.video.pause();
  slot.replaceChildren();
  poster.src = s.thumb;
  poster.classList.remove("hidden");
  bar.style.width = "0";
  title.textContent = s.info?.title ?? "";
  channel.textContent = s.info?.channel ?? "";
  setNotice(s.media ? "" : "Loading…");
  keepAround();
  let media: Media | null;
  try {
    media = await prepare(s);
  } catch (e) {
    if (shown !== s) return;
    setNotice(`This Short couldn't be played (${String(e)}). Skipping…`);
    window.setTimeout(() => shown === s && void go(1), 1500);
    return;
  }
  if (shown !== s) return;
  // not in English, a hidden channel or a word you've hidden (known once the Short's details are
  // in): skip it
  if (s.info && (notEnglish(s.info) || !ytfilter.quick([{ id: s.id, title: s.info.title, channel: s.info.channel, channelId: s.info.channelId ?? null }]).length)) {
    const at = list.indexOf(s);
    if (at >= 0) list.splice(at, 1);
    release(s);
    if (index >= list.length) index = Math.max(0, list.length - 1);
    void show();
    return;
  }
  if (!media) return;
  title.textContent = s.info?.title ?? "";
  channel.textContent = [s.info?.channel, languageLabel(s.info)].filter(Boolean).join(" · ");
  slot.replaceChildren(media.video);
  media.video.currentTime = 0;
  media.video.muted = muted;
  media.video.volume = volume;
  if (media.video.readyState >= 2) {
    setNotice("");
    poster.classList.add("hidden");
  }
  if (!root.isConnected) return;
  autoPaused = false;
  void media.video.play().catch(() => {
    // autoplay blocked: a click plays it
  });
  if (!s.marked && ctx && ctx.settings().ytAddToHistory !== false) {
    s.marked = true;
    void invoke("yt_mark_watched", { id: s.id }).catch(() => {});
  }
}

async function go(step: number) {
  const target = index + step;
  if (target < 0) return;
  if (target >= list.length) {
    if (!next && started) return;
    setNotice("Loading more Shorts…");
    // a whole batch can be filtered out: try a few more
    for (let tries = 0; tries < 5 && target >= list.length && (next || !started); tries++) await loadMore();
    if (target >= list.length) {
      setNotice(feedError || "No more Shorts right now.");
      return;
    }
  }
  index = target;
  void show();
}

/** Stop playing (left the Shorts tab, or opened a video in the player). */
export function pause(): void {
  const v = active();
  if (v && !v.paused) {
    v.pause();
    autoPaused = true;
  }
}

/** Call after every render: pause when the Shorts tab isn't on screen. */
export function pauseIfHidden(): void {
  if (!root.isConnected) pause();
}

/**
 * Get the first Shorts ready in the background (the YouTube tab was opened), so the Shorts tab
 * starts at once.
 */
export function warmUp(context: ShortsCtx): void {
  ctx = context;
  if (started || loadingMore || feedError) return;
  void loadMore().then(() => {
    for (const s of list.slice(0, 1)) void prepare(s).catch(() => {});
  });
}

/** Start over with a fresh set of Shorts (Refresh). */
export function refresh(): void {
  for (const s of list) release(s);
  list.length = 0;
  index = 0;
  next = null;
  started = false;
  feedError = "";
  shown = null;
  slot.replaceChildren();
}

/** The Shorts tab. The same element is reused across renders, so playback carries on. */
export function view(context: ShortsCtx): HTMLElement {
  ctx = context;
  if (!list.length) {
    setNotice(feedError || "Loading Shorts…");
    if (!feedError) {
      void loadMore().then(() => {
        if (root.isConnected && !shown) void show();
      });
    }
  } else if (shown !== list[index]) {
    void show();
  } else if (autoPaused) {
    // back on the tab: carry on
    autoPaused = false;
    queueMicrotask(() => root.isConnected && void active()?.play().catch(() => {}));
  }
  return root;
}
