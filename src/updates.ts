// Update check: is there a newer StreamHub Windows release on GitHub? With Settings → Updates →
// Get test builds, test builds count too: they're published as prereleases with versions like
// "2.8.4-test.12" (before 2.8.4 itself, after 2.8.3 and test 11).

const RELEASES = "https://api.github.com/repos/DannyDarth/StreamHub/releases?per_page=30";
const TAG = /^streamhub-windows-v(\d+\.\d+\.\d+(?:-test\.\d+)?)$/;
export const RELEASE_PAGE = "https://github.com/DannyDarth/StreamHub/releases/";

export interface Update {
  version: string;
  url: string;
  /** A test build (not a release). */
  test: boolean;
  /** What's new in it: its release notes without the title and install part (markdown). */
  notes: string;
}

/** A release's notes without its title and install part. */
export function whatsNew(body: string | undefined | null): string {
  if (!body) return "";
  const text = body.split(/\r?\n## Install/)[0];
  return text
    .split(/\r?\n/)
    .filter((line) => !line.startsWith("# ") && !line.startsWith("Not a release"))
    .map((line) => line.replace(/^Test build of pull request #\d+: /, "- "))
    .join("\n")
    .trim();
}

/** [major, minor, patch, test run] — a release has no test run (Infinity: after its test builds). */
type Version = [number, number, number, number];

export function parseVersion(version: string): Version | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-test\.(\d+))?$/.exec(version.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? Infinity : Number(m[4])] : null;
}

export function isNewer(candidate: Version, current: Version): boolean {
  for (let i = 0; i < 4; i++) {
    if (candidate[i] !== current[i]) return candidate[i] > current[i];
  }
  return false;
}

export function isTestVersion(version: string): boolean {
  return version.includes("-test.");
}

interface GitHubRelease {
  tag_name: string;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  body?: string | null;
}

/** The newest Windows release (or test build, with `tests`) if it's newer than `current`, else null. */
export async function checkForUpdate(current: string, tests = false): Promise<Update | null> {
  const mine = parseVersion(current);
  if (!mine) return null;
  const res = await fetch(RELEASES, { headers: { Accept: "application/vnd.github+json" } });
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
  const releases = (await res.json()) as GitHubRelease[];
  let best: { v: Version; version: string; release: GitHubRelease } | null = null;
  for (const release of releases) {
    if (release.draft) continue;
    const m = TAG.exec(release.tag_name);
    if (!m) continue;
    const test = isTestVersion(m[1]);
    // releases aren't prereleases; test builds are, and only count with tests on
    if (test ? !tests || !release.prerelease : release.prerelease) continue;
    const v = parseVersion(m[1]);
    if (v && (!best || isNewer(v, best.v))) best = { v, version: m[1], release };
  }
  if (!best || !isNewer(best.v, mine) || !best.release.html_url.startsWith(RELEASE_PAGE)) return null;
  return {
    version: best.version,
    url: best.release.html_url,
    test: isTestVersion(best.version),
    notes: whatsNew(best.release.body),
  };
}
