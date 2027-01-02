// YouTube videos you've (nearly) finished: not recommended on Home again (Settings → YouTube →
// "Hide videos you've finished from Home"). Finished: YouTube's own progress bar shows 90% or more
// (any device), or you got to 90% or dragged to the end in StreamHub (kept here for 90 days).

const KEY = "streamhub.yt.finished";
const KEEP_DAYS = 90;

function all(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
}

export function mark(id: string) {
  const now = Date.now();
  const kept = Object.entries(all())
    .filter(([, at]) => now - at < KEEP_DAYS * 86400_000)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3000);
  const next = Object.fromEntries(kept);
  next[id] = now;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // storage full: fine
  }
}

/** The videos not finished (all of them while the setting is off). */
export function unfinished<T extends { id: string; resume?: number; live?: boolean }>(videos: T[], hide: boolean): T[] {
  if (!hide) return videos;
  const marks = all();
  return videos.filter((v) => v.live || ((v.resume ?? 0) < 90 && !marks[v.id]));
}
