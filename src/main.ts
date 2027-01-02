import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import {
  DEFAULTS,
  LANGUAGES,
  QUALITIES,
  applyTheme,
  followSystemTheme,
  loadSettings,
  saveSettings,
} from "./settings";
import { AuthError, followedLive, validateToken } from "./twitch";
import * as prefetch from "./prefetch";
import * as toasts from "./toasts";
import * as closeAsk from "./closeask";
import { loadKickSlugs, parseKickInput, saveKickSlugs } from "./kick";
import { h } from "./ui";
import { getVersion } from "@tauri-apps/api/app";
import * as ytfilter from "./ytfilter";
import * as shortsPage from "./shortspage";
import * as watchPage from "./watchpage";
import { checkForUpdate, whatsNew, type Update } from "./updates";
import * as browse from "./browse";
import * as player from "./player";
import * as yt from "./youtube";
import { videoFromLink } from "./links";
import { CATEGORIES as SB_CATEGORIES } from "./sponsorblock";
import * as sponsorblock from "./sponsorblock";
import type {
  AdblockStatus,
  EndedEvent,
  KickAccount,
  KickChannel,
  KickFollowed,
  LiveStream,
  Platform,
  Settings,
  StatusEvent,
  StreamlinkInfo,
  TwitchUser,
} from "./types";

const TOKEN_KEY = "streamhub.token";
const REFRESH_MS = 60_000;

type View = "home" | "twitch" | "kick" | "youtube" | "crunchyroll" | "settings";

interface Playing {
  platform: Platform;
  channel: string;
  /** Playing in StreamHub's own player. */
  inApp?: boolean;
  status: AdblockStatus | null;
}

const savedToken = localStorage.getItem(TOKEN_KEY) ?? "";
const savedKick = loadKickSlugs();

const state = {
  token: savedToken,
  user: null as TwitchUser | null,
  view: (savedToken || savedKick.length > 0 ? "home" : "twitch") as View,
  settings: loadSettings(),
  settingsTab: "general" as SettingsTab,
  streams: [] as LiveStream[],
  loading: false,
  error: "",
  playing: new Map<number, Playing>(),
  message: "",
  known: null as Set<string> | null,
  info: null as StreamlinkInfo | null,
  kickSlugs: savedKick,
  kickChannels: [] as KickChannel[],
  kickLoading: false,
  kickError: "",
  kickKnown: null as Set<string> | null,
  search: "",
  ytAccount: null as yt.YtAccount | null,
  update: null as Update | null,
  /** The version downloaded and waiting to install. */
  updateReady: "",
  updateDownloading: "",
  appVersion: "",
  kickAccount: null as KickAccount | null,
  kickFollowed: [] as KickFollowed[],
  /** The channel shown in the chat panel. */
  chat: null as { platform: Platform; channel: string } | null,
};

const app = document.getElementById("app")!;

// ---- actions ----

async function signIn() {
  state.error = "";
  state.message = "Finish signing in to Twitch in your browser…";
  render();
  try {
    const token = await invoke<string>("twitch_login");
    state.token = token;
    localStorage.setItem(TOKEN_KEY, token);
    state.message = "";
    await start();
  } catch (e) {
    state.message = "";
    state.error = String(e);
    render();
  }
}

function signOut() {
  state.token = "";
  state.user = null;
  state.streams = [];
  state.known = null;
  localStorage.removeItem(TOKEN_KEY);
  render();
}

interface LiveItem {
  key: string;
  name: string;
  detail: string;
  platform: "twitch" | "kick";
  channel: string;
  title: string;
  game: string;
  avatar?: string | null;
}

/** Whether a notification inside StreamHub would be seen: the window is open and in front (not in
 * the tray, minimized or behind another window) and no page of another site (YouTube's video page,
 * Crunchyroll) covers its corner. */
/** Settings → Notifications → Where: "screen" (a floating card on top of everything), "app"
 *  (inside StreamHub's window) or "windows" (Windows' notifications). */
function notifyWhere(): "screen" | "app" | "windows" {
  const w = state.settings.notifyWhere;
  if (w === "screen" || w === "app" || w === "windows") return w;
  return state.settings.notifyInApp === false ? "windows" : "screen";
}

async function inAppNoticeSeen(): Promise<{ seen: boolean; why: string }> {
  if (notifyWhere() !== "app") return { seen: false, why: "set to Windows notifications" };
  if (document.visibilityState === "hidden") return { seen: false, why: "StreamHub was hidden" };
  try {
    const win = getCurrentWindow();
    if (!(await win.isVisible())) return { seen: false, why: "StreamHub was in the tray" };
    if (await win.isMinimized()) return { seen: false, why: "StreamHub was minimized" };
    // another window in front (a game, a browser) could hide StreamHub's corner
    if (!(await win.isFocused())) return { seen: false, why: "another window was in front" };
  } catch {
    // can't tell: the page is visible, so it's shown in StreamHub
  }
  if (state.view === "crunchyroll") return { seen: false, why: "Crunchyroll covered the corner" };
  if (state.view === "youtube" && watchPage.isOpen()) return { seen: false, why: "a YouTube video covered the corner" };
  return { seen: true, why: "" };
}

/** The last live notification, for Settings → Notifications (to see what happened to it). */
let lastNotice = "";

function noteNotice(text: string) {
  const time = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  lastNotice = `${time}: ${text}`;
  if (state.view === "settings") render();
}

/** Notify about channels that weren't live at the previous check. Returns the new "known" set. */
async function notifyNew(items: LiveItem[], before: Set<string> | null, site: string): Promise<Set<string>> {
  const live = new Set(items.map((i) => i.key));
  if (!before || !state.settings.notifications) return live;
  const fresh = items.filter((i) => !before.has(i.key));
  if (fresh.length === 0) return live;

  const names = fresh.map((i) => i.name).join(", ");
  const cards = fresh.map((i) => ({ platform: i.platform, channel: i.channel, name: i.name, title: i.title, game: i.game, avatar: i.avatar }));
  const seconds = Number(state.settings.notifySeconds ?? "8");
  // Settings → Notifications → Where: in the screen's corner on top of everything (the default)
  if (notifyWhere() === "screen") {
    try {
      await invoke("toast_show", { payload: { items: cards, seconds } });
      noteNotice(`${names} went live (shown in the corner of your screen)`);
      return live;
    } catch (e) {
      console.info("Floating notification failed:", String(e));
      // Windows' instead (below)
    }
  }
  // inside StreamHub when it's in front; else Windows' (below)
  const where = await inAppNoticeSeen();
  if (where.seen) {
    noteNotice(`${names} went live (shown in StreamHub)`);
    toasts.show(
      cards,
      seconds,
      (t) => void watch(t.platform, t.channel),
      () => {
        state.view = "home";
        render();
      },
    );
    return live;
  }

  let granted = await isPermissionGranted();
  if (!granted) granted = (await requestPermission()) === "granted";
  if (!granted) {
    noteNotice(`${names} went live (not shown: Windows didn't allow StreamHub's notifications)`);
    return live;
  }
  noteNotice(`${names} went live (sent to Windows: ${where.why})`);
  if (fresh.length > 3) {
    sendNotification({ title: "StreamHub", body: `${fresh.length} of your ${site} channels went live` });
    return live;
  }
  for (const item of fresh) {
    sendNotification({ title: `${item.name} is live on ${site}`, body: item.detail });
  }
  return live;
}

async function refresh() {
  if (!state.token || !state.user) return;
  state.loading = true;
  render();
  try {
    const streams = await followedLive(state.token, state.user);
    state.streams = streams;
    state.error = "";
    // Settings → Twitch → "Get streams ready ahead of time": the hidden Twitch page, and the
    // first few live channels you follow (while StreamHub is in front, so it isn't busy unseen)
    prefetch.warmPage(state.settings);
    if (document.hasFocus()) for (const s of streams.slice(0, 3)) prefetch.prefetch(state.settings, s.user_login);
    state.known = await notifyNew(
      streams.map((st) => ({
        key: st.user_id,
        name: st.user_name,
        detail: st.title || st.game_name,
        platform: "twitch" as const,
        channel: st.user_login,
        title: st.title,
        game: st.game_name,
      })),
      state.known,
      "Twitch",
    );
  } catch (e) {
    if (e instanceof AuthError) {
      signOut();
      state.error = e.message;
    } else {
      state.error = `Couldn't load your followed channels: ${String(e)}`;
    }
  } finally {
    state.loading = false;
    render();
  }
}

async function start() {
  if (!state.token) {
    render();
    return;
  }
  try {
    state.user = await validateToken(state.token);
  } catch (e) {
    if (e instanceof AuthError) signOut();
    state.error = String(e instanceof Error ? e.message : e);
    render();
    return;
  }
  await refresh();
}

/** Every Kick channel shown under "My channels": the ones the user added and the ones they follow. */
function allKickSlugs(): string[] {
  return [...new Set([...state.kickSlugs, ...state.kickFollowed.map((f) => f.slug)])];
}

const KICK_CACHE = "streamhub.kick.cache";

/** Show the last Kick results right away at start-up, while fresh ones load. */
function loadKickCache() {
  try {
    const c = JSON.parse(localStorage.getItem(KICK_CACHE) ?? "null") as {
      account: KickAccount | null;
      followed: KickFollowed[];
      channels: KickChannel[];
    } | null;
    if (!c) return;
    state.kickAccount = c.account;
    state.kickFollowed = c.followed ?? [];
    state.kickChannels = c.channels ?? [];
  } catch {
    // no cache
  }
}

function saveKickCache() {
  try {
    localStorage.setItem(
      KICK_CACHE,
      JSON.stringify({ account: state.kickAccount, followed: state.kickFollowed, channels: state.kickChannels }),
    );
  } catch {
    // storage unavailable
  }
}

/** Set when Kick said nobody is signed in: then the followed list isn't asked for until sign-in. */
let kickSignedOut = false;

function kickNotSignedIn() {
  kickSignedOut = true;
  state.kickAccount = null;
  state.kickFollowed = [];
}

async function checkKickAccount() {
  try {
    state.kickAccount = await invoke<KickAccount>("kick_account");
    kickSignedOut = false;
  } catch (e) {
    if (String(e) === "not-signed-in") kickNotSignedIn();
    else state.kickError = `Couldn't check your Kick sign-in: ${String(e)}`;
  }
  render();
}

function checkKickChannels(slugs: string[]): Promise<KickChannel[]> {
  return slugs.length ? invoke<KickChannel[]>("kick_channels", { slugs }) : Promise.resolve([]);
}

