export type Level = "ok" | "info" | "warn";

/** Sent by the Rust side (adblock::Status). */
export interface AdblockStatus {
  level: Level;
  label: string;
  detail: string;
  server: string | null;
  adsCovered: number;
  adsGotThrough: number;
}

export interface StatusEvent {
  id: number;
  channel: string;
  status: AdblockStatus;
}

export interface EndedEvent {
  id: number;
  channel: string;
  code: number | null;
  error: string | null;
}

export interface StreamlinkInfo {
  streamlink: string | null;
  plugin: string | null;
  bundledPlugin: boolean;
  defaultProxies: string[];
}

/** Passed to the `watch` command (streamlink::WatchSettings). */
export interface Settings {
  streamlinkPath: string;
  playerPath: string;
  quality: string;
  lowLatency: boolean;
  proxyEnabled: boolean;
  proxies: string[];
  direct: boolean;
  backupStream: boolean;
  badge: boolean;
  notifications: boolean;
  /** Live notifications inside StreamHub's window (Windows' when it's in the tray). */
  notifyInApp: boolean;
  /** How long they stay: "5" | "8" | "15" | "30" seconds, "0" until closed. */
  notifySeconds: string;
  /** Where they show: "screen" (floating, on top of everything), "app" or "windows". */
  notifyWhere: string;
  chatEnabled: boolean;
  chatProvider: ChatProvider;
  chatAutoOpen: boolean;
  theme: "dark" | "light" | "system";
  /** Smoother playback: how much video Streamlink keeps buffered. */
  buffer: "normal" | "more" | "most";
  /** Browse pages: only streams in this language ("" = all). */
  streamLanguage: string;
  /** Look for a new StreamHub version on GitHub. */
  checkUpdates: boolean;
  /** Download new versions and install them when StreamHub restarts or quits. */
  autoUpdate: boolean;
  /** Updates: test builds are offered too (and installed, with autoUpdate). */
  testUpdates: boolean;
  /** After an update, show what's new in it (once). */
  showWhatsNew: boolean;
  /** The window's X: "ask" (default), "tray" (keep running in the tray) or "quit". */
  closeAction: string;
  /** Where streams play: the user's video player, or StreamHub's own player. */
  playIn: "external" | "app";
  /** StreamHub's player, when you go back to browsing: a small player in the corner, hidden with
   * the sound playing, or hidden and paused. */
  miniPlayer: "corner" | "audio" | "pause";
  /** YouTube: what to do with each SponsorBlock category. */
  sbActions: Record<string, "skip" | "show" | "off">;
  /** Look up SponsorBlock segments for videos as they show on screen. */
  sbAhead: boolean;
  /** Home doesn't recommend videos you've finished (90%+). */
  ytHideFinished: boolean;
  /** Hide videos YouTube files under News & Politics (and their channels). */
  ytHideNewsCategory: boolean;
  /** YouTube: the audio language when a video has several (dubs): a language code, or "original". */
  audioLanguage: string;
  /** YouTube: add the videos watched in StreamHub to the YouTube watch history (signed in). */
  ytAddToHistory: boolean;
  /** YouTube: show the video's comments beside it. */
  ytComments: boolean;
  /** YouTube: hide videos YouTube labels as made with AI (Home, Shorts, Subscriptions, search, channels). */
  ytHideAi: boolean;
  /** YouTube: hide videos whose title has one of these words (comma-separated). */
  ytHiddenWords: string;
  /** YouTube: hide videos about the news, the weather or politics (by title and channel). */
  ytHideNews: boolean;
  /** YouTube's pages: block ads with Brave's engine and uBlock Origin's lists (StreamHub's own
   * ad removal runs either way). */
  ytBraveAdblock: boolean;
  /** Twitch: get the hidden Twitch page and likely streams ready ahead of time (in-app player). */
  twitchWarmUp: boolean;
  /** YouTube: videos play on YouTube's own page (ads blocked) instead of StreamHub's player. */
  ytPlayOnPage: boolean;
  /** YouTube: English only (Home, Shorts, Subscriptions, search). */
  ytShortsEnglish: boolean;
  /** YouTube: channels hidden everywhere. */
  ytHiddenChannels: { id: string; name: string }[];
  /** YouTube: pointing at a video gets it ready (YouTube's page loads, SponsorBlock is looked up). */
  ytWarmUp: boolean;
  /** Crunchyroll: episodes play in a Crunchyroll window (Edge app mode) instead of the tab. */
  crPlayInWindow: boolean;
  /** Crunchyroll: pointing at its tab opens crunchyroll.com out of sight, ready to show. */
  crWarmUp: boolean;
  /** Crunchyroll: its tabs are closed (memory freed) when you leave the Crunchyroll tab. */
  crCloseHidden: boolean;
}

export type ChatProvider = "panel" | "browser" | "chatterino";

export interface TwitchUser {
  id: string;
  login: string;
}

export interface LiveStream {
  id: string;
  user_id: string;
  user_login: string;
  user_name: string;
  game_name: string;
  title: string;
  viewer_count: number;
  started_at: string;
  thumbnail_url: string;
}

export type Platform = "twitch" | "kick" | "youtube";

/** Sent by the Rust side (kick::KickChannel). */
export interface KickChannel {
  slug: string;
  name: string;
  live: boolean;
  title: string;
  category: string;
  viewers: number | null;
  thumbnail: string | null;
  avatar: string | null;
  startedAt: string | null;
  bio: string | null;
  followers: number | null;
  error: string | null;
}

/** Helix /search/channels */
export interface TwitchChannelResult {
  id: string;
  broadcaster_login: string;
  display_name: string;
  is_live: boolean;
  game_name: string;
  title: string;
  thumbnail_url: string;
}

/** Helix /games and /search/categories */
export interface TwitchGame {
  id: string;
  name: string;
  box_art_url: string;
}

/** Helix /users */
export interface TwitchProfile {
  id: string;
  login: string;
  display_name: string;
  description: string;
  profile_image_url: string;
  offline_image_url: string;
}

export interface KickCategory {
  slug: string;
  name: string;
  image: string | null;
  viewers: number | null;
}

export interface KickStream {
  slug: string;
  name: string;
  title: string;
  viewers: number | null;
  thumbnail: string | null;
  category: string;
  avatar?: string | null;
}

/** A channel the signed-in Kick account follows (kick::FOLLOWED). */
export interface KickFollowed {
  slug: string;
  name: string;
  live: boolean;
  viewers: number | null;
  title: string;
  category: string;
  avatar: string | null;
  thumbnail?: string | null;
}

export interface KickAccount {
  username: string;
  avatar: string | null;
}
