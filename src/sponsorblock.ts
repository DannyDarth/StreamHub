// SponsorBlock: community-submitted segments of YouTube videos (sponsors, self-promotion, ...),
// from the public SponsorBlock API, skipped or shown by StreamHub's player.

export type SbAction = "skip" | "show" | "off";

export const CATEGORIES: { id: string; name: string; color: string }[] = [
  { id: "sponsor", name: "Sponsor", color: "#00d400" },
  { id: "selfpromo", name: "Self-promotion", color: "#ffff00" },
  { id: "interaction", name: "Like/subscribe reminder", color: "#cc00ff" },
  { id: "intro", name: "Intro", color: "#00ffff" },
  { id: "outro", name: "Outro / end cards", color: "#0202ed" },
  { id: "preview", name: "Preview / recap", color: "#008fd6" },
  { id: "filler", name: "Filler / tangent", color: "#7300ff" },
  { id: "music_offtopic", name: "Non-music part of a music video", color: "#ff9900" },
];

export const DEFAULT_ACTIONS: Record<string, SbAction> = {
  sponsor: "skip",
  selfpromo: "skip",
  interaction: "skip",
  intro: "show",
  outro: "show",
  preview: "off",
  filler: "off",
  music_offtopic: "off",
};

export interface Segment {
  start: number;
  end: number;
  category: string;
  uuid: string;
}

const CACHE_PREFIX = "streamhub.sb.";
const CACHE_HOURS = 6;

type ApiSegment = { segment: [number, number]; category: string; UUID: string; actionType?: string };

function tidy(data: ApiSegment[], wanted: string[]): Segment[] {
  return data
    .filter((s) => wanted.includes(s.category) && (s.actionType ?? "skip") === "skip" && s.segment[1] > s.segment[0])
    .map((s) => ({ start: s.segment[0], end: s.segment[1], category: s.category, uuid: s.UUID }))
    .sort((a, b) => a.start - b.start);
}

/** The answer's status and JSON, all within `ms` (reading the answer too: a slow one used to hang
 *  there with no time limit). */
async function fetchJson(url: string, ms: number): Promise<{ status: number; data: unknown }> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ms);
  try {
    const res = await fetch(url, { signal: abort.signal });
    const data = res.ok ? await res.json() : null;
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

/** The promise, or null after `ms`. */
function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p, new Promise<null>((done) => setTimeout(() => done(null), ms))]);
}

async function sha256Hex(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The video's segments for the categories that aren't off (none if the video has none).
 * Fast path: SponsorBlock's hash-prefix lookup (the one its own extension uses, well cached), with
 * a short time limit, then the plain lookup; answers are remembered for a few hours.
 */
/** What was kept for the video, if it's still fresh (a video with none: 15 minutes, as segments
 *  get added after a video is out). */
function kept(videoId: string): ApiSegment[] | null {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_PREFIX + videoId) ?? "null") as { at: number; data: ApiSegment[] } | null;
    const keep = cached && cached.data.length ? CACHE_HOURS * 3600_000 : 15 * 60_000;
    if (cached && Date.now() - cached.at < keep) return cached.data;
  } catch {
    // no cache
  }
  return null;
}

/** Lookups on their way (a video clicked while it's being looked up waits for that one). */
const inflight = new Map<string, Promise<ApiSegment[]>>();

export async function segments(videoId: string, actions: Record<string, SbAction>, fresh = false): Promise<Segment[]> {
  const wanted = CATEGORIES.map((c) => c.id).filter((id) => (actions[id] ?? "off") !== "off");
  if (!wanted.length) return [];
  // fresh: asked again (the refresh button), not from what was kept
  if (!fresh) {
    const data = kept(videoId);
    if (data) return tidy(data, wanted);
    // a lookup started ahead: waited for 1.5 seconds, then asked again alongside it
    const pending = inflight.get(videoId);
    if (pending) {
      const data = await within(pending.catch(() => null), 1500);
      if (data) return tidy(data, wanted);
    }
  }
  const lookup = look(videoId);
  inflight.set(videoId, lookup);
  try {
    return tidy(await lookup, wanted);
  } finally {
    if (inflight.get(videoId) === lookup) inflight.delete(videoId);
  }
}