/** Merge fresh channel checks into what's shown. */
function mergeKickChannels(fresh: KickChannel[]) {
  const bySlug = new Map(state.kickChannels.map((c) => [c.slug, c]));
  for (const c of fresh) bySlug.set(c.slug, c);
  const wanted = new Set(allKickSlugs());
  state.kickChannels = [...bySlug.values()].filter((c) => wanted.has(c.slug));
}

/**
 * Load the followed channels page by page, showing each page as it arrives (live channels come
 * first). Live ones without a picture get their details fetched right away, into `details`.
 */
async function loadFollowed(details: Promise<void>[]) {
  const before = state.kickFollowed;
  const loaded: KickFollowed[] = [];
  const addedSet = new Set(state.kickSlugs);
  let cursor: unknown = 0;
  try {
    for (let page = 0; page < 40 && cursor !== null && cursor !== undefined; page++) {
      const r = await invoke<{ channels: KickFollowed[]; next: unknown }>("kick_followed", { cursor });
      kickSignedOut = false;
      loaded.push(...r.channels);
      const seen = new Set(loaded.map((f) => f.slug));
      // while loading, keep the earlier list's other channels so nothing blinks out
      state.kickFollowed = [...loaded, ...before.filter((f) => !seen.has(f.slug))];
      render();
      const need = r.channels.filter((f) => f.live && !f.thumbnail && !addedSet.has(f.slug)).map((f) => f.slug);
      if (need.length) details.push(checkKickChannels(need).then((c) => mergeKickChannels(c)).then(() => render()));
      cursor = r.next;
    }
    state.kickFollowed = loaded;
  } catch (e) {
    if (String(e) === "not-signed-in") kickNotSignedIn();
    else state.kickError = `Couldn't load the Kick channels you follow: ${String(e)}`;
  }
}

let kickRefreshing: Promise<void> | null = null;

function refreshKick(): Promise<void> {
  kickRefreshing ??= doRefreshKick().finally(() => (kickRefreshing = null));
  return kickRefreshing;
}

async function doRefreshKick() {
  state.kickLoading = true;
  render();
  try {
    // the followed list and the channels added by hand load at the same time
    const details: Promise<void>[] = [];
    const followed = kickSignedOut ? Promise.resolve() : loadFollowed(details);
    const added = checkKickChannels(state.kickSlugs).then((channels) => {
      mergeKickChannels(channels);
      render();
    });
    await followed;
    await Promise.all([added, ...details]);

    if (!state.kickError.startsWith("Couldn't load")) state.kickError = "";
    saveKickCache();
    const live = kickLive();
    state.kickKnown = await notifyNew(
      live.map((c) => ({
        key: c.slug,
        name: c.name,
        detail: c.title || c.category,
        platform: "kick" as const,
        channel: c.slug,
        title: c.title,
        game: c.category,
        avatar: c.avatar,
      })),
      state.kickKnown,
      "Kick",
    );
  } catch (e) {
    state.kickError = `Couldn't check your Kick channels: ${String(e)}`;
  } finally {
    state.kickLoading = false;
    render();
  }
}

/** Live Kick channels: from the channel checks, or the followed list when a check failed. */
function kickLive(): KickChannel[] {
  const bySlug = new Map(state.kickChannels.map((c) => [c.slug, c]));
  const followed = new Map(state.kickFollowed.map((f) => [f.slug, f]));
  const live: KickChannel[] = [];
  const added = new Set(state.kickSlugs);
  for (const slug of allKickSlugs()) {
    const checked = bySlug.get(slug);
    const f = followed.get(slug);
    // a followed channel's live status comes from the (fresher) followed list; the channel
    // check only adds its picture and details
    if (f && !added.has(slug)) {
      if (!f.live) continue;
      if (checked && !checked.error && checked.live) {
        live.push({ ...checked, viewers: f.viewers ?? checked.viewers, title: f.title || checked.title });
        continue;
      }
    } else if (checked && !checked.error) {
      if (checked.live) live.push(checked);
      continue;
    }
    if (f?.live) {
      live.push({
        slug,
        name: f.name,
        live: true,
        title: f.title,
        category: f.category,
        viewers: f.viewers,
        thumbnail: f.thumbnail ?? null,
        avatar: f.avatar,
        startedAt: null,
        bio: null,
        followers: null,
        error: null,
      });
    }
  }
  return live.sort((a, b) => (b.viewers ?? 0) - (a.viewers ?? 0));
}

async function kickSignIn() {
  state.kickError = "";
  try {
    await invoke("kick_login");
    state.message = "Sign in on kick.com in the window that opened, then close it.";
  } catch (e) {
    state.kickError = String(e);
  }
  render();
}

async function kickSignOut() {
  try {
    await invoke("kick_logout");
  } catch (e) {
    state.kickError = String(e);
  }
  kickNotSignedIn();
  render();
  void refreshKick();
}

function addKick(input: string): boolean {
  const { slugs, invalid } = parseKickInput(input);
  if (invalid.length > 0) {
    state.kickError = `Not a Kick channel name: ${invalid.join(", ")}`;
    render();
    return false;
  }
  if (slugs.length === 0) return false;
  state.kickError = "";
  state.kickSlugs = saveKickSlugs([...state.kickSlugs, ...slugs]);
  void refreshKick();
  return true;
}

function removeKick(slug: string) {
  state.kickSlugs = saveKickSlugs(state.kickSlugs.filter((s) => s !== slug));
  state.kickChannels = state.kickChannels.filter((c) => c.slug !== slug);
  state.kickKnown?.delete(slug);
  render();
}

// ---- recently watched (the Home tab) ----

interface Recent {
  platform: Platform;
  /** The channel (Twitch, Kick) or the video's ID (YouTube). */
  id: string;
  title: string;
  at: number;
}

const RECENT_KEY = "streamhub.recent";

function recents(): Recent[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function remember(platform: Platform, id: string, title: string) {
  const list = recents().filter((r) => !(r.platform === platform && r.id.toLowerCase() === id.toLowerCase()));
  list.unshift({ platform, id, title: title || id, at: Date.now() });
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    // full: not remembered
  }
}

async function watch(platform: Platform, channel: string, where: Settings["playIn"] = state.settings.playIn) {
  state.error = "";
  remember(platform, channel, channel);
  try {
    const inApp = where === "app" && player.supported();
    if (inApp) {
      // StreamHub's player: one stream at a time, so the one playing there closes
      for (const [oldId, p] of state.playing) if (p.inApp) state.playing.delete(oldId);
    }
    const id = inApp
      ? player.open(platform, channel.toLowerCase())
      : await invoke<number>("watch", { platform, channel, settings: state.settings });
    state.playing.set(id, { platform, channel, status: null, inApp });
    if (state.settings.chatEnabled && state.settings.chatAutoOpen) void openChat(platform, channel);
  } catch (e) {
    state.error = String(e);
  }
  render();
}

async function openChat(platform: Platform, channel: string) {
  const provider = state.settings.chatProvider;
  try {
    await invoke("open_chat", { platform, channel, provider });
    const inPanel = provider === "panel" || (provider === "chatterino" && platform === "kick");
    if (inPanel) state.chat = { platform, channel };
  } catch (e) {
    state.error = String(e);
  }
  render();
}

async function closeChat() {
  state.chat = null;
  render();
  try {
    await invoke("close_chat");
  } catch (e) {
    state.error = String(e);
    render();
  }
}

/** Close the chat panel when its stream stops. */
function closeChatOf(platform: Platform, channel: string) {
  if (state.chat?.platform === platform && state.chat.channel === channel.toLowerCase()) void closeChat();
}

async function stop(id: number) {
  const p = state.playing.get(id);
  if (p) closeChatOf(p.platform, p.channel);
  // StreamHub's player has its own ids (below 0); Streamlink sessions are stopped in Rust
  if (id < 0) player.stop(id);
  else await invoke("stop", { id });
}

function updateSettings(patch: Partial<Settings>) {
  state.settings = { ...state.settings, ...patch };
  saveSettings(state.settings);
  if (patch.theme) applyTheme(state.settings.theme);
  if (patch.streamLanguage !== undefined) browse.clearCache();
  if (patch.crPlayInWindow !== undefined) void invoke("cr_episodes_in_window", { on: patch.crPlayInWindow });
  if (patch.testUpdates !== undefined) void checkUpdates();
  if (patch.closeAction !== undefined) void invoke("set_close_action", { action: patch.closeAction }).catch(() => {});
  if (patch.crCloseHidden !== undefined) void invoke("cr_close_when_hidden", { on: patch.crCloseHidden });
}

function select<K extends "theme" | "buffer" | "streamLanguage" | "chatProvider" | "playIn" | "audioLanguage" | "miniPlayer" | "notifySeconds" | "notifyWhere" | "closeAction">(
  label: string,
  key: K,
  options: readonly (readonly [string, string])[],
  help = "",
): HTMLElement {
  return h(
    "label",
    { class: "field" },
    h("span", {}, label),
    h(
      "select",
      {
        onchange: (e) =>
          updateSettings({ [key]: (e.target as HTMLSelectElement).value } as Partial<Settings>),
      },
      ...options.map(([value, text]) => h("option", { value, selected: state.settings[key] === value }, text)),
    ),
    help ? h("small", { class: "muted" }, help) : null,
  );
}

async function loadInfo() {
  try {
    state.info = await invoke<StreamlinkInfo>("streamlink_info", {
      streamlinkPath: state.settings.streamlinkPath || null,
    });
  } catch {
    state.info = null;
  }
  render();
}

// ---- views ----

const ctx: browse.Ctx = {
  render: () => render(),
  token: () => state.token,
  language: () => state.settings.streamLanguage,
  watch: (platform, channel) => void watch(platform, channel),
  hover: (channel) => prefetch.hover(state.settings, channel),
  openChat: (platform, channel) => void openChat(platform, channel),
  chatEnabled: () => state.settings.chatEnabled,
  kickSaved: (slug) => state.kickSlugs.includes(slug),
  addKick: (slug) => {
    addKick(slug);
  },
  removeKick: (slug) => removeKick(slug),
};

function crError(e: unknown) {
  state.error = String(e);
  render();
}

interface CrTab {
  id: number;
  title: string;
}
interface CrTabs {
  tabs: CrTab[];
  active: number | null;
  fullscreen: boolean;
}
let crTabs: CrTabs = { tabs: [], active: null, fullscreen: false };

function crCall(command: string, args: Record<string, unknown> = {}) {
  void invoke<CrTabs | null>(command, args)
    .then((t) => {
      if (t) crTabs = t;
      render();
    })
    .catch((e) => crError(e));
}

