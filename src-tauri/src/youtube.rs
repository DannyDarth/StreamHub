//! YouTube: sign-in, subscriptions feed, search and channel pages.
//!
//! Like Kick, the data comes from a hidden youtube.com page, using YouTube's own web API
//! (InnerTube, unofficial) with the session of the sign-in window: you sign in on YouTube's own
//! page, StreamHub never sees the password. The hidden page has no access to StreamHub's
//! commands: its script hands results back by navigating to a special URL that StreamHub cancels
//! and reads. Videos are played by `ytdlp.rs` (no ads) with SponsorBlock in the player.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::Value;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;

const FETCHER: &str = "youtube-fetcher";
const PAGE: &str = "https://www.youtube.com/robots.txt";
const RESULT_HOST: &str = "streamhub-youtube.invalid";

pub struct YoutubeFetcher {
    next_id: AtomicU64,
    ready: tokio::sync::watch::Sender<bool>,
    pending: Mutex<HashMap<u64, oneshot::Sender<String>>>,
}

impl Default for YoutubeFetcher {
    fn default() -> Self {
        Self {
            next_id: AtomicU64::new(0),
            ready: tokio::sync::watch::channel(false).0,
            pending: Mutex::new(HashMap::new()),
        }
    }
}

/// Helpers for every script: YouTube's web API, the signed-in session's auth header, and a walker
/// that collects videos and channels from YouTube's (deeply nested, often changing) responses.
const WRAPPER: &str = r#"
(async () => {
  const VERSION = "2.20251120.01.00";
  const context = { client: { clientName: "WEB", clientVersion: VERSION, hl: "en", gl: "US" } };
  const cookie = (name) => {
    const m = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]+)"));
    return m ? decodeURIComponent(m[1]) : null;
  };
  const auth = async () => {
    const sid = cookie("SAPISID") || cookie("__Secure-3PAPISID");
    if (!sid) return null;
    const ts = Math.floor(Date.now() / 1000);
    const hash = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(`${ts} ${sid} https://www.youtube.com`));
    return `SAPISIDHASH ${ts}_${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  };
  const api = async (endpoint, body, signedIn) => {
    const headers = {
      "Content-Type": "application/json",
      "X-Origin": "https://www.youtube.com",
      "X-Youtube-Client-Name": "1",
      "X-Youtube-Client-Version": VERSION,
    };
    if (signedIn) {
      const a = await auth();
      if (!a) return { status: 401 };
      headers.Authorization = a;
      headers["X-Goog-AuthUser"] = "0";
    }
    const res = await fetch(`/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: "POST",
      headers,
      credentials: "include",
      body: JSON.stringify({ context, ...body }),
    });
    if (!res.ok) return { status: res.status };
    return { status: 200, data: await res.json() };
  };
  const text = (t) => (!t ? "" : typeof t === "string" ? t : t.simpleText || t.content || (t.runs || []).map((r) => r.text).join("") || "");
  const firstId = (node, prefix) => {
    let found = null;
    const walk = (n) => {
      if (found || !n || typeof n !== "object") return;
      if (n.browseEndpoint && typeof n.browseEndpoint.browseId === "string" && n.browseEndpoint.browseId.startsWith(prefix)) {
        found = n.browseEndpoint.browseId;
        return;
      }
      for (const k in n) walk(n[k]);
    };
    walk(node);
    return found;
  };
  const firstThumb = (node) => {
    let found = null;
    const walk = (n) => {
      if (found || !n || typeof n !== "object") return;
      if (Array.isArray(n.thumbnails) && n.thumbnails.length) {
        const t = n.thumbnails[n.thumbnails.length - 1].url || "";
        found = t.startsWith("//") ? "https:" + t : t;
        return;
      }
      if (Array.isArray(n.sources) && n.sources.length && n.sources[0].url) {
        found = n.sources[n.sources.length - 1].url;
        return;
      }
      for (const k in n) walk(n[k]);
    };
    walk(node);
    return found;
  };
  const collect = (root) => {
    const videos = [];
    const channels = [];
    const seenV = new Set();
    const seenC = new Set();
    const walk = (n) => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      const v = n.videoRenderer || n.gridVideoRenderer || n.compactVideoRenderer || n.playlistVideoRenderer;
      if (v && v.videoId && !seenV.has(v.videoId)) {
        seenV.add(v.videoId);
        const badges = JSON.stringify(v.badges || []) + JSON.stringify(v.thumbnailOverlays || []);
        const live = /LIVE/.test(badges) || /watching/i.test(text(v.viewCountText));
        const owner = v.ownerText || v.longBylineText || v.shortBylineText;
        videos.push({
          id: v.videoId,
          title: text(v.title),
          channel: text(owner),
          channelId: firstId(owner, "UC"),
          live,
          duration: text(v.lengthText) || "",
          published: text(v.publishedTimeText),
          views: text(v.shortViewCountText) || text(v.viewCountText) || (text(v.videoInfo).split(/\s*[•·]\s*/)[0] || ""),
          avatar: firstThumb(v.channelThumbnailSupportedRenderers || v.channelThumbnail || null),
          // how far you got (on any device), from YouTube's red progress bar on the thumbnail
          resume: Number((badges.match(/"percentDurationWatched":(\d+)/) || [])[1] || 0),
        });
      }
      const l = n.lockupViewModel;
      if (l && l.contentId && /VIDEO/.test(String(l.contentType || "")) && !seenV.has(l.contentId)) {
        seenV.add(l.contentId);
        const meta = (l.metadata && l.metadata.lockupMetadataViewModel) || {};
        const rows = ((meta.metadata && meta.metadata.contentMetadataViewModel && meta.metadata.contentMetadataViewModel.metadataRows) || [])
          .map((r) => (r.metadataParts || []).map((p) => text(p.text)).filter(Boolean));
        const flat = JSON.stringify(l.contentImage || {});
        const badgeTexts = [...flat.matchAll(/"thumbnailBadgeViewModel":\{"text":"([^"]*)"/g)].map((m) => m[1]);
        const live = /LIVE/.test(flat) || rows.flat().some((t) => /watching/i.test(t));
        videos.push({
          id: l.contentId,
          title: text(meta.title),
          channel: (rows[0] || [])[0] || "",
          channelId: firstId(meta, "UC"),
          live,
          duration: live ? "" : badgeTexts.find((t) => /^\d+(:\d+)+$/.test(t)) || "",
          published: (rows[1] || []).find((t) => /ago|Streamed|Scheduled|Premieres/i.test(t)) || "",
          views: (rows[1] || []).find((t) => /view|watching/i.test(t)) || "",
          avatar: firstThumb(meta.image || null),
          resume: Number((flat.match(/"startPercent":(\d+)/) || [])[1] || 0),
        });
      }
      const c = n.channelRenderer || n.gridChannelRenderer;
      if (c && c.channelId && !seenC.has(c.channelId)) {
        seenC.add(c.channelId);
        channels.push({
          id: c.channelId,
          name: text(c.title),
          avatar: firstThumb(c.thumbnail),
          subscribers: text(c.videoCountText) || text(c.subscriberCountText),
        });
      }
      for (const k in n) if (k !== "frameworkUpdates") walk(n[k]);
    };
    walk(root);
    return { videos, channels };
  };
  // The token for the next page of a feed (YouTube's "continuation"), or null at the end
  const nextPage = (root) => {
    let token = null;
    const walk = (n) => {
      if (!n || typeof n !== "object") return;
      // the token sits in the continuation item's endpoint, sometimes wrapped in a
      // commandExecutorCommand, so look anywhere inside it
      if (n.continuationItemRenderer) {
        const m = JSON.stringify(n.continuationItemRenderer).match(/"continuationCommand":\{"token":"([^"]+)"/);
        if (m) token = m[1];
        return;
      }
      for (const k in n) if (k !== "frameworkUpdates") walk(n[k]);
    };
    walk(root);
    return token;
  };
  let result;
  try {
    result = await (async () => {
__BODY__
    })();
  } catch (e) {
    result = { status: 0, error: String(e) };
  }
  location.href = "https://__HOST__/yt?id=__ID__&data=" + encodeURIComponent(JSON.stringify(result));
})();
"#;