async function look(videoId: string): Promise<ApiSegment[]> {
  const cacheKey = CACHE_PREFIX + videoId;
  const all = JSON.stringify(CATEGORIES.map((c) => c.id));
  let data: ApiSegment[] | null = null;
  try {
    const prefix = (await sha256Hex(videoId)).slice(0, 4);
    const res = await fetchJson(`https://sponsor.ajay.app/api/skipSegments/${prefix}?categories=${encodeURIComponent(all)}`, 4000);
    if (res.status === 404) data = [];
    else if (res.data) {
      const videos = res.data as { videoID: string; segments: ApiSegment[] }[];
      data = videos.find((v) => v.videoID === videoId)?.segments ?? [];
    }
  } catch {
    // slow or down: the plain lookup below
  }
  if (data === null) {
    const res = await fetchJson(`https://sponsor.ajay.app/api/skipSegments?videoID=${encodeURIComponent(videoId)}&categories=${encodeURIComponent(all)}`, 6000);
    if (res.status === 404) data = [];
    else if (!res.data) throw new Error(`SponsorBlock returned ${res.status}`);
    else data = res.data as ApiSegment[];
  }
  try {
    localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), data }));
  } catch {
    // storage full: fine
  }
  return data;
}

// ---- looked up ahead: videos on screen (Settings → YouTube → "Look up SponsorBlock for videos
//      on screen"), so a video's segments are already there when it's clicked ----

let aheadActions: () => Record<string, SbAction> | null = () => null;
const queue: string[] = [];
const queued = new Set<string>();
let running = 0;
let observer: IntersectionObserver | null = null;

/** `actions`: the categories to look up, null while looking ahead is off. */
export function setUpAhead(actions: () => Record<string, SbAction> | null) {
  aheadActions = actions;
}

/** Look the video up soon (`first`: before the others waiting, e.g. the pointer is on it). */
export function ahead(videoId: string, first = false) {
  const actions = aheadActions();
  if (!actions || kept(videoId) || inflight.has(videoId)) return;
  if (queued.has(videoId)) {
    if (!first) return;
    queue.splice(queue.indexOf(videoId), 1);
  }
  queued.add(videoId);
  if (first) queue.unshift(videoId);
  else queue.push(videoId);
  // only the newest ones are worth it (the page may have scrolled far past the rest)
  while (queue.length > 60) queued.delete(queue.pop()!);
  pump();
}

/** A video is being opened: looking ahead waits a few seconds, so its own lookup goes first. */
let pausedUntil = 0;
export function pauseAhead(ms = 5000) {
  pausedUntil = Date.now() + ms;
  setTimeout(pump, ms + 50);
}

function pump() {
  if (Date.now() < pausedUntil) return;
  while (running < 2 && queue.length) {
    const id = queue.shift()!;
    queued.delete(id);
    const actions = aheadActions();
    if (!actions) return;
    running++;
    void segments(id, actions)
      .catch(() => {})
      .finally(() => {
        running--;
        pump();
      });
  }
}

/** A video card: looked up once it comes on screen. */
export function onScreen(el: HTMLElement, videoId: string) {
  if (!aheadActions() || typeof IntersectionObserver === "undefined") return;
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        observer!.unobserve(e.target);
        const id = (e.target as HTMLElement).dataset.sbId;
        if (id) ahead(id);
      }
    },
    { rootMargin: "300px" },
  );
  el.dataset.sbId = videoId;
  observer.observe(el);
}

export function categoryName(id: string): string {
  return CATEGORIES.find((c) => c.id === id)?.name ?? id;
}

export function categoryColor(id: string): string {
  return CATEGORIES.find((c) => c.id === id)?.color ?? "#999";
}