void invoke("cr_episodes_in_window", { on: state.settings.crPlayInWindow ?? false }).catch(() => {});
void invoke("cr_close_when_hidden", { on: state.settings.crCloseHidden !== false }).catch(() => {});
void invoke("set_close_action", { action: state.settings.closeAction ?? "ask" }).catch(() => {});
sponsorblock.setUpAhead(() => (state.settings.sbAhead === false ? null : state.settings.sbActions));
closeAsk.setUp((choice) => updateSettings({ closeAction: choice }));
void listen<string>("crunchyroll-error", ({ payload }) => crError(payload));

// Esc in StreamHub's own page (focus left on the bar) leaves Crunchyroll's full screen too
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.view === "crunchyroll" && crTabs.fullscreen) void invoke("cr_action", { action: "fullscreen" });
  // Esc also gets the window out of a full screen nothing in StreamHub asked for (no title bar, no X)
  else if (e.key === "Escape" && !player.isFullscreen() && !crTabs.fullscreen) {
    const win = getCurrentWindow();
    void win.isFullscreen().then((on) => (on ? win.setFullscreen(false) : undefined)).catch(() => {});
  }
});

void listen<CrTabs>("crunchyroll-tabs", ({ payload }) => {
  crTabs = payload;
  if (state.view === "crunchyroll") render();
});

/** The Crunchyroll tab: crunchyroll.com itself, in tabs (webviews placed below this bar by the Rust side). */
function crunchyrollView(): HTMLElement {
  const action = (name: string) => () => void invoke("cr_action", { action: name }).catch((e) => crError(e));
  return h(
    "main",
    { class: "cr-main" },
    h(
      "div",
      { class: "cr-bar" },
      h("button", { class: "small", title: "Back", onclick: action("back") }, "‹"),
      h("button", { class: "small", title: "Forward", onclick: action("forward") }, "›"),
      h("button", { class: "small", title: "Reload", onclick: action("reload") }, "⟳"),
      h("button", { class: "small", title: "Crunchyroll's home page", onclick: action("home") }, "Home"),
      h(
        "div",
        { class: "cr-tabs" },
        ...crTabs.tabs.map((t) =>
          h(
            "div",
            { class: `cr-tab${t.id === crTabs.active ? " active" : ""}`, title: t.title },
            h("button", { class: "cr-tab-name", onclick: () => crCall("cr_select", { id: t.id }) }, t.title || "Crunchyroll"),
            h(
              "button",
              { class: "cr-tab-close", title: "Close this tab (stops what it's playing)", onclick: () => crCall("cr_close_tab", { id: t.id }) },
              "×",
            ),
          ),
        ),
        h("button", { class: "small cr-new", title: "New tab (or Ctrl+click / middle-click a link)", onclick: () => crCall("cr_new_tab") }, "+"),
      ),
      h("button", { class: "small", title: "Open this page in a Crunchyroll window, where episodes play", onclick: action("window") }, "Open in window"),
      h("button", { class: "small", title: "Open this page in your browser", onclick: action("browser") }, "Open in browser"),
      h("button", { class: "small", title: "The video fills the screen (Esc to leave)", onclick: action("fullscreen") }, "Full screen"),
    ),
    crTabs.tabs.length
      ? h("p", { class: "empty" }, "Loading Crunchyroll…")
      : h(
          "div",
          { class: "empty" },
          h("p", {}, "No Crunchyroll tabs are open."),
          h("button", { onclick: () => crCall("cr_new_tab") }, "Open Crunchyroll"),
        ),
  );
}

function searchForm(): HTMLElement {
  const site: Platform = state.view === "kick" ? "kick" : state.view === "youtube" ? "youtube" : "twitch";
  const input = h("input", {
    id: "search",
    type: "search",
    placeholder: site === "kick" ? "Search Kick" : site === "youtube" ? "Search YouTube or paste a link" : "Search Twitch",
    spellcheck: "false",
    autocomplete: "off",
    oninput: (e) => (state.search = (e.target as HTMLInputElement).value),
  });
  input.value = state.search;
  return h(
    "form",
    {
      class: "search",
      onsubmit: (e) => {
        e.preventDefault();
        const q = state.search.trim();
        if (!q) return;
        // a pasted YouTube link plays the video
        if (videoFromLink(q)) {
          state.search = "";
          (document.activeElement as HTMLElement | null)?.blur();
          openYoutubeLink(q);
          return;
        }
        state.view = site;
        if (site === "youtube") yt.go({ kind: "search", q });
        else if (site === "kick") browse.go("kick", { kind: "search", q });
        else browse.go("twitch", { kind: "search", q });
        (document.activeElement as HTMLElement | null)?.blur();
        render();
      },
    },
    input,
  );
}

// ---- Twitch: signed in on Twitch's page (fewer ad breaks) ----

let twitchPageSignedIn: boolean | null = null;
let twitchPageChecking = false;
function checkTwitchPage() {
  void invoke<boolean>("twitch_page_signed_in")
    .then((v) => (twitchPageSignedIn = v))
    .catch(() => (twitchPageSignedIn = false))
    .finally(() => {
      twitchPageChecking = false;
      render();
    });
}

async function twitchPageLogin() {
  try {
    await invoke("twitch_page_login");
    state.message = "Sign in to Twitch in the window that opened. It closes by itself once you're signed in.";
  } catch (e) {
    state.error = String(e);
  }
  render();
}

async function twitchPageLogout() {
  await invoke("twitch_page_logout").catch(() => {});
  twitchPageSignedIn = false;
  render();
}

void listen("twitch-page-login-closed", () => {
  state.message = "";
  twitchPageSignedIn = null;
  render();
  // the Twitch page reloads with the sign-in first
  setTimeout(checkTwitchPage, 4000);
});

// ---- YouTube ----

let ytChecked = false;

async function checkYtAccount() {
  ytChecked = true;
  try {
    state.ytAccount = await invoke<yt.YtAccount>("yt_account");
  } catch (e) {
    state.ytAccount = null;
    if (String(e) !== "not-signed-in") state.error = `Couldn't check your YouTube sign-in: ${String(e)}`;
  }
  try {
    localStorage.setItem("streamhub.youtube.used", "1");
  } catch {
    // storage unavailable
  }
  render();
}

async function ytSignIn() {
  try {
    await invoke("yt_login");
    state.message = "Sign in to YouTube in the window that opened, then close it.";
  } catch (e) {
    state.error = String(e);
  }
  render();
}

async function ytSignOut() {
  try {
    await invoke("yt_logout");
  } catch (e) {
    state.error = String(e);
  }
  state.ytAccount = null;
  yt.clearCache();
  render();
}

/** A YouTube link from outside (the browser extension, a pasted link): play its video. */
function openYoutubeLink(url: string) {
  const id = videoFromLink(url);
  if (!id) {
    state.error = "That isn't a YouTube video link.";
    render();
    return;
  }
  state.view = "youtube";
  watchYoutube({ id, title: "", channel: "", channelId: null, live: false, duration: "", published: "", views: "", avatar: null });
  render();
}

async function installBrowserExtension() {
  try {
    const dir = await invoke<string>("install_browser_extension");
    state.message = `The extension is in ${dir} (File Explorer opened it). In your browser, open chrome://extensions (Edge: edge://extensions), turn on Developer mode, click Load unpacked and choose that folder.`;
  } catch (e) {
    state.error = `Couldn't save the browser extension: ${String(e)}`;
  }
  render();
}

// Settings → YouTube → "Get videos ready when you point at them": after a moment on a video, its
// SponsorBlock segments are looked up (kept for next time) and, off the YouTube tab, YouTube's
// video page loads in the background (closed again a minute later if no video is opened)
let ytHoverTimer = 0;
let ytWarmCloseTimer = 0;
let ytWarmedByHover = false;

function ytHover(id: string | null) {
  window.clearTimeout(ytHoverTimer);
  // its SponsorBlock segments right away (first in line)
  if (id) sponsorblock.ahead(id, true);
  if (!id || state.settings.ytWarmUp === false) return;
  ytHoverTimer = window.setTimeout(() => ytGetReady(id), 300);
}

function ytGetReady(id: string) {
  sponsorblock.ahead(id, true);
  if (!state.settings.ytPlayOnPage || state.view === "youtube" || watchPage.isOpen()) return;
  ytWarmedByHover = true;
  void invoke("yw_preload").catch(() => {});
  window.clearTimeout(ytWarmCloseTimer);
  ytWarmCloseTimer = window.setTimeout(() => {
    if (ytWarmedByHover && state.view !== "youtube" && !watchPage.isOpen()) void invoke("yw_hide").catch(() => {});
    ytWarmedByHover = false;
  }, 60_000);
}

/** Home's buttons: a YouTube video or a Twitch channel under the pointer gets ready. */
function homeHover(platform: string, id: string | null) {
  if (platform === "youtube") ytHover(id);
  else if (platform === "twitch") prefetch.hover(state.settings, id);
}

function watchYoutube(v: yt.YtVideo, inPlayer = false) {
  state.error = "";
  if (!inPlayer) remember("youtube", v.id, v.title);
  // YouTube's own video page (ads taken out), unless StreamHub's player is chosen
  if (state.settings.ytPlayOnPage && !inPlayer) {
    watchPage.open(v.id, v.title || "YouTube");
    return;
  }
  for (const [oldId, p] of state.playing) if (p.inApp) state.playing.delete(oldId);
  player.resumeHint(v.id, v.resume ?? 0);
  const id = player.open("youtube", v.id, v.title);
  state.playing.set(id, { platform: "youtube", channel: v.title, status: null, inApp: true });
  render();
}

ytfilter.setUp(() => state.settings);
watchPage.setUp({
  settings: () => state.settings,
  inPlayer: (id, title) =>
    watchYoutube({ id, title, channel: "", channelId: null, live: false, duration: "", published: "", views: "", avatar: null }, true),
});
shortsPage.setUp(
  () => state.settings,
  (id, name) => {
    if (!state.settings.ytHiddenChannels.some((c) => c.id === id)) {
      updateSettings({ ytHiddenChannels: [...state.settings.ytHiddenChannels, { id, name }] });
    }
  },
);


const ytCtx: yt.YtCtx = {
  render: () => render(),
  account: () => state.ytAccount,
  signIn: () => void ytSignIn(),
  watch: (v) => watchYoutube(v),
  hover: (id) => ytHover(id),
  shorts: () => shortsPage.view(),
  settings: () => state.settings,
  hideChannel: (id, name) => {
    if (!state.settings.ytHiddenChannels.some((c) => c.id === id)) {
      updateSettings({ ytHiddenChannels: [...state.settings.ytHiddenChannels, { id, name }] });
    }
    render();
  },
  unhideChannel: (id) => {
    updateSettings({ ytHiddenChannels: state.settings.ytHiddenChannels.filter((c) => c.id !== id) });
    render();
  },
};