const ACCOUNT: &str = r#"
  const r = await api("account/account_menu", {}, true);
  if (r.status !== 200) return { status: r.status };
  let name = "", photo = null;
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (n.activeAccountHeaderRenderer) {
      name = text(n.activeAccountHeaderRenderer.accountName);
      photo = firstThumb(n.activeAccountHeaderRenderer.accountPhoto);
      return;
    }
    for (const k in n) walk(n[k]);
  };
  walk(r.data);
  if (!name) return { status: 401 };
  return { status: 200, items: { name, avatar: photo } };
"#;

const FEED: &str = r#"
  const token = __TOKEN__;
  const r = await api("browse", token ? { continuation: token } : { browseId: "FEsubscriptions" }, true);
  if (r.status !== 200) return { status: r.status };
  const { videos } = collect(r.data);
  if (!token && !videos.length && /signInEndpoint|Sign in/.test(JSON.stringify(r.data).slice(0, 20000))) return { status: 401 };
  return { status: 200, items: { videos, next: nextPage(r.data) } };
"#;

/// Your YouTube watch history, a page at a time, each video with the day YouTube files it under.
const HISTORY: &str = r#"
  const token = __TOKEN__;
  const r = await api("browse", token ? { continuation: token } : { browseId: "FEhistory" }, true);
  if (r.status !== 200) return { status: r.status };
  const videos = [];
  const seen = new Set();
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    const section = n.itemSectionRenderer;
    if (section) {
      const header = section.header || {};
      const day = text((header.itemSectionHeaderRenderer || {}).title)
        || (JSON.stringify(header).match(/"(?:title|content)":"([^"]+)"/) || [])[1] || "";
      // item by item, to keep each video's "Remove from watch history" token
      for (const item of section.contents || []) {
        const v = collect(item).videos[0];
        if (!v || seen.has(v.id)) continue;
        seen.add(v.id);
        const json = JSON.stringify(item);
        const remove = (json.match(/Remove from (?:watch )?history[^]{0,600}?"feedbackToken":"([^"]+)"/i)
          || json.match(/"feedbackEndpoint":\{"feedbackToken":"([^"]+)"/) || [])[1] || null;
        videos.push({ ...v, day, remove });
      }
      return;
    }
    for (const k in n) if (k !== "frameworkUpdates") walk(n[k]);
  };
  walk(r.data);
  if (!videos.length) for (const v of collect(r.data).videos) if (!seen.has(v.id)) { seen.add(v.id); videos.push({ ...v, day: "" }); }
  if (!token && !videos.length && /signInEndpoint|Sign in/.test(JSON.stringify(r.data).slice(0, 20000))) return { status: 401 };
  return { status: 200, items: { videos, next: nextPage(r.data) } };
"#;

/// Add a video you're watching in StreamHub to your YouTube watch history, the way YouTube's player
/// does (the playback report YouTube's player sends, like yt-dlp's --mark-watched). Nothing else
/// is sent: no ads are requested.
const MARK_WATCHED: &str = r#"
  const videoId = __VIDEO__;
  const r = await api("player", { videoId, contentCheckOk: true, racyCheckOk: true }, true);
  if (r.status !== 200) return { status: r.status };
  const tracking = (r.data.playbackTracking || {}).videostatsPlaybackUrl || {};
  const base = tracking.baseUrl || "";
  if (!/^https:\/\/s\.youtube\.com\/api\/stats\/playback\?/.test(base)) return { status: 404, error: "No history report for this video" };
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const cpn = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => letters[b & 63]).join("");
  await fetch(`${base}&ver=2&cpn=${cpn}`, { credentials: "include", mode: "no-cors" });
  return { status: 200, items: true };
"#;

/// A video's comments, a page at a time (top comments first): `{ comments, next, count, off }`.
const COMMENTS: &str = r#"
  const signedIn = Boolean(cookie("SAPISID") || cookie("__Secure-3PAPISID"));
  let token = __TOKEN__;
  let count = "";
  let create = null;
  if (!token) {
    const first = await api("next", { videoId: __VIDEO__ }, signedIn);
    if (first.status !== 200) return { status: first.status };
    // the comments section's first page token (in the watch page, or its comments panel)
    const find = (n) => {
      if (!n || typeof n !== "object") return null;
      const s = n.itemSectionRenderer;
      if (s && /comment/i.test(String(s.sectionIdentifier || s.targetId || ""))) {
        const m = JSON.stringify(s).match(/"continuationCommand":\{"token":"([^"]+)"/);
        if (m) return m[1];
      }
      const p = n.engagementPanelSectionListRenderer;
      if (p && /comments/i.test(String(p.panelIdentifier || p.targetId || ""))) {
        const m = JSON.stringify(p).match(/"continuationCommand":\{"token":"([^"]+)"/);
        if (m) return m[1];
      }
      for (const k in n) { const t = find(n[k]); if (t) return t; }
      return null;
    };
    token = find(first.data);
    if (!token) return { status: 200, items: { comments: [], next: null, count: "", off: true, create: null } };
  }
  const r = await api("next", { continuation: token }, signedIn);
  if (r.status !== 200) return { status: r.status };
  const comments = [];
  // current format: each comment's view model points at its text and author (commentKey) and
  // at its toolbar (toolbarSurfaceKey, which holds the reply command) in frameworkUpdates
  const mutations = (((r.data.frameworkUpdates || {}).entityBatchUpdate || {}).mutations) || [];
  const ents = {};
  for (const m of mutations) if (m.entityKey && m.payload) ents[m.entityKey] = m.payload;
  const toComment = (p, replySource) => {
    const props = p.properties || {}, author = p.author || {}, bar = p.toolbar || {};
    return {
      id: props.commentId || String(comments.length),
      author: author.displayName || "",
      avatar: author.avatarThumbnailUrl || null,
      text: (props.content && props.content.content) || "",
      published: props.publishedTime || "",
      likes: bar.likeCountNotliked || bar.likeCountA11y || "",
      replies: bar.replyCount || "",
      pinned: false,
      reply: (JSON.stringify(replySource || {}).match(/"createReplyParams":"([^"]+)"/) || [])[1] || null,
    };
  };
  const views = [];
  const findViews = (n) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { n.forEach(findViews); return; }
    if (n.commentKey && typeof n.commentKey === "string") { views.push(n); return; }
    for (const k in n) if (k !== "frameworkUpdates") findViews(n[k]);
  };
  findViews(r.data.onResponseReceivedEndpoints || []);
  for (const v of views) {
    const p = (ents[v.commentKey] || {}).commentEntityPayload;
    if (!p) continue;
    const c = toComment(p, ents[v.toolbarSurfaceKey] || ents[v.commentSurfaceKey]);
    if (!comments.some((x) => x.id === c.id)) comments.push(c);
  }
  if (!views.length) {
    for (const m of mutations) {
      const p = m.payload && m.payload.commentEntityPayload;
      if (p) comments.push(toComment(p, null));
    }
  }
  // older format
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    const c = n.commentRenderer;
    if (c && c.commentId && !comments.some((x) => x.id === c.commentId)) {
      comments.push({
        id: c.commentId, author: text(c.authorText), avatar: firstThumb(c.authorThumbnail),
        text: text(c.contentText), published: text(c.publishedTimeText), likes: text(c.voteCount),
        replies: String(c.replyCount || ""), pinned: Boolean(c.pinnedCommentBadge),
        reply: (JSON.stringify(n).match(/"createReplyParams":"([^"]+)"/) || [])[1] || null,
      });
      return;
    }
    const h = n.commentsHeaderRenderer;
    if (h) {
      count = text(h.countText) || text(h.commentsCount) || count;
      create = (JSON.stringify(h).match(/"createCommentParams":"([^"]+)"/) || [])[1] || create;
    }
    for (const k in n) if (k !== "frameworkUpdates") walk(n[k]);
  };
  walk(r.data.onResponseReceivedEndpoints || r.data);
  // the next page: the continuation at the end of the list (not a thread's replies)
  let next = null;
  for (const e of r.data.onResponseReceivedEndpoints || []) {
    const items = ((e.reloadContinuationItemsCommand || e.appendContinuationItemsAction || {}).continuationItems) || [];
    const last = items[items.length - 1];
    const m = last && last.continuationItemRenderer && JSON.stringify(last.continuationItemRenderer).match(/"token":"([^"]+)"/);
    if (m) next = m[1];
  }
  return { status: 200, items: { comments, next, count, off: false, create } };