function ytSubnav(): HTMLElement {
  const page = yt.page();
  return h(
    "div",
    { class: "subnav" },
    yt.nav.length > 1 ? h("button", { class: "small", onclick: () => { yt.back(); render(); } }, "‹ Back") : null,
    h(
      "button",
      { class: `sub${page.kind === "home" ? " active" : ""}`, onclick: () => { yt.go({ kind: "home" }); render(); } },
      "Home",
    ),
    h(
      "button",
      { class: `sub${page.kind === "shorts" ? " active" : ""}`, onclick: () => { yt.go({ kind: "shorts" }); render(); } },
      "Shorts",
    ),
    h(
      "button",
      { class: `sub${page.kind === "subs" ? " active" : ""}`, onclick: () => { yt.go({ kind: "subs" }); render(); } },
      "Subscriptions",
    ),
    h(
      "button",
      { class: `sub${page.kind === "history" ? " active" : ""}`, onclick: () => { yt.go({ kind: "history" }); render(); } },
      "History",
    ),
    h(
      "button",
      { class: `sub${page.kind === "later" ? " active" : ""}`, onclick: () => { yt.go({ kind: "later" }); render(); } },
      "Watch later",
    ),
    h("button", { class: "small push", onclick: () => { if (page.kind === "shorts") shortsPage.refresh(); else yt.refresh(); render(); } }, "Refresh"),
  );
}

function ytSettings(): HTMLElement[] {
  const a = state.ytAccount;
  return [
    h("h2", {}, "YouTube"),
    a
      ? h(
          "div",
          { class: "kick-account" },
          a.avatar ? h("img", { class: "avatar", src: a.avatar, alt: "", referrerpolicy: "no-referrer" }) : null,
          h("span", { class: "muted" }, "Signed in to YouTube as "),
          h("strong", {}, a.name),
          h("button", { class: "link", onclick: () => void ytSignOut() }, "Sign out"),
        )
      : h(
          "div",
          { class: "kick-account" },
          h("button", { class: "yt-signin", onclick: () => void ytSignIn() }, "Sign in to YouTube"),
          h("span", { class: "muted" }, "to see your subscriptions. You sign in on Google's own page."),
        ),
    select(
      "Audio language",
      "audioLanguage",
      [
        ["en", "English"],
        ["original", "The video's original language"],
        ["es", "Spanish"],
        ["pt", "Portuguese"],
        ["fr", "French"],
        ["de", "German"],
        ["ja", "Japanese"],
      ],
      "Many videos have dubbed audio. StreamHub plays this language when the video has it (the original recording first), otherwise the original.",
    ),
    checkbox(
      "Show comments",
      "A video's comments show beside it (top comments first, loading more as you scroll). Hide comments in the player hides them for now.",
      "ytComments",
    ),
    checkbox(
      "Play videos on YouTube's own page",
      "Videos open on YouTube's video page inside StreamHub: YouTube's player (every quality, captions, audio languages), its comments and next videos, and it remembers where you left off. Ads are blocked with Brave's engine and uBlock Origin's lists; SponsorBlock still skips. Off: StreamHub's own player (small player, comments panel).",
      "ytPlayOnPage",
    ),
    checkbox(
      "Hide videos you've finished from Home",
      "Home stops recommending a video once you've watched 90% of it or dragged to the end, in StreamHub or (signed in) on YouTube anywhere. It's only hidden in StreamHub: YouTube isn't told you're not interested, so your recommendations stay as they are.",
      "ytHideFinished",
    ),
    checkbox(
      "Look up SponsorBlock for videos on screen",
      "As videos show on Home, Subscriptions, search and channels, StreamHub looks up their SponsorBlock segments (a few at a time), so they're ready when you open a video and it doesn't wait for them. Videos with none yet are asked again when you open them 15 minutes later.",
      "sbAhead",
    ),
    checkbox(
      "Get videos ready when you point at them",
      "Rest the pointer on a video for a moment and StreamHub looks up its SponsorBlock segments and, outside the YouTube tab, loads YouTube's video page in the background, so the video opens faster. The page closes again a minute later if you don't open a video.",
      "ytWarmUp",
    ),
    checkbox(
      "Block ads with Brave's engine",
      "On YouTube's video page: Brave's ad-blocking engine with uBlock Origin's lists. StreamHub's own ad removal (and muting and skipping any ad that shows) runs either way. Turn off to compare if videos open slowly.",
      "ytBraveAdblock",
    ),
    h("h3", {}, "Links from other apps"),
    h(
      "div",
      { class: "kick-account" },
      h("button", { onclick: () => void installBrowserExtension() }, "Get the browser extension"),
    ),
    h(
      "small",
      { class: "muted" },
      "With StreamHub's browser extension, YouTube video links you open from Discord, email or messages play in StreamHub instead of your browser (Chrome, Edge, Brave). YouTube you browse in the browser is left alone. You can also paste a YouTube link into the search box.",
    ),
    h("h3", {}, "Filters"),
    checkbox(
      "Hide AI-labelled videos",
      "Videos YouTube labels as made or meaningfully altered with AI (\"Made with AI\") are hidden on Home, Shorts, Subscriptions, search and channel pages. YouTube only labels what creators disclose or it detects, so some AI videos still get through: hide their channel or add words below. Each video is checked once.",
      "ytHideAi",
    ),
    checkbox(
      "Hide news, weather and politics",
      "Videos whose title or channel is about the news, the weather or politics (news channels, forecasts, storms, elections, politicians, the White House, Congress…) are hidden on Home, Shorts, Subscriptions and search. Matched by words, so now and then something else with one of them in its title is hidden too; a channel you open still shows everything.",
      "ytHideNews",
    ),
    checkbox(
      "Hide News & Politics videos (by YouTube's category)",
      "Each video's own category is looked up on YouTube (once, in the background), and videos filed under News & Politics are hidden, along with the rest of that channel's videos from then on. Catches news channels the words above miss; a channel that files its commentary or podcasts under News & Politics is hidden too. A new video can show for a moment before it's hidden.",
      "ytHideNewsCategory",
    ),
    checkbox(
      "English only",
      "Videos and Shorts whose title isn't in English (another alphabet, accented letters, or mostly other languages' words, hashtags included) are hidden on Home, Shorts, Subscriptions and search. Some English titles that are mostly names may be hidden too.",
      "ytShortsEnglish",
    ),
    h(
      "label",
      { class: "field" },
      h("span", {}, "Hide videos with these words in the title"),
      h("input", {
        type: "text",
        value: state.settings.ytHiddenWords,
        placeholder: "ai generated, #aiart, sora",
        onchange: (e: Event) => {
          updateSettings({ ytHiddenWords: (e.target as HTMLInputElement).value });
          render();
        },
      }),
      h("small", { class: "muted" }, "Separate words with commas. Not case-sensitive."),
    ),
    h("div", { class: "field" }, h("span", {}, "Hidden channels")),
    state.settings.ytHiddenChannels.length
      ? h(
          "div",
          { class: "yt-hidden-list" },
          ...state.settings.ytHiddenChannels.map((c) =>
            h(
              "span",
              { class: "yt-hidden-chip" },
              c.name,
              h(
                "button",
                {
                  title: `Show ${c.name} again`,
                  onclick: () => {
                    updateSettings({ ytHiddenChannels: state.settings.ytHiddenChannels.filter((x) => x.id !== c.id) });
                    render();
                  },
                },
                "✕",
              ),
            ),
          ),
        )
      : h("p", { class: "muted" }, "None. Hover a video and click ⊘ Hide channel, or open a channel and click ⊘ Don't recommend channel."),
    checkbox(
      "Add videos I watch to my YouTube history",
      "When you're signed in, videos you play in StreamHub show up in your YouTube watch history (and the History tab), as if you watched them on YouTube. YouTube only gets the same report its own player sends; no ads are requested.",
      "ytAddToHistory",
    ),
    h("h3", {}, "SponsorBlock"),
    h("p", { class: "muted" }, "Parts of YouTube videos marked by the SponsorBlock community. Skip them, show them on the timeline, or ignore them."),
    h(
      "div",
      { class: "sb-settings" },
      ...SB_CATEGORIES.map((c) =>
        h(
          "label",
          { class: "sb-row" },
          h("span", { class: "sb-swatch", style: `background:${c.color}` }),
          h("span", {}, c.name),
          h(
            "select",
            {
              onchange: (e) =>
                updateSettings({
                  sbActions: { ...state.settings.sbActions, [c.id]: (e.target as HTMLSelectElement).value as "skip" | "show" | "off" },
                }),
            },
            ...(
              [
                ["skip", "Skip"],
                ["show", "Show on timeline"],
                ["off", "Off"],
              ] as const
            ).map(([value, label]) => h("option", { value, selected: (state.settings.sbActions[c.id] ?? "off") === value }, label)),
          ),
        ),
      ),
    ),
  ];
}

/** Following / Browse (or My channels / Browse) and a back button. */
function subnav(site: Platform): HTMLElement {
  const page = site === "kick" ? browse.kickPage() : browse.twitchPage();
  const home = site === "kick" ? "mine" : "following";
  const link = (kind: "home" | "browse", label: string) => {
    const active = kind === "home" ? page.kind === home : page.kind !== home;
    return h(
      "button",
      {
        class: `sub${active ? " active" : ""}`,
        onclick: () => {
          if (site === "kick") browse.go("kick", kind === "home" ? { kind: "mine" } : { kind: "browse" });
          else browse.go("twitch", kind === "home" ? { kind: "following" } : { kind: "browse" });
          render();
        },
      },
      label,
    );
  };
  return h(
    "div",
    { class: "subnav" },
    browse.canGoBack(site)
      ? h("button", { class: "small", title: "Back", onclick: () => { browse.back(site); render(); } }, "‹ Back")
      : null,
    link("home", site === "kick" ? "My channels" : "Following"),
    link("browse", "Browse"),
    page.kind !== home
      ? h(
          "button",
          { class: "small push", onclick: () => { browse.refreshPage(site); render(); } },
          "Refresh",
        )
      : null,
  );
}

let crWarmTimer = 0;