"#;

/// Your Watch later list, a page at a time.
const WATCH_LATER: &str = r#"
  const token = __TOKEN__;
  const r = await api("browse", token ? { continuation: token } : { browseId: "VLWL" }, true);
  if (r.status !== 200) return { status: r.status };
  const { videos } = collect(r.data);
  if (!token && !videos.length && /signInEndpoint|Sign in/.test(JSON.stringify(r.data).slice(0, 20000))) return { status: 401 };
  return { status: 200, items: { videos, next: nextPage(r.data) } };
"#;

/// Add a video to, or take it off, your Watch later list.
const WATCH_LATER_EDIT: &str = r#"
  const videoId = __VIDEO__;
  const add = __ADD__;
  const action = add ? { action: "ACTION_ADD_VIDEO", addedVideoId: videoId } : { action: "ACTION_REMOVE_VIDEO_BY_VIDEO_ID", removedVideoId: videoId };
  const r = await api("browse/edit_playlist", { playlistId: "WL", actions: [action] }, true);
  if (r.status !== 200) return { status: r.status };
  return /STATUS_SUCCEEDED/.test(JSON.stringify(r.data)) ? { status: 200, items: true } : { status: 500, error: "YouTube didn't change Watch later." };
"#;

/// Post a comment (`reply` false, with the video's create params) or a reply (with the comment's).
const POST_COMMENT: &str = r#"
  const params = __PARAMS__;
  const commentText = __TEXT__;
  const reply = __REPLY__;
  const r = reply
    ? await api("comment/create_comment_reply", { createReplyParams: params, commentText }, true)
    : await api("comment/create_comment", { createCommentParams: params, commentText }, true);
  if (r.status !== 200) return { status: r.status };
  const flat = JSON.stringify(r.data);
  if (/"status":"STATUS_SUCCEEDED"|createCommentAction|createCommentReplyAction|commentEntityPayload/.test(flat)) return { status: 200, items: true };
  const why = (flat.match(/"(?:errorMessage|text)":"([^"]{3,200})"/) || [])[1];
  return { status: 500, error: why || "YouTube didn't post it." };
"#;

/// Every channel you're subscribed to (up to 15 pages of YouTube's list).
const SUBSCRIBED: &str = r#"
  let r = await api("browse", { browseId: "FEchannels" }, true);
  if (r.status !== 200) return { status: r.status };
  const channels = [];
  const seen = new Set();
  for (let page = 0; page < 15; page++) {
    for (const c of collect(r.data).channels) if (!seen.has(c.id)) { seen.add(c.id); channels.push(c); }
    const token = nextPage(r.data);
    if (!token) break;
    r = await api("browse", { continuation: token }, true);
    if (r.status !== 200) break;
  }
  channels.sort((a, b) => a.name.localeCompare(b.name));
  return { status: 200, items: channels };
"#;

/// Remove one video from your watch history (YouTube's own "Remove from watch history").
const HISTORY_REMOVE: &str = r#"
  const token = __TOKEN__;
  const r = await api("feedback", { feedbackTokens: [token], isFeedbackTokenUnencrypted: false, shouldMerge: false }, true);
  if (r.status !== 200) return { status: r.status };
  const ok = JSON.stringify(r.data).includes('"isProcessed":true') || !JSON.stringify(r.data).includes("error");
  return ok ? { status: 200, items: true } : { status: 500, error: "YouTube didn't remove it." };
"#;

const HOME: &str = r#"
  const token = __TOKEN__;
  const signedIn = Boolean(cookie("SAPISID") || cookie("__Secure-3PAPISID"));
  const r = await api("browse", token ? { continuation: token } : { browseId: "FEwhat_to_watch" }, signedIn);
  if (r.status !== 200) return { status: r.status };
  return { status: 200, items: { videos: collect(r.data).videos, next: nextPage(r.data) } };
"#;

/// Shorts, one batch at a time: `{ shorts: [{ id, thumb }], next }`. The first batch starts a fresh
/// sequence (personal when signed in); `next` continues it. Only real Shorts entries are kept.
const SHORTS: &str = r#"
  const token = __TOKEN__;
  const signedIn = Boolean(cookie("SAPISID") || cookie("__Secure-3PAPISID"));
  const shorts = [];
  const seen = new Set();
  const add = (cmd) => {
    const e = cmd && cmd.reelWatchEndpoint;
    if (!e || typeof e.videoId !== "string" || !/^[A-Za-z0-9_-]{11}$/.test(e.videoId) || seen.has(e.videoId)) return;
    // Shorts ads come in the same list, marked with adClientParams (what ad blockers prune): left out
    if (e.adClientParams || Object.keys(e).some((k) => /^ad[A-Z]/.test(k)) || (cmd.commandMetadata && /adurl|pagead|googleadservices/.test(JSON.stringify(cmd.commandMetadata)))) return;
    seen.add(e.videoId);
    shorts.push({ id: e.videoId, thumb: `https://i.ytimg.com/vi/${e.videoId}/oardefault.jpg` });
  };
  let sequence = token;
  if (!sequence) {
    const first = await api("reel/reel_item_watch", { params: "CA8%3D", disablePlayerResponse: true, inputType: "REEL_WATCH_INPUT_TYPE_SEEDLESS" }, signedIn);
    if (first.status !== 200) return { status: first.status };
    add(first.data.replacementEndpoint);
    sequence = first.data.sequenceContinuation;
    if (!sequence) return { status: 200, items: { shorts, next: null } };
  }
  const r = await api("reel/reel_watch_sequence", { sequenceParams: sequence }, signedIn);
  if (r.status !== 200) return { status: r.status };
  for (const entry of r.data.entries || []) add(entry.command);
  const next = r.data.continuationEndpoint && r.data.continuationEndpoint.continuationCommand
    ? r.data.continuationEndpoint.continuationCommand.token
    : null;
  return { status: 200, items: { shorts, next } };
"#;

/// Which videos YouTube labels as made or meaningfully altered with AI: `{ <id>: true|false }`.
/// The label is the "How this was made" section pointing at YouTube's altered or synthetic content
/// page (help answer 15447836; "Auto-dubbed" points elsewhere). Six videos at a time.
const AI_CHECK: &str = r#"
  const ids = __IDS__;
  const out = {};
  const marked = (node) => {
    if (!node || typeof node !== "object") return false;
    if (node.howThisWasMadeSectionViewModel) {
      return /answer\/15447836/.test(JSON.stringify(node.howThisWasMadeSectionViewModel));
    }
    for (const k in node) if (marked(node[k])) return true;
    return false;
  };
  let i = 0;
  const worker = async () => {
    while (i < ids.length) {
      const id = ids[i++];
      try {
        const r = await api("next", { videoId: id }, false);
        if (r.status === 200) out[id] = marked(r.data);
      } catch (e) {}
    }
  };
  await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
  return { status: 200, items: out };
"#;