function header(): HTMLElement {
  const tab = (view: View, label: string) =>
    h(
      "button",
      {
        class: `tab tab-${view}${state.view === view ? " active" : ""}`,
        onclick: () => {
          // Crunchyroll's page is a separate webview: hidden (still playing) when another tab opens
          if (view === "crunchyroll") crCall("cr_show");
          else if (state.view === "crunchyroll") void invoke("cr_hide");
          state.view = view;
          // browsing: the stream keeps playing in the corner
          player.minimize();
          if ((view === "youtube" || view === "settings" || view === "home") && !ytChecked) void checkYtAccount();
          if (view === "settings") void loadInfo();
          render();
        },
        // Crunchyroll: pointing at its tab starts loading crunchyroll.com out of sight
        onmouseenter:
          view === "crunchyroll"
            ? () => {
                window.clearTimeout(crWarmTimer);
                if (state.settings.crWarmUp !== false && state.view !== "crunchyroll")
                  crWarmTimer = window.setTimeout(() => void invoke("cr_warm").catch(() => {}), 250);
              }
            : undefined,
        onmouseleave: view === "crunchyroll" ? () => window.clearTimeout(crWarmTimer) : undefined,
      },
      label,
    );
  return h(
    "header",
    {},
    h("div", { class: "brand" }, h("img", { class: "logo", src: "/icon.png", alt: "" }), "StreamHub"),
    h("nav", {}, tab("home", "Home"), tab("twitch", "Twitch"), tab("kick", "Kick"), tab("youtube", "YouTube"), tab("crunchyroll", "Crunchyroll"), tab("settings", "Settings")),
    h("div", { class: "spacer" }),
    state.view === "crunchyroll" ? null : searchForm(),
    state.user
      ? h(
          "div",
          { class: "user" },
          h("span", {}, state.user.login),
          h("button", { class: "link", onclick: signOut }, "Sign out"),
        )
      : null,
  );
}

function statusChip(platform: Platform, status: AdblockStatus | null): HTMLElement {
  if (!status) {
    return platform === "kick"
      ? h("span", { class: "chip kick", title: "Kick doesn't put ads into the streams Streamlink plays" }, "Kick")
      : h("span", { class: "chip info" }, "Starting…");
  }
  return h(
    "span",
    { class: `chip ${status.level}`, title: status.detail },
    status.label,
    status.server ? ` · ${status.server}` : "",
  );
}

function playingBar(): HTMLElement | null {
  if (state.playing.size === 0) return null;
  return h(
    "section",
    { class: "playing" },
    ...[...state.playing.entries()].map(([id, p]) =>
      h(
        "div",
        { class: "playing-item" },
        h("strong", {}, p.channel),
        p.inApp ? h("span", { class: "chip info" }, "In StreamHub") : statusChip(p.platform, p.status),
        p.status && (p.status.adsCovered || p.status.adsGotThrough)
          ? h(
              "span",
              { class: "muted" },
              `${p.status.adsCovered} ads blocked · ${p.status.adsGotThrough} filtered`,
            )
          : null,
        p.inApp
          ? h("button", { class: "small push", onclick: () => player.expand() }, "Show")
          : null,
        state.settings.chatEnabled
          ? h("button", { class: `small${p.inApp ? "" : " push"}`, onclick: () => void openChat(p.platform, p.channel) }, "Chat")
          : null,
        h(
          "button",
          { class: `small${state.settings.chatEnabled || p.inApp ? "" : " push"}`, onclick: () => void stop(id) },
          "Stop",
        ),
      ),
    ),
  );
}