/// Shorts' details without yt-dlp (YouTube's own player data, a light request):
/// `{ <id>: { title, channel, channelId, spoken } }`; `spoken` is the language YouTube's automatic
/// captions heard. Lets the Shorts tab skip Shorts before they're ever looked up with yt-dlp.
const SHORT_INFO: &str = r#"
  const ids = __IDS__;
  const out = {};
  let i = 0;
  const worker = async () => {
    while (i < ids.length) {
      const id = ids[i++];
      try {
        const r = await api("player", { videoId: id, contentCheckOk: true, racyCheckOk: true }, false);
        if (r.status !== 200) continue;
        const d = r.data.videoDetails || {};
        const tracks = (((r.data.captions || {}).playerCaptionsTracklistRenderer || {}).captionTracks) || [];
        const asr = tracks.find((t) => t.kind === "asr");
        out[id] = {
          title: d.title || "",
          channel: d.author || "",
          channelId: d.channelId || null,
          spoken: asr ? asr.languageCode : null,
          description: (d.shortDescription || "").slice(0, 400),
        };
      } catch (e) {}
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { status: 200, items: out };
"#;

const SEARCH: &str = r#"
  const r = await api("search", { query: __QUERY__ }, false);
  if (r.status !== 200) return { status: r.status };
  return { status: 200, items: collect(r.data) };
"#;

const CHANNEL: &str = r#"
  const id = __CHANNEL__;
  const [videosTab, liveTab] = await Promise.all([
    api("browse", { browseId: id, params: "EgZ2aWRlb3PyBgQKAjoA" }, false),
    api("browse", { browseId: id, params: "EgdzdHJlYW1z8gYECgJ6AA==" }, false),
  ]);
  if (videosTab.status !== 200) return { status: videosTab.status };
  const meta = (videosTab.data.metadata && videosTab.data.metadata.channelMetadataRenderer) || {};
  const videos = collect(videosTab.data).videos;
  const live = liveTab.status === 200 ? collect(liveTab.data).videos.filter((v) => v.live) : [];
  return {
    status: 200,
    items: {
      id,
      name: meta.title || "",
      description: meta.description || "",
      avatar: firstThumb(meta.avatar || null),
      videos: [...live, ...videos.filter((v) => !live.some((l) => l.id === v.id))].map((v) => ({ ...v, channel: v.channel || meta.title || "", channelId: v.channelId || id })),
    },
  };
"#;

fn fetcher_navigation(app: &AppHandle, url: &tauri::Url) -> bool {
    if url.host_str() == Some(RESULT_HOST) {
        let mut id = None;
        let mut data = None;
        for (key, value) in url.query_pairs() {
            match key.as_ref() {
                "id" => id = value.parse::<u64>().ok(),
                "data" => data = Some(value.into_owned()),
                _ => {}
            }
        }
        if let (Some(id), Some(data)) = (id, data) {
            let fetcher = app.state::<YoutubeFetcher>();
            let tx = fetcher.pending.lock().unwrap().remove(&id);
            if let Some(tx) = tx {
                let _ = tx.send(data);
            }
        }
        return false;
    }
    url.scheme() == "https" && url.host_str() == Some("www.youtube.com")
}

/// Your YouTube sign-in (the hidden YouTube page's cookies) as a cookies file for yt-dlp, for when
/// YouTube asks it to prove it isn't a bot. None when you aren't signed in. The caller deletes it.
pub async fn cookies_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    let window = ensure_window(app).ok()?;
    let url: tauri::Url = "https://www.youtube.com/".parse().ok()?;
    let cookies = window.cookies_for_url(url).ok()?;
    if !cookies.iter().any(|c| c.name().ends_with("SAPISID")) {
        return None;
    }
    let expires = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() + 3600)
        .unwrap_or(0);
    let mut text = String::from("# Netscape HTTP Cookie File\n");
    for c in &cookies {
        let domain = c.domain().unwrap_or(".youtube.com");
        let domain = if domain.starts_with('.') {
            domain.to_string()
        } else {
            format!(".{domain}")
        };
        text.push_str(&format!(
            "{domain}\tTRUE\t{}\t{}\t{expires}\t{}\t{}\n",
            c.path().unwrap_or("/"),
            if c.secure().unwrap_or(false) {
                "TRUE"
            } else {
                "FALSE"
            },
            c.name(),
            c.value()
        ));
    }
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!("streamhub-yt-{}-{n}.txt", std::process::id()));
    std::fs::write(&path, text).ok()?;
    Some(path)
}

fn ensure_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(FETCHER) {
        return Ok(window);
    }
    let nav_app = app.clone();
    let load_app = app.clone();
    WebviewWindowBuilder::new(app, FETCHER, WebviewUrl::External(PAGE.parse().unwrap()))
        .title("StreamHub YouTube")
        .visible(false)
        .skip_taskbar(true)
        .focused(false)
        .inner_size(400.0, 300.0)
        .on_navigation(move |url| fetcher_navigation(&nav_app, url))
        .on_page_load(move |_, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished)
                && payload.url().host_str() == Some("www.youtube.com")
            {
                let _ = load_app.state::<YoutubeFetcher>().ready.send_replace(true);
            }
        })
        .build()
        .map_err(|e| e.to_string())
}

async fn run(app: &AppHandle, body: &str) -> Result<Value, String> {
    let window = ensure_window(app)?;
    let fetcher = app.state::<YoutubeFetcher>();
    let mut ready = fetcher.ready.subscribe();
    tokio::time::timeout(Duration::from_secs(30), ready.wait_for(|ready| *ready))
        .await
        .map_err(|_| "YouTube didn't load in time".to_string())?
        .map_err(|e| e.to_string())?;

    let id = fetcher.next_id.fetch_add(1, Ordering::SeqCst) + 1;
    let (tx, rx) = oneshot::channel();
    fetcher.pending.lock().unwrap().insert(id, tx);
    let script = WRAPPER
        .replace("__BODY__", body)
        .replace("__HOST__", RESULT_HOST)
        .replace("__ID__", &id.to_string());
    if let Err(e) = window.eval(&script) {
        fetcher.pending.lock().unwrap().remove(&id);
        return Err(e.to_string());
    }
    let data = match tokio::time::timeout(Duration::from_secs(45), rx).await {
        Ok(Ok(data)) => data,
        _ => {
            fetcher.pending.lock().unwrap().remove(&id);
            let _ = fetcher.ready.send_replace(false);
            let _ = window.eval(&format!(
                "location.href = {}",
                serde_json::to_string(PAGE).unwrap()
            ));
            return Err("YouTube didn't answer in time".into());
        }
    };
    let value: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
    match value["status"].as_u64() {
        Some(200) => Ok(value["items"].clone()),
        Some(401) | Some(403) => Err("not-signed-in".into()),
        Some(0) => Err(format!(
            "Couldn't reach YouTube: {}",
            value["error"].as_str().unwrap_or_default()
        )),
        Some(code) => Err(format!("YouTube returned {code}")),
        None => Err("Unexpected answer from YouTube".into()),
    }
}

pub fn valid_channel_id(id: &str) -> bool {
    id.len() == 24
        && id.starts_with("UC")
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// The signed-in YouTube account: `{ name, avatar }` (Err("not-signed-in") when there is none).
#[tauri::command]
pub async fn yt_account(app: AppHandle) -> Result<Value, String> {
    run(&app, ACCOUNT).await
}

/// Put a feed's page token (None for the first page) into a script.
fn with_token(script: &str, token: Option<String>) -> Result<String, String> {
    let token = match token {
        Some(t) if t.is_empty() || t.len() > 64_000 || !t.chars().all(|c| c.is_ascii_graphic()) => {
            return Err("Invalid page".into())
        }
        t => t,
    };
    Ok(script.replace("__TOKEN__", &serde_json::to_string(&token).unwrap()))
}

/// Shorts' title, channel and spoken language, without yt-dlp: `{ <id>: {…} }`.
#[tauri::command]
pub async fn yt_short_info(app: AppHandle, ids: Vec<String>) -> Result<Value, String> {
    if ids.is_empty() || ids.len() > 60 {
        return Err("Invalid list".into());
    }
    let valid = |id: &String| {
        id.len() == 11
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    };
    if !ids.iter().all(valid) {
        return Err("Invalid video".into());
    }
    run(
        &app,
        &SHORT_INFO.replace("__IDS__", &serde_json::to_string(&ids).unwrap()),
    )
    .await
}

/// Which of these videos YouTube labels as made with AI: `{ <id>: bool }` (missing: couldn't tell).
#[tauri::command]
pub async fn yt_ai_check(app: AppHandle, ids: Vec<String>) -> Result<Value, String> {
    if ids.is_empty() || ids.len() > 60 {
        return Err("Invalid list".into());
    }
    let valid = |id: &String| {
        id.len() == 11
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    };
    if !ids.iter().all(valid) {
        return Err("Invalid video".into());
    }
    run(
        &app,
        &AI_CHECK.replace("__IDS__", &serde_json::to_string(&ids).unwrap()),
    )
    .await
}

/// New videos and live streams from the signed-in account's subscriptions, a page at a time:
/// `{ videos, next }` (`next` is the token for the next page, or null).
#[tauri::command]
pub async fn yt_feed(app: AppHandle, token: Option<String>) -> Result<Value, String> {
    run(&app, &with_token(FEED, token)?).await
}

/// Your watch history, a page at a time: `{ videos, next }`, each video with its `day`.
#[tauri::command]
pub async fn yt_history(app: AppHandle, token: Option<String>) -> Result<Value, String> {
    run(&app, &with_token(HISTORY, token)?).await
}

/// Add a video to your watch history (Settings → YouTube → Add videos to my YouTube history).
#[tauri::command]
pub async fn yt_mark_watched(app: AppHandle, id: String) -> Result<Value, String> {
    if id.len() != 11
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err("Not a YouTube video".into());
    }
    run(
        &app,
        &MARK_WATCHED.replace("__VIDEO__", &serde_json::to_string(&id).unwrap()),
    )
    .await
}

/// Post a comment on a video, or a reply to a comment: `params` comes from `yt_comments`.
#[tauri::command]
pub async fn yt_comment_post(
    app: AppHandle,
    params: String,
    text: String,
    reply: bool,
) -> Result<Value, String> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 10_000 {
        return Err("Write something first (up to 10,000 characters)".into());
    }
    if params.is_empty() || params.len() > 4000 || !params.chars().all(|c| c.is_ascii_graphic()) {
        return Err("Can't comment here".into());
    }
    let script = POST_COMMENT
        .replace("__PARAMS__", &serde_json::to_string(&params).unwrap())
        .replace("__TEXT__", &serde_json::to_string(text).unwrap())
        .replace("__REPLY__", if reply { "true" } else { "false" });
    run(&app, &script).await
}

/// Every channel you're subscribed to, by name.
#[tauri::command]
pub async fn yt_subscribed(app: AppHandle) -> Result<Value, String> {
    run(&app, SUBSCRIBED).await
}