/** The Home tab: what's worth watching across every service, on one screen. */
function homeView(): HTMLElement {
  if (!ytChecked) void checkYtAccount();
  const kickNow = kickLive();
  const twitchNow = state.streams;
  // your follows live now, Twitch and Kick together, most watched first
  const live = [
    ...twitchNow.map((st) => ({ viewers: st.viewer_count, card: browse.twitchStreamCard(ctx, st) })),
    ...kickNow.map((k) => ({ viewers: k.viewers ?? 0, card: kickCard(k) })),
  ]
    .sort((a, b) => b.viewers - a.viewers)
    .slice(0, 10);
  const subs = yt.newFromSubs(ytCtx, 5);
  const history = recents();

  // pick up where you left off: the last thing you watched, if it can be watched now
  const last = history[0];
  const lastLive =
    last && last.platform === "twitch"
      ? twitchNow.find((st) => st.user_login.toLowerCase() === last.id.toLowerCase())
      : undefined;
  const lastKick = last && last.platform === "kick" ? kickNow.find((k) => k.slug === last.id.toLowerCase()) : undefined;
  const resume = (() => {
    if (!last) return null;
    if (lastLive) return { what: `${lastLive.user_name} is still live`, meta: `${lastLive.game_name} · ${lastLive.viewer_count.toLocaleString()} watching`, go: () => void watch("twitch", lastLive.user_login) };
    if (lastKick) return { what: `${lastKick.name} is still live`, meta: `${lastKick.category}${lastKick.viewers !== null ? ` · ${lastKick.viewers.toLocaleString()} watching` : ""}`, go: () => void watch("kick", lastKick.slug) };
    if (last.platform === "youtube") {
      const v = { id: last.id, title: last.title, channel: "", channelId: null, live: false, duration: "", published: "", views: "", avatar: null };
      return { what: last.title, meta: "YouTube · carry on where you stopped", go: () => watchYoutube(v) };
    }
    return null;
  })();
  const ago = (t: number) => {
    const m = Math.round((Date.now() - t) / 60_000);
    return m < 60 ? `${Math.max(1, m)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
  };

  const stat = (label: string, value: string) =>
    h("div", { class: "home-stat" }, h("span", { class: "muted" }, label), h("strong", {}, value));

  return h(
    "main",
    { class: "home" },
    h(
      "section",
      { class: "home-top" },
      resume
        ? h(
            "div",
            { class: "home-resume" },
            h("div", { class: "home-kicker" }, "Pick up where you left off"),
            h("h1", {}, resume.what),
            h("div", { class: "muted" }, `${resume.meta} · watched ${ago(last!.at)}`),
            h(
              "div",
              { class: "home-actions" },
              h(
                "button",
                {
                  class: "primary",
                  onclick: resume.go,
                  onmouseenter: () => homeHover(last!.platform, lastLive ? lastLive.user_login : last!.id),
                  onmouseleave: () => homeHover(last!.platform, null),
                },
                "Watch",
              ),
            ),
          )
        : h(
            "div",
            { class: "home-resume" },
            h("div", { class: "home-kicker" }, "Welcome back"),
            h("h1", {}, live.length ? "Your follows are live" : "Nothing playing yet"),
            h("div", { class: "muted" }, "What you watch shows up here, so you can jump back in."),
          ),
      h(
        "div",
        { class: "home-now" },
        h("strong", {}, "Right now"),
        state.user ? stat("Twitch follows live", String(twitchNow.length)) : null,
        state.kickFollowed.length || state.kickSlugs.length ? stat("Kick follows live", String(kickNow.length)) : null,
        subs ? stat("New YouTube videos today", String(subs.today)) : null,
        h(
          "div",
          { class: "home-adblock muted" },
          h("span", { class: `dot ${state.settings.proxyEnabled ? "on" : "off"}` }),
          state.settings.proxyEnabled ? "Twitch ad blocking on" : "Twitch ad blocking is off (Settings → Twitch)",
        ),
      ),
    ),
    h(
      "section",
      { class: "section" },
      h("h2", {}, "Live now from your follows"),
      live.length
        ? h("div", { class: "grid" }, ...live.map((l) => l.card))
        : h(
            "p",
            { class: "empty" },
            state.loading || state.kickLoading
              ? "Loading…"
              : state.user || state.kickFollowed.length
                ? "None of the channels you follow are live right now."
                : "Sign in to Twitch or Kick to see the channels you follow here.",
          ),
    ),
    subs
      ? h(
          "section",
          { class: "section" },
          h(
            "div",
            { class: "home-heading" },
            h("h2", {}, "New from your YouTube subscriptions"),
            h("button", { class: "link", onclick: () => { state.view = "youtube"; yt.go({ kind: "subs" }); render(); } }, "Open YouTube"),
          ),
          subs.row,
        )
      : null,
    history.length > 1
      ? h(
          "section",
          { class: "section" },
          h("h2", {}, "Recently watched"),
          h(
            "div",
            { class: "home-recent" },
            ...history.slice(0, 10).map((r) =>
              h(
                "button",
                {
                  class: `home-chip ${r.platform}`,
                  title: `${r.platform === "youtube" ? "YouTube" : r.platform === "kick" ? "Kick" : "Twitch"} · ${ago(r.at)}`,
                  onmouseenter: () => homeHover(r.platform, r.id),
                  onmouseleave: () => homeHover(r.platform, null),
                  onclick: () =>
                    r.platform === "youtube"
                      ? watchYoutube({ id: r.id, title: r.title, channel: "", channelId: null, live: false, duration: "", published: "", views: "", avatar: null })
                      : void watch(r.platform, r.id),
                },
                h("span", { class: "home-dot" }, (r.title[0] ?? "?").toUpperCase()),
                r.title,
              ),
            ),
          ),
        )
      : null,
  );
}

function liveView(): HTMLElement {
  const list =
    state.streams.length > 0
      ? h("div", { class: "grid" }, ...state.streams.map((st) => browse.twitchStreamCard(ctx, st)))
      : h("p", { class: "empty" }, state.loading ? "Loading…" : "None of the channels you follow are live right now.");
  return h(
    "main",
    {},
    h(
      "div",
      { class: "toolbar" },
      h("h1", {}, "Following · Live"),
      h("button", { class: "small", onclick: () => void refresh(), disabled: state.loading }, state.loading ? "Refreshing…" : "Refresh"),
    ),
    list,
  );
}

function kickCard(channel: KickChannel): HTMLElement {
  return h(
    "div",
    { class: "card-wrap" },
    h(
      "button",
      { class: "card", title: `Watch ${channel.name}`, onclick: () => void watch("kick", channel.slug) },
      h(
        "div",
        { class: "thumb" },
        channel.thumbnail
          ? h("img", {
              src: channel.thumbnail,
              alt: "",
              loading: "lazy",
              referrerpolicy: "no-referrer",
              // if Kick won't serve the thumbnail, show the channel's picture instead
              onerror: (e) => {
                const img = e.target as HTMLImageElement;
                if (channel.avatar && !img.dataset.fallback) {
                  img.dataset.fallback = "1";
                  img.src = channel.avatar;
                  img.classList.add("fallback");
                } else {
                  img.remove();
                }
              },
            })
          : channel.avatar
            ? h("img", { src: channel.avatar, alt: "", class: "fallback", referrerpolicy: "no-referrer" })
            : null,
        h("span", { class: "viewers kick" }, `● ${channel.viewers === null ? "Live" : channel.viewers.toLocaleString()}`),
      ),
      h("div", { class: "card-title" }, channel.title || "Untitled stream"),
      h("div", { class: "card-meta" }, h("strong", {}, channel.name), channel.category ? ` · ${channel.category}` : ""),
    ),

  );
}

function kickRow(slug: string, checked: KickChannel | undefined): HTMLElement {
  const f = state.kickFollowed.find((x) => x.slug === slug);
  const channel: KickChannel | undefined =
    checked ??
    (f
      ? { slug, name: f.name, live: false, title: "", category: "", viewers: null, thumbnail: null, avatar: f.avatar, startedAt: null, bio: null, followers: null, error: null }
      : undefined);
  const status = !channel
    ? state.kickLoading
      ? "Checking…"
      : ""
    : channel.error
      ? channel.error
      : "Offline";
  return h(
    "div",
    { class: "row" },
    channel?.avatar
      ? h("img", { class: "avatar", src: channel.avatar, alt: "", referrerpolicy: "no-referrer" })
      : h("span", { class: "avatar" }),
    h("strong", {}, channel?.name ?? slug),
    h("span", { class: channel?.error ? "row-error" : "muted" }, status),
    h(
      "span",
      { class: "muted push" },
      state.kickFollowed.some((f) => f.slug === slug) ? "Following" : "Added",
    ),
  );
}

function kickView(): HTMLElement {
  const bySlug = new Map(state.kickChannels.map((c) => [c.slug, c]));
  const live = kickLive();
  const liveSlugs = new Set(live.map((c) => c.slug));
  const all = allKickSlugs();
  const others = all.filter((slug) => !liveSlugs.has(slug));

  return h(
    "main",
    {},
    h(
      "div",
      { class: "toolbar" },
      h("h1", {}, "My Kick channels"),
      h(
        "button",
        { class: "small", onclick: () => void refreshKick(), disabled: state.kickLoading },
        state.kickLoading ? "Refreshing…" : "Refresh",
      ),
    ),
    state.kickError ? h("p", { class: "row-error" }, state.kickError) : null,
    all.length === 0
      ? h(
          "p",
          { class: "empty" },
          "No Kick channels yet. In Settings → Kick, sign in to Kick to see every channel you follow, or add channels yourself.",
        )
      : null,
    live.length > 0 ? h("div", { class: "grid" }, ...live.map(kickCard)) : null,
    live.length === 0 && all.length > 0 && !state.kickLoading
      ? h("p", { class: "empty" }, "None of your Kick channels are live right now.")
      : null,
    others.length > 0 ? h("h2", {}, "Offline") : null,
    others.length > 0 ? h("div", { class: "rows" }, ...others.map((slug) => kickRow(slug, bySlug.get(slug)))) : null,
  );
}

/** Settings → Kick: sign-in and the channels added by hand. */
function kickSettings(): HTMLElement[] {
  const account = state.kickAccount
    ? h(
        "div",
        { class: "kick-account" },
        state.kickAccount.avatar
          ? h("img", { class: "avatar", src: state.kickAccount.avatar, alt: "", referrerpolicy: "no-referrer" })
          : null,
        h("span", { class: "muted" }, "Signed in to Kick as "),
        h("strong", {}, state.kickAccount.username),
        h("span", { class: "muted" }, ` · ${state.kickFollowed.length} followed`),
        h("button", { class: "link", onclick: () => void kickSignOut() }, "Sign out"),
      )
    : h(
        "div",
        { class: "kick-account" },
        h("button", { class: "kick-signin", onclick: () => void kickSignIn() }, "Sign in to Kick"),
        h("span", { class: "muted" }, "to show every channel you follow, without adding them one by one"),
      );

  const input = h("input", {
    type: "text",
    placeholder: "Add Kick channels: names or kick.com links",
    spellcheck: "false",
  });
  const form = h(
    "form",
    {
      class: "add",
      onsubmit: (e) => {
        e.preventDefault();
        if (addKick(input.value)) input.value = "";
      },
    },
    input,
    h("button", { class: "small", type: "submit" }, "Add"),
  );


  const added = state.kickSlugs.length
    ? h(
        "div",
        { class: "rows" },
        ...state.kickSlugs.map((slug) => {
          const c = state.kickChannels.find((x) => x.slug === slug);
          return h(
            "div",
            { class: "row" },
            c?.avatar
              ? h("img", { class: "avatar", src: c.avatar, alt: "", referrerpolicy: "no-referrer" })
              : h("span", { class: "avatar" }),
            h("strong", {}, c?.name ?? slug),
            h("button", { class: "link push", onclick: () => removeKick(slug) }, "Remove"),
          );
        }),
      )
    : h("p", { class: "muted" }, "None yet.");

  return [
    h("h2", {}, "Kick"),
    account,
    state.kickError ? h("p", { class: "row-error" }, state.kickError) : h("span", {}),
    h("h3", {}, "Channels you added"),
    h("p", { class: "muted" }, "Kick channels to show under My channels even if you don't follow them (or aren't signed in)."),
    form,
    added,
  ];
}

function checkbox(label: string, help: string, key: keyof Settings): HTMLElement {
  return h(
    "label",
    { class: "check" },
    h("input", {
      type: "checkbox",
      checked: Boolean(state.settings[key]),
      onchange: (e) => {
        updateSettings({ [key]: (e.target as HTMLInputElement).checked } as Partial<Settings>);
        render();
      },
    }),
    h("span", {}, h("strong", {}, label), h("small", {}, help)),
  );
}

function textInput(label: string, key: "streamlinkPath" | "playerPath", placeholder: string): HTMLElement {
  return h(
    "label",
    { class: "field" },
    h("span", {}, label),
    h("input", {
      type: "text",
      value: state.settings[key],
      placeholder,
      spellcheck: "false",
      onchange: (e) => {
        updateSettings({ [key]: (e.target as HTMLInputElement).value.trim() });
        if (key === "streamlinkPath") void loadInfo();
      },
    }),
  );
}

type SettingsTab = "general" | "player" | "twitch" | "kick" | "youtube" | "crunchyroll" | "chat";

const SETTINGS_TABS: [SettingsTab, string][] = [
  ["general", "General"],
  ["player", "Player"],
  ["twitch", "Twitch"],
  ["kick", "Kick"],
  ["youtube", "YouTube"],
  ["crunchyroll", "Crunchyroll"],
  ["chat", "Chat"],
];

/** What StreamHub's player does when you go back to browsing (under Player and YouTube). */
function miniPlayerSelect(): HTMLElement {
  return select(
    "Small player",
    "miniPlayer",
    [
      ["corner", "Keep playing in a small player in the corner"],
      ["audio", "Off: hide the player, keep the sound playing"],
      ["pause", "Off: hide the player and pause it"],
    ],
    "What StreamHub's player does when you go back to browsing. Show, at the top of the page, brings it back.",
  );
}

function settingsView(): HTMLElement {
  const s = state.settings;
  const info = state.info;
  const quality = h(
    "select",
    { onchange: (e) => updateSettings({ quality: (e.target as HTMLSelectElement).value }) },
    ...QUALITIES.map((q) => h("option", { value: q, selected: q === s.quality }, q)),
  );
  const proxies = h("textarea", {
    rows: "5",
    spellcheck: "false",
    placeholder: (info?.defaultProxies ?? []).join("\n"),
    onchange: (e) =>
      updateSettings({
        proxies: (e.target as HTMLTextAreaElement).value
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean),
      }),
  });
  proxies.value = s.proxies.join("\n");

  return h(
    "main",
    { class: "settings" },
    h("h1", {}, "Settings"),
    h(
      "div",
      { class: "settings-layout" },
      h(
        "nav",
        { class: "settings-nav" },
        ...SETTINGS_TABS.map(([tab, label]) =>
          h(
            "button",
            {
              class: `settings-tab settings-tab-${tab}${state.settingsTab === tab ? " active" : ""}`,
              onclick: () => {
                state.settingsTab = tab;
                render();
              },
            },
            label,
          ),
        ),
      ),
      h(
        "div",
        { class: "settings-body" },
        ...(state.settingsTab === "general"
          ? [
          h("h2", {}, "Appearance"),
          select("Theme", "theme", [
            ["dark", "Dark"],
            ["light", "Light"],
            ["system", "Same as Windows"],
          ]),
          select(
            "When you close the window",
            "closeAction",
            [
              ["ask", "Ask each time"],
              ["tray", "Keep running in the tray"],
              ["quit", "Quit StreamHub"],
            ],
            "In the tray, StreamHub keeps sending live notifications and getting updates; open it again from the tray icon. Quitting stops it completely (a downloaded update installs then).",
          ),

          h("h2", {}, "Browse"),
          select("Stream language", "streamLanguage", LANGUAGES, "Top live streams and categories only show streams in this language."),

          h("h2", {}, "Notifications"),
          checkbox("Live notifications", "Notify me when a Twitch channel I follow or one of my Kick channels goes live.", "notifications"),
          s.notifications
            ? select(
                "Where they show",
                "notifyWhere",
                [
                  ["screen", "Corner of the screen, on top of everything"],
                  ["app", "Inside StreamHub (Windows' when it's not in front)"],
                  ["windows", "Windows notifications"],
                ],
                "On top of everything: a small card slides in at the bottom-right of your screen, over games, YouTube, Crunchyroll or anything else, even with StreamHub in the tray. Watch brings StreamHub forward and opens the stream.",
              )
            : null,
          s.notifications && notifyWhere() !== "windows"
            ? select(
                "Keep them on screen for",
                "notifySeconds",
                [
                  ["5", "5 seconds"],
                  ["8", "8 seconds"],
                  ["15", "15 seconds"],
                  ["30", "30 seconds"],
                  ["0", "Until I close them"],
                ],
                "Pointing at one pauses its timer.",
              )
            : null,
          s.notifications && notifyWhere() !== "windows"
            ? h(
                "div",
                { class: "row" },
                h(
                  "button",
                  {
                    onclick: () => {
                      const sample = [{ platform: "twitch" as const, channel: "", name: "Test notification", title: "This is how a channel going live shows up", game: "Just Chatting" }];
                      const seconds = Number(state.settings.notifySeconds ?? "8");
                      if (notifyWhere() === "screen") void invoke("toast_show", { payload: { items: sample, seconds } }).catch((e) => (state.error = String(e)));
                      else toasts.show(sample, seconds, () => {}, () => {});
                    },
                  },
                  "Show a test notification",
                ),
              )
            : null,
          s.notifications ? h("small", { class: "muted" }, lastNotice ? `Last one: ${lastNotice}` : "No channel has gone live since StreamHub started.") : null,

          h("h2", {}, "Updates"),
          checkbox("Check for updates", "Look for a new StreamHub version on GitHub when StreamHub starts, every 30 minutes and when you come back to it.", "checkUpdates"),
          checkbox(
            "Install updates automatically",
            "Download new versions in the background and install them when StreamHub restarts or you quit it. Not for the portable build.",
            "autoUpdate",
          ),
          checkbox("Show what's new after an update", "The first time StreamHub opens after an update, show what changed.", "showWhatsNew"),
          checkbox(
            "Get test builds",
            "Also offer test builds: new things to try before they're released. They install like updates (Restart to update). Turn it off to stay on releases: the next release then updates over the test build.",
            "testUpdates",
          ),
          h(
            "p",
            {},
            h("button", { class: "small", onclick: () => void checkUpdates(true) }, "Check now"),
            state.appVersion ? h("span", { class: "muted" }, `  You have StreamHub ${state.appVersion}.`) : null,
          ),

          h(
            "p",
            {},
            h(
              "button",
              {
                class: "link",
                onclick: () => {
                  state.settings = { ...DEFAULTS };
                  saveSettings(state.settings);
                  applyTheme(state.settings.theme);
                  browse.clearCache();
                  render();
                },
              },
              "Reset settings",
            ),
          ),
            ]
          : state.settingsTab === "player"
            ? [
                h("h2", {}, "Player"),
            select(
              "Play streams in",
              "playIn",
              [
                ["external", "My video player (VLC, mpv…)"],
                ["app", "StreamHub (beta)"],
              ],
              "StreamHub (beta): streams play inside StreamHub, with the same ad blocking.",
            ),
                miniPlayerSelect(),
            h("h2", {}, "Streamlink"),
            h(
              "p",
              { class: "muted" },
              info?.streamlink ? `Found: ${info.streamlink}` : "Streamlink wasn't found. Install it from streamlink.github.io or set its path.",
            ),
            textInput("Streamlink path (optional)", "streamlinkPath", "Found automatically"),
            textInput("Video player (optional)", "playerPath", "Streamlink's default (VLC)"),
            h("label", { class: "field" }, h("span", {}, "Quality"), quality),
            checkbox("Low latency", "Smaller delay, may buffer more often (Twitch).", "lowLatency"),
            select(
              "Smoother playback",
              "buffer",
              [
                ["normal", "Normal"],
                ["more", "More buffer (fewer stutters, a few seconds behind)"],
                ["most", "Most buffer (for unsteady connections)"],
              ],
              "Keeps more video buffered so short hiccups don't stutter. Not used with low latency.",
            ),
              ]
            : state.settingsTab === "twitch"
              ? [
            h("h2", {}, "Twitch ad blocking"),
            h(
              "p",
              { class: "muted" },
              info?.plugin
                ? `Plugin: ${info.plugin}${info.bundledPlugin ? " (bundled)" : ""}`
                : "The ad blocking plugin wasn't found. StreamHub won't play Twitch streams while it's missing.",
            ),
            checkbox("Block ads", "Play Twitch streams through ad-free proxies. If an ad gets through, StreamHub switches to the next proxy.", "proxyEnabled"),
            h("h3", {}, "Fewer ad breaks: sign in to Twitch"),
            h(
              "div",
              { class: "kick-account" },
              twitchPageSignedIn === null
                ? h("span", { class: "muted" }, "Checking…")
                : twitchPageSignedIn
                  ? h("span", { class: "muted" }, "Signed in to Twitch in StreamHub. ")
                  : h("button", { onclick: () => void twitchPageLogin() }, "Sign in on Twitch's page"),
              twitchPageSignedIn ? h("button", { class: "link", onclick: () => void twitchPageLogout() }, "Sign out") : null,
            ),
            h(
              "small",
              { class: "muted" },
              "StreamHub then also asks Twitch for the stream as you, the way twitch.tv does in your browser. Twitch often leaves the opening ad out for a signed-in viewer, so streams start at full quality straight away. A stream with an ad is still never played. Your sign-in stays in StreamHub's Twitch page and is only sent to Twitch.",
            ),
            checkbox(
              "Get streams ready ahead of time",
              "When StreamHub opens, it loads its hidden Twitch page and finds the ad-free stream of the first live channels you follow (and of a channel you point at), so they start straight away. StreamHub's own player only. Uses a little more memory and data while StreamHub is open; the page closes again after 15 minutes unused.",
              "twitchWarmUp",
            ),
            !s.proxyEnabled ? h("p", { class: "warning" }, "Ad blocking is off: Twitch streams will show ads.") : null,
            h("label", { class: "field" }, h("span", {}, "Proxies, one per line (empty: defaults)"), proxies),
            checkbox(
              "Direct through my VPN",
              "If no proxy works, play from Twitch directly. Only turn this on while a VPN in an ad-free country is connected.",
              "direct",
            ),
            checkbox(
              "Ad-free backup stream",
              "During an ad break, play a lower quality (usually 360p) ad-free stream instead of pausing. Needs the bundled plugin.",
              "backupStream",
            ),
            checkbox("Ad blocking badge", "Show the status in the corner of the player.", "badge"),
                ]
              : state.settingsTab === "kick"
                ? kickSettings()
                : state.settingsTab === "youtube"
                  ? [...ytSettings(), h("h2", {}, "Player"), miniPlayerSelect()]
                  : state.settingsTab === "crunchyroll"
                  ? [
                      h("h2", {}, "Crunchyroll"),
                      checkbox(
                        "Play episodes in a Crunchyroll window",
                        "Episodes open in their own window (Microsoft Edge without its address bar) instead of playing in the Crunchyroll tab. Sign in to Crunchyroll there once. Use it if an episode won't play in the tab.",
                        "crPlayInWindow",
                      ),
                      checkbox(
                        "Get Crunchyroll ready when you point at its tab",
                        "Rest the pointer on the Crunchyroll tab and crunchyroll.com starts loading out of sight, so it's there when you click. It's closed again after a minute if you don't open the tab.",
                        "crWarmUp",
                      ),
                      checkbox(
                        "Close Crunchyroll when you leave its tab",
                        "When you switch to another StreamHub tab, Crunchyroll's tabs are closed to free their memory (an episode playing stops; Crunchyroll remembers where you were). Back on the Crunchyroll tab, they open again at the same pages. Off: they stay open and keep playing in the background.",
                        "crCloseHidden",
                      ),
                    ]
                  : [
              h("h2", {}, "Chat"),
              checkbox("Chat", "Add a Chat button to playing streams.", "chatEnabled"),
              !s.chatEnabled
                ? null
                : h(
                "label",
                { class: "field" },
                h("span", {}, "Open chat in"),
                h(
                  "select",
                  {
                    onchange: (e) =>
                      updateSettings({ chatProvider: (e.target as HTMLSelectElement).value as Settings["chatProvider"] }),
                  },
                  ...(
                    [
                      ["panel", "StreamHub (right side)"],
                      ["browser", "My default browser"],
                      ["chatterino", "Chatterino (Twitch; Kick chat stays in StreamHub)"],
                    ] as const
                  ).map(([value, label]) => h("option", { value, selected: s.chatProvider === value }, label)),
                ),
              ),
              s.chatEnabled
                ? checkbox("Open chat with the stream", "Open the channel's chat when a stream starts.", "chatAutoOpen")
                : null,
                    ]),
      ),
    ),
  );
}

function signInView(): HTMLElement {
  return h(
    "main",
    { class: "signin" },
    h("h1", {}, "Ad-free Twitch, through Streamlink"),
    h("p", { class: "muted" }, "Sign in with Twitch to see the channels you follow."),
    h("button", { class: "primary", onclick: () => void signIn() }, "Sign in with Twitch"),
  );
}

// ---- update check ----

const DISMISSED_KEY = "streamhub.update.dismissed";
const UPDATE_EVERY_MS = 30 * 60 * 1000;
let lastUpdateCheck = 0;
/** The update banner's "What's new" is open. */
let notesOpen = false;

// ---- what's new after an update ----

const WHATS_NEW_SEEN_KEY = "streamhub.whatsNew.seen";
/** This copy, just updated: what's new in it (until it's closed). */
let justUpdated: Update | null = null;

async function checkWhatsNew() {
  const v = state.appVersion;
  if (!v || state.settings.showWhatsNew === false || localStorage.getItem(WHATS_NEW_SEEN_KEY) === v) return;
  try {
    const res = await fetch(`https://api.github.com/repos/DannyDarth/StreamHub/releases/tags/streamhub-windows-v${v}`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!res.ok) return;
    const release = (await res.json()) as { html_url: string; body?: string | null };
    const notes = whatsNew(release.body);
    if (!notes) {
      localStorage.setItem(WHATS_NEW_SEEN_KEY, v);
      return;
    }
    justUpdated = { version: v, url: release.html_url, test: v.includes("-test."), notes };
    render();
  } catch {
    // offline: next start
  }
}

function whatsNewBanner(): HTMLElement | null {
  const u = justUpdated;
  if (!u || state.settings.showWhatsNew === false) return null;
  const close = () => {
    localStorage.setItem(WHATS_NEW_SEEN_KEY, u.version);
    justUpdated = null;
    render();
  };
  const open = notesOpen;
  notesOpen = true;
  const panel = whatsNewPanel(u);
  notesOpen = open;
  return h(
    "div",
    { class: "banner update" },
    h("span", {}, h("strong", {}, `${u.test ? "Test build" : "StreamHub"} ${u.version}`), ": what's new"),
    h("button", { class: "small primary-small", onclick: close }, "Got it"),
    panel,
  );
}

/** "What's new": the release notes (headings, bullet points, bold). */
function whatsNewButton(u: Update): HTMLElement | string {
  if (!u.notes) return "";
  return h(
    "button",
    {
      class: "link",
      onclick: () => {
        notesOpen = !notesOpen;
        render();
      },
    },
    notesOpen ? "Hide what's new" : "What's new",
  );
}

function inlineMd(text: string): (HTMLElement | string)[] {
  return text.split(/\*\*(.+?)\*\*/).map((part, i) => (i % 2 ? h("strong", {}, part) : part));
}

function whatsNewPanel(u: Update): HTMLElement | string {
  if (!u.notes || !notesOpen) return "";
  const out: HTMLElement[] = [];
  let list: HTMLElement | null = null;
  for (const line of u.notes.split("\n")) {
    if (line.startsWith("- ")) {
      if (!list) out.push((list = h("ul", {})));
      list.appendChild(h("li", {}, ...inlineMd(line.slice(2))));
      continue;
    }
    list = null;
    if (line.startsWith("## ")) out.push(h("h4", {}, line.slice(3)));
    else if (line.trim()) out.push(h("p", {}, ...inlineMd(line)));
  }
  return h("div", { class: "update-notes" }, ...out);
}