/// Your Watch later list, a page at a time: `{ videos, next }`.
#[tauri::command]
pub async fn yt_watch_later(app: AppHandle, token: Option<String>) -> Result<Value, String> {
    run(&app, &with_token(WATCH_LATER, token)?).await
}

/// Add a video to Watch later (`add`), or take it off.
#[tauri::command]
pub async fn yt_watch_later_edit(app: AppHandle, id: String, add: bool) -> Result<Value, String> {
    if id.len() != 11
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err("Not a YouTube video".into());
    }
    let script = WATCH_LATER_EDIT
        .replace("__VIDEO__", &serde_json::to_string(&id).unwrap())
        .replace("__ADD__", if add { "true" } else { "false" });
    run(&app, &script).await
}

/// A video's comments (Settings → YouTube → Show comments), a page at a time.
#[tauri::command]
pub async fn yt_comments(
    app: AppHandle,
    id: String,
    token: Option<String>,
) -> Result<Value, String> {
    if id.len() != 11
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err("Not a YouTube video".into());
    }
    let script =
        with_token(COMMENTS, token)?.replace("__VIDEO__", &serde_json::to_string(&id).unwrap());
    run(&app, &script).await
}

/// Remove a video from your watch history, with the token `yt_history` gave it.
#[tauri::command]
pub async fn yt_history_remove(app: AppHandle, token: String) -> Result<Value, String> {
    run(&app, &with_token(HISTORY_REMOVE, Some(token))?).await
}

/// The Home page's recommended videos (personal when signed in), a page at a time: `{ videos, next }`.
#[tauri::command]
pub async fn yt_home(app: AppHandle, token: Option<String>) -> Result<Value, String> {
    run(&app, &with_token(HOME, token)?).await
}

/// A batch of Shorts: `{ shorts: [{ id, thumb }], next }`.
#[tauri::command]
pub async fn yt_shorts(app: AppHandle, token: Option<String>) -> Result<Value, String> {
    run(&app, &with_token(SHORTS, token)?).await
}

/// Search YouTube: `{ videos, channels }`.
#[tauri::command]
pub async fn yt_search(app: AppHandle, query: String) -> Result<Value, String> {
    let query = query.trim();
    if query.is_empty() || query.len() > 200 {
        return Err("Enter something to search for".into());
    }
    run(
        &app,
        &SEARCH.replace("__QUERY__", &serde_json::to_string(query).unwrap()),
    )
    .await
}

/// A channel's page: `{ id, name, description, avatar, videos }` (live streams first).
#[tauri::command]
pub async fn yt_channel(app: AppHandle, id: String) -> Result<Value, String> {
    if !valid_channel_id(&id) {
        return Err("Invalid channel".into());
    }
    run(
        &app,
        &CHANNEL.replace("__CHANNEL__", &serde_json::to_string(&id).unwrap()),
    )
    .await
}

/// Open youtube.com in a StreamHub window to sign in (or out). You sign in on Google's own page;
/// StreamHub never sees the password. Emits "youtube-login-closed" when the window closes.
#[tauri::command]
pub async fn yt_login(app: AppHandle) -> Result<(), String> {
    const LABEL: &str = "youtube-login";
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    let browser = app.clone();
    let start = "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F";
    let window =
        WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::External(start.parse().unwrap()))
            .title("Sign in to YouTube - StreamHub")
            .inner_size(1000.0, 780.0)
            .center()
            .on_navigation(move |url| {
                let host = url.host_str().unwrap_or_default();
                let under = |d: &str| host == d || host.ends_with(&format!(".{d}"));
                let allowed = url.scheme() == "https"
                    && (under("youtube.com") || under("google.com") || under("gstatic.com"));
                if !allowed && (url.scheme() == "https" || url.scheme() == "http") {
                    use tauri_plugin_opener::OpenerExt;
                    let _ = browser.opener().open_url(url.as_str(), None::<&str>);
                }
                allowed || url.scheme() == "about"
            })
            .build()
            .map_err(|e| e.to_string())?;
    let closed = app.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Destroyed = event {
            let _ = tauri::Emitter::emit(&closed, "youtube-login-closed", ());
        }
    });
    Ok(())
}

/// Sign out of YouTube in StreamHub (opens YouTube's own sign-out in the sign-in window).
#[tauri::command]
pub async fn yt_logout(app: AppHandle) -> Result<(), String> {
    let body = r#"
  await fetch("/logout", { credentials: "include" }).catch(() => {});
  for (const name of document.cookie.split("; ").map((c) => c.split("=")[0])) {
    document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; domain=.youtube.com`;
  }
  return { status: 200, items: null };
"#;
    run(&app, body).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_ids() {
        assert!(valid_channel_id("UCX6OQ3DkcsbYNE6H8uQQuVA"));
        assert!(!valid_channel_id("UCX6OQ3Dkcs"));
        assert!(!valid_channel_id("@mrbeast"));
    }
}