function updateBanner(): HTMLElement | null {
  const u = state.update;
  if (u && state.updateReady === u.version) {
    // "Later" hides it until the next version (it still installs when you quit StreamHub)
    if (localStorage.getItem(DISMISSED_KEY) === `ready:${u.version}`) return null;
    return h(
      "div",
      { class: "banner update" },
      h("span", {}, h("strong", {}, `${u.test ? "Test build" : "StreamHub"} ${u.version} is ready`), ". It installs when you quit StreamHub (tray → Quit), or now:"),
      h(
        "button",
        {
          class: "small primary-small",
          onclick: () =>
            void invoke("restart_to_update").catch((e) => {
              state.error = String(e);
              render();
            }),
        },
        "Restart to update",
      ),
      h(
        "button",
        {
          class: "link",
          onclick: () => {
            localStorage.setItem(DISMISSED_KEY, `ready:${u.version}`);
            render();
          },
        },
        "Later",
      ),
      whatsNewButton(u),
      whatsNewPanel(u),
    );
  }
  if (!u || localStorage.getItem(DISMISSED_KEY) === u.version) return null;
  return h(
    "div",
    { class: "banner update" },
    h("span", {}, h("strong", {}, `${u.test ? "Test build" : "StreamHub"} ${u.version} is available`), ` (you have ${state.appVersion}).`),
    h(
      "button",
      { class: "small primary-small", onclick: () => void invoke("open_release_page", { url: u.url }) },
      "Download",
    ),
    h(
      "button",
      {
        class: "link",
        onclick: () => {
          localStorage.setItem(DISMISSED_KEY, u.version);
          render();
        },
      },
      "Later",
    ),
    whatsNewButton(u),
    whatsNewPanel(u),
  );
}

async function checkUpdates(manual = false) {
  if (!state.settings.checkUpdates && !manual) return;
  lastUpdateCheck = Date.now();
  try {
    state.appVersion ||= await getVersion();
    const update = await checkForUpdate(state.appVersion, state.settings.testUpdates === true);
    const isNew = update && update.version !== state.update?.version;
    state.update = update;
    if (update && state.settings.autoUpdate && !state.updateReady && state.updateDownloading !== update.version) {
      void autoUpdate(update.version);
    }
    if (manual && !update) {
      // goes away by itself after a few seconds
      const message = `StreamHub ${state.appVersion} is the newest version.`;
      state.message = message;
      window.setTimeout(() => {
        if (state.message === message) {
          state.message = "";
          render();
        }
      }, 6000);
    }
    if (manual && update) localStorage.removeItem(DISMISSED_KEY);
    if (isNew && localStorage.getItem(DISMISSED_KEY) !== update.version) {
      let granted = await isPermissionGranted();
      if (!granted) granted = (await requestPermission()) === "granted";
      if (granted)
        sendNotification({
          title: `${update.test ? "Test build" : "StreamHub"} ${update.version} is available`,
          body: (update.notes.split("\n").find((l) => l.startsWith("- "))?.slice(2).replace(/\*\*/g, "") ?? "") ||
            "Open StreamHub to download it.",
        });
    }
  } catch (e) {
    if (manual) state.error = `Couldn't check for updates: ${String(e)}`;
  }
  render();
}

let updateSupported: boolean | null = null;

/** Download the new version in the background (installed copies only). */
async function autoUpdate(version: string) {
  updateSupported ??= await invoke<boolean>("update_supported").catch(() => false);
  if (!updateSupported) return;
  state.updateDownloading = version;
  try {
    await invoke("download_update", { version });
    state.updateReady = version;
  } catch (e) {
    // the "Download" banner stays as the way to update
    console.warn("Automatic update failed:", e);
  } finally {
    state.updateDownloading = "";
    render();
  }
}

/** Put the section's sub-navigation on top of a page. */
function withSubnav(site: Platform, page: HTMLElement): HTMLElement {
  const main = page.tagName === "MAIN" ? page : h("main", {}, page);
  main.prepend(subnav(site));
  return main;
}

let currentBody: HTMLElement | null = null;
let currentView: View | null = null;

let ytPageWarmed = false;

function render() {
  // YouTube's video page loads in the background once the YouTube tab is opened (not at startup,
  // so it takes no memory when YouTube isn't used)
  // whether you're signed in on Twitch's page: asked when Settings is opened (it loads the page)
  if (state.view === "settings" && twitchPageSignedIn === null && !twitchPageChecking) {
    twitchPageChecking = true;
    checkTwitchPage();
  }
  // (each time the YouTube tab is opened; it's closed when you leave the tab)
  if (state.view === "youtube" && !ytPageWarmed) {
    ytPageWarmed = true;
    void invoke("yw_preload").catch(() => {});
  } else if (state.view !== "youtube" && ytPageWarmed) {
    ytPageWarmed = false;
    void invoke("yw_hide").catch(() => {});
  }
  // don't rebuild a form while the user is typing in it
  const active = document.activeElement;
  const searchFocused = active instanceof HTMLInputElement && active.id === "search";
  const caret = searchFocused ? active.selectionStart : null;
  const editing =
    currentView === state.view &&
    (state.view === "settings" || state.view === "kick") &&
    active instanceof HTMLElement &&
    ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName) &&
    Boolean(currentBody?.contains(active));
  const body =
    editing && currentBody
      ? currentBody
      : state.view === "home"
        ? homeView()
        : state.view === "settings"
        ? settingsView()
        : state.view === "crunchyroll"
          ? crunchyrollView()
          : state.view === "youtube"
          ? (() => {
              const main = h("main", {}, yt.content(ytCtx));
              main.prepend(ytSubnav());
              return main;
            })()
          : state.view === "kick"
          ? withSubnav("kick", browse.kickContent(ctx) ?? kickView())
          : state.user
            ? withSubnav("twitch", browse.twitchContent(ctx) ?? liveView())
            : signInView();
  document.body.classList.toggle("with-chat", Boolean(state.chat));
  const chatBar = state.chat
    ? h(
        "div",
        { class: "chat-bar" },
        h("span", { class: `chip ${state.chat.platform === "kick" ? "kick" : "info"}` }, state.chat.platform === "kick" ? "Kick" : "Twitch"),
        h("strong", {}, `${state.chat.channel} chat`),
        h("button", { class: "chat-close", title: "Close chat", onclick: () => void closeChat() }, "×"),
      )
    : null;
  // rebuilding the page keeps the scroll position (a feed growing while it's scrolled)
  const scroll = currentView === state.view ? window.scrollY : null;
  currentBody = body;
  currentView = state.view;
  app.replaceChildren(
    header(),
    state.error ? h("div", { class: "banner error" }, state.error) : "",
    state.message
      ? h(
          "div",
          { class: "banner message" },
          h("span", {}, state.message),
          h(
            "button",
            {
              class: "link banner-close",
              title: "Close",
              "aria-label": "Close",
              onclick: () => {
                state.message = "";
                render();
              },
            },
            "✕",
          ),
        )
      : "",
    updateBanner() ?? whatsNewBanner() ?? "",
    playingBar() ?? "",
    body,
    chatBar ?? "",
  );
  if (scroll !== null && window.scrollY !== scroll) window.scrollTo(0, scroll);
  if (searchFocused) {
    const search = document.getElementById("search") as HTMLInputElement | null;
    search?.focus();
    if (search && caret !== null) search.setSelectionRange(caret, caret);
  }
}

// ---- events from the Rust side ----

void listen<StatusEvent>("adblock-status", ({ payload }) => {
  const p = state.playing.get(payload.id);
  if (p) {
    p.status = payload.status;
    render();
  }
});

void listen<EndedEvent>("stream-ended", ({ payload }) => {
  const p = state.playing.get(payload.id);
  if (p) closeChatOf(p.platform, p.channel);
  state.playing.delete(payload.id);
  if (payload.error) state.error = `${payload.channel}: ${payload.error}`;
  render();
});

window.setInterval(() => {
  void refresh();
  void refreshKick();
}, REFRESH_MS);
// Watch / "+N more" on a floating notification (toast_window.rs brought StreamHub forward)
void listen<{ kind: string; platform?: "twitch" | "kick"; channel?: string }>("toast-action", (e) => {
  const a = e.payload;
  if (a.kind === "watch" && a.platform && a.channel) void watch(a.platform, a.channel);
  else if (a.kind === "more") {
    state.view = "home";
    render();
  }
});
void listen("youtube-login-closed", async () => {
  state.message = "";
  yt.clearCache();
  await checkYtAccount();
  if (!state.ytAccount) state.error = "Not signed in to YouTube. Sign in on Google's page, then close the window.";
  render();
});

// a YouTube link opened from another app (the browser extension, streamhub://)
void listen<string>("open-link", (e) => openYoutubeLink(e.payload));
void invoke<string | null>("take_launch_link").then((url) => {
  if (url) openYoutubeLink(url);
});

void listen("kick-login-closed", async () => {
  state.message = "";
  kickSignedOut = false;
  await checkKickAccount();
  if (!state.kickAccount) state.kickError = "Not signed in to Kick. Sign in on kick.com, then close the window.";
  await refreshKick();
});

player.init({
  settings: () => state.settings,
  closed: (id, error) => {
    const p = state.playing.get(id);
    if (p) closeChatOf(p.platform, p.channel);
    state.playing.delete(id);
    if (error) state.error = `${p?.channel ?? "Stream"}: ${error}`;
    render();
  },
  openExternal: (platform, channel) => void watch(platform, channel, "external"),
  chatEnabled: () => state.settings.chatEnabled,
  openChat: (platform, channel) => void openChat(platform, channel),
  closeChat: () => {
    if (state.chat) void closeChat();
  },
});

applyTheme(state.settings.theme);
followSystemTheme(() => state.settings.theme);
void start();
// Kick: show the last results at once, then check the account and refresh at the same time
loadKickCache();
void checkKickAccount();
void refreshKick();
try {
  if (localStorage.getItem("streamhub.youtube.used")) void checkYtAccount();
} catch {
  // storage unavailable
}
void getVersion().then((v) => {
  state.appVersion = v;
  void checkUpdates();
  void checkWhatsNew();
});
window.setInterval(() => void checkUpdates(), UPDATE_EVERY_MS);
// coming back to StreamHub after a while also looks for a new version
window.addEventListener("focus", () => {
  if (state.appVersion && Date.now() - lastUpdateCheck > 10 * 60 * 1000) void checkUpdates();
});
