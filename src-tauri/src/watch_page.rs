//! YouTube videos on YouTube's own video page inside StreamHub (youtube.com/watch), with the ads
//! taken out: YouTube's player (every quality, captions, audio languages), signed in, so it also
//! remembers where you left off, with YouTube's comments and next videos beside it.
//!
//! No ads: Brave's ad-blocking engine (adblocker.rs) with uBlock Origin's lists runs first;
//! StreamHub's own ad removal is a backup (the player's ad placements taken out of YouTube's data),
//! and an ad that shows anyway is muted, run to its end and skipped. SponsorBlock: the segments
//! StreamHub looked up for the video are skipped (or shown, as set) on the page.

use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};
use tauri_plugin_opener::OpenerExt;

const LABEL: &str = "yt-watch";

/// Being made: a second call meanwhile is told to try again (two pages would play over each other).
static CREATING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// The page has finished loading once: until then it stays out of sight (StreamHub's own
/// "Loading the video…" shows) instead of a blank page.
static LOADED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Where StreamHub wants the page (x, y, width, height), for when it has loaded.
static PLACE: std::sync::Mutex<Option<(f64, f64, f64, f64)>> = std::sync::Mutex::new(None);
/// Counts hides and shows: the page is closed (its memory freed) when it has stayed hidden.
static HIDES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// A hidden YouTube page is closed (its memory freed) this soon after it's hidden; the short wait
/// only skips closing it while StreamHub is switching between views.
const KEEP_HIDDEN: std::time::Duration = std::time::Duration::from_secs(3);
/// Whether the page was made with Brave's engine's rules (changing the setting makes it again).
static MADE_WITH_BRAVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

/// Switch the page to another video the way YouTube does when one of its own links is clicked
/// (no reload of the whole page).
fn switch_js(id: &str) -> String {
    format!(
        r#"(() => {{ try {{
  const app = document.querySelector("ytd-app");
  if (!app) return;
  const endpoint = {{
    commandMetadata: {{ webCommandMetadata: {{ url: "/watch?v={id}", webPageType: "WEB_PAGE_TYPE_WATCH", rootVe: 3832 }} }},
    watchEndpoint: {{ videoId: "{id}" }},
  }};
  app.dispatchEvent(new CustomEvent("yt-navigate", {{ bubbles: true, composed: true, detail: {{ endpoint }} }}));
}} catch (e) {{}} }})();"#
    )
}

fn page_video(page: &tauri::Webview) -> Option<String> {
    page.url()
        .ok()
        .filter(|u| u.path() == "/watch")
        .and_then(|u| {
            u.query_pairs()
                .find(|(k, _)| k == "v")
                .map(|(_, v)| v.into_owned())
        })
}

/// Runs in the video page before YouTube's own scripts.
const SCRIPT: &str = r##"
(() => {
  if (window.__streamhubWatch) return;
  window.__streamhubWatch = true;

  // ---- StreamHub's look: no YouTube header or side menu (StreamHub has its own bar) ----
  const style = document.createElement("style");
  style.textContent = `
    #masthead-container, tp-yt-app-drawer, ytd-mini-guide-renderer, #guide { display: none !important; }
    ytd-app { --ytd-masthead-height: 0px !important; }
    ytd-page-manager { margin-top: 0 !important; margin-left: 0 !important; }
    ytd-watch-flexy[flexy] #primary.ytd-watch-flexy { padding-top: 12px !important; }
    html, body, ytd-app { background: #0e0e14 !important; }
    html { scrollbar-width: thin; scrollbar-color: #3a3a4a #0e0e14; }
    #player-ads, .ytp-ad-module, .ytp-ad-overlay-container, ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer,
    ytd-companion-slot-renderer, ytd-action-companion-ad-renderer, #masthead-ad, ytd-promoted-sparkles-web-renderer,
    ytd-player-legacy-desktop-watch-ads-renderer { display: none !important; }
  `;
  const addStyle = () => (document.head || document.documentElement).appendChild(style);
  if (document.documentElement) addStyle(); else document.addEventListener("DOMContentLoaded", addStyle);

  // ---- the video page's own player: YouTube keeps other pages' players (a feed's preview player)
  // in the page too, with the same id, so "#movie_player" alone can be the wrong one ----
  const mainPlayer = () =>
    document.querySelector("ytd-watch-flexy:not([hidden]) #movie_player") ||
    document.querySelector("ytd-watch-flexy #movie_player") ||
    document.querySelector("#movie_player");
  const mainVideo = () => {
    const p = mainPlayer();
    return p ? p.querySelector("video") : null;
  };
  window.__shMainVideo = mainVideo;

  // ---- backup ad removal: ad placements out of YouTube's data ----
  const AD_KEYS = ["adPlacements", "adSlots", "playerAds", "adBreakHeartbeatParams"];
  const prune = (data) => {
    if (!data || typeof data !== "object") return data;
    for (const k of AD_KEYS) if (k in data) delete data[k];
    if (data.playerResponse) prune(data.playerResponse);
    return data;
  };
  const parse = JSON.parse;
  JSON.parse = function (...args) {
    const value = parse.apply(this, args);
    try { if (value && typeof value === "object" && AD_KEYS.some((k) => k in value || (value.playerResponse && k in value.playerResponse))) prune(value); } catch (e) {}
    return value;
  };
  const json = Response.prototype.json;
  Response.prototype.json = async function () {
    const value = await json.call(this);
    try { prune(value); } catch (e) {}
    return value;
  };
  const prunePlayer = () => {
    try { if (window.ytInitialPlayerResponse) prune(window.ytInitialPlayerResponse); } catch (e) {}
  };
  document.addEventListener("DOMContentLoaded", prunePlayer);

  // ---- an ad that shows anyway: muted, run to its end, skipped ----
  let mutedForAd = false;
  setInterval(() => {
    const player = mainPlayer();
    const video = mainVideo();
    if (!player || !video) return;
    const ad = player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting");
    if (ad) {
      if (!video.muted) { video.muted = true; mutedForAd = true; }
      if (isFinite(video.duration) && video.duration > 0) video.currentTime = Math.max(0, video.duration - 0.1);
      const skip = document.querySelector(".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern");
      if (skip) skip.click();
    } else if (mutedForAd) {
      mutedForAd = false;
      video.muted = false;
    }
  }, 250);

  // ---- SponsorBlock: StreamHub sends the video's segments (window.__shSegments) ----
  const videoId = () => new URLSearchParams(location.search).get("v");
  const toast = document.createElement("div");
  toast.style.cssText = "position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147483647;padding:7px 14px;border-radius:8px;background:rgba(0,0,0,0.8);color:#fff;font:600 13px system-ui,sans-serif;opacity:0;transition:opacity .2s;pointer-events:none";
  let toastTimer = 0;
  const say = (text) => {
    if (!toast.isConnected && document.body) document.body.appendChild(toast);
    toast.textContent = text;
    toast.style.opacity = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.style.opacity = "0"), 1800);
  };
  // a new video waits (paused at its start, at most 3 s) until its segments are known, so a
  // segment at the very start (a sponsor read) is skipped instead of playing first
  let waitId = null;
  let waitStart = 0;
  let held = false;
  setInterval(() => {
    const video = mainVideo();
    const id = videoId();
    if (!video || !id) return;
    if (waitId !== id) {
      waitId = id;
      waitStart = Date.now();
      held = false;
    }
    const s = window.__shSegments;
    const known = s && s.id === id;
    if (known || window.__shHidden || Date.now() - waitStart > 3000) {
      if (held) {
        held = false;
        if (!window.__shHidden) video.play().catch(() => {});
      }
      return;
    }
    const player = mainPlayer();
    if (!video.paused && video.currentTime < 5 && !(player && player.classList.contains("ad-showing"))) {
      video.pause();
      held = true;
    }
  }, 100);
  setInterval(() => {
    const s = window.__shSegments;
    const video = mainVideo();
    const player = mainPlayer();
    if (!s || !video || !player || s.id !== videoId() || player.classList.contains("ad-showing") || video.seeking) return;
    for (const seg of s.segments || []) {
      if (seg.action !== "skip") continue;
      if (video.currentTime >= seg.start && video.currentTime < seg.end - 0.3) {
        video.currentTime = seg.end;
        say(`Skipped ${seg.name.toLowerCase()}`);
        return;
      }
    }
  }, 300);

  // ---- nearly finished (90%, or dragged to the end): StreamHub is told through the address
  //      (#streamhub-finished), so Home stops recommending it (Settings → YouTube) ----
  let finishedId = "";
  setInterval(() => {
    const video = mainVideo();
    const player = mainPlayer();
    const id = videoId();
    if (!video || !id || id === finishedId || (player && player.classList.contains("ad-showing"))) return;
    const d = video.duration;
    if (!isFinite(d) || d < 30 || video.currentTime < d * 0.9) return;
    finishedId = id;
    try {
      history.replaceState(history.state, "", location.href.split("#")[0] + "#streamhub-finished");
    } catch (e) {}
  }, 1000);

  // ---- SponsorBlock's segments on YouTube's progress bar, in their colours (as the extension does) ----
  // YouTube redraws its bar, so the markers are put back whenever they're gone.
  const progressBar = () => {
    const p = mainPlayer();
    if (!p) return null;
    for (const sel of [".ytp-progress-bar", ".ytp-progress-list", ".ytp-progress-bar-container", "[class*='progress-bar']"]) {
      const el = p.querySelector(sel);
      if (el && el.getBoundingClientRect().width > 50) return el;
    }
    return null;
  };
  let drawn = "";
  let told = "";
  setInterval(() => {
    const s = window.__shSegments;
    const video = mainVideo();
    const bar = progressBar();
    if (!s || s.id !== videoId()) return;
    // once per video: how many segments SponsorBlock has
    if (told !== s.id) {
      told = s.id;
      const n = (s.segments || []).filter((x) => x.action !== "off").length;
      say(n ? `SponsorBlock: ${n} segment${n === 1 ? "" : "s"}` : "SponsorBlock: no segments for this video");
    }
    const ok = bar && video && isFinite(video.duration) && video.duration > 0;
    const key = ok ? `${s.id}:${Math.round(video.duration)}:${(s.segments || []).length}` : "";
    const layer = document.querySelector(".streamhub-sb-layer");
    if (key === drawn && (!ok || (layer && layer.isConnected && layer.parentElement === bar))) return;
    drawn = key;
    document.querySelectorAll(".streamhub-sb-layer").forEach((el) => el.remove());
    if (!ok) return;
    const fresh = document.createElement("div");
    fresh.className = "streamhub-sb-layer";
    fresh.style.cssText = "position:absolute;left:0;right:0;top:0;height:100%;min-height:3px;pointer-events:none;z-index:40";
    if (getComputedStyle(bar).position === "static") bar.style.position = "relative";
    for (const seg of s.segments || []) {
      if (seg.action === "off") continue;
      const mark = document.createElement("div");
      const left = Math.max(0, Math.min(100, (seg.start / video.duration) * 100));
      const width = Math.max(0.3, Math.min(100 - left, ((seg.end - seg.start) / video.duration) * 100));
      mark.title = seg.name;
      mark.style.cssText = `position:absolute;top:0;bottom:0;left:${left}%;width:${width}%;background:${seg.color || "#00d400"};opacity:0.9`;
      fresh.appendChild(mark);
    }
    bar.appendChild(fresh);
  }, 500);

  // ---- nothing plays while the page is out of sight (StreamHub's Back, another tab) ----
  document.addEventListener("play", (e) => {
    if (window.__shHidden && e.target instanceof HTMLMediaElement) e.target.pause();
  }, true);
  setInterval(() => {
    if (!window.__shHidden) return;
    for (const v of document.querySelectorAll("video")) if (!v.paused) v.pause();
  }, 400);
})();
"##;

fn allowed(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let under = |domain: &str| host == domain || host.ends_with(&format!(".{domain}"));
    url.scheme() == "https" && (under("youtube.com") || under("google.com"))
}

fn watch_url(id: &str) -> Result<Url, String> {
    if !crate::ytdlp::valid_video_id(id) {
        return Err("Invalid video".into());
    }
    format!("https://www.youtube.com/watch?v={id}")
        .parse()
        .map_err(|e| format!("{e}"))
}

/// Show a video on YouTube's video page at this place in StreamHub's window (the page is made the
/// first time, and goes to the video when it's another one).
#[tauri::command]
pub async fn yw_show(
    app: AppHandle,
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    brave: Option<bool>,
) -> Result<(), String> {
    let url = watch_url(&id)?;
    let brave = brave.unwrap_or(true);
    // opened again while the page was being closed: a new page, once the old one is gone
    HIDES.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    wait_closed().await;
    // the setting changed: the page is made again with (or without) Brave's engine
    if let Some(page) = app.get_webview(LABEL) {
        if MADE_WITH_BRAVE.load(std::sync::atomic::Ordering::SeqCst) != brave {
            let _ = page.close();
            LOADED.store(false, std::sync::atomic::Ordering::SeqCst);
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        }
    }
    let (width, height) = (width.max(1.0), height.max(1.0));
    HIDES.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    *PLACE.lock().unwrap() = Some((x, y, width, height));
    if let Some(page) = app.get_webview(LABEL) {
        let same = page_video(&page).is_some_and(|v| v == id);
        if !same {
            go_to(&app, &id);
        }
        place(&page);
        if same {
            let _ = page.eval(
                "if (window.__shHidden) { window.__shHidden = false; const v = window.__shMainVideo ? window.__shMainVideo() : document.querySelector('#movie_player video'); if (v) v.play().catch(() => {}); }",
            );
        } else {
            let _ = page.eval("window.__shHidden = false;");
            // YouTube's own switch first (about a second); a full load if it didn't take
            let on_youtube = page
                .url()
                .ok()
                .is_some_and(|u| u.host_str() == Some("www.youtube.com"));
            if on_youtube {
                let _ = page.eval(&switch_js(&id));
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                    if let Some(page) = app.get_webview(LABEL) {
                        if page_video(&page).is_none_or(|v| v != id) {
                            let _ = page.navigate(url);
                        }
                    }
                });
            } else {
                let _ = page.navigate(url);
            }
        }
        return Ok(());
    }
    if CREATING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err("busy".into());
    }
    let rules = if brave {
        crate::adblocker::youtube_rules(&app).await.to_js()
    } else {
        String::new()
    };
    MADE_WITH_BRAVE.store(brave, std::sync::atomic::Ordering::SeqCst);
    go_to(&app, &id);
    let made = make(&app, url, &rules);
    CREATING.store(false, std::sync::atomic::Ordering::SeqCst);
    made
}

/// The video being gone to: the page stays out of sight until it's on it (not showing YouTube's
/// "You" page it was got ready on, or the last video, meanwhile).
static GOING_TO: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Out of sight until the page is on this video (at most 8 s), then in place.
fn go_to(app: &AppHandle, id: &str) {
    *GOING_TO.lock().unwrap() = Some(id.to_string());
    let app = app.clone();
    let id = id.to_string();
    tauri::async_runtime::spawn(async move {
        for _ in 0..80 {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            if GOING_TO.lock().unwrap().as_deref() != Some(id.as_str()) {
                return;
            }
            let Some(page) = app.get_webview(LABEL) else { continue };
            if page_video(&page).is_some_and(|v| v == id) {
                break;
            }
        }
        let mut going = GOING_TO.lock().unwrap();
        if going.as_deref() == Some(id.as_str()) {
            *going = None;
            drop(going);
            if let Some(page) = app.get_webview(LABEL) {
                place(&page);
            }
        }
    });
}

/// In place when it has loaded (and is on the video asked for) and StreamHub wants it shown; out
/// of sight otherwise.
fn place(page: &tauri::Webview) {
    let want = *PLACE.lock().unwrap();
    let arrived = GOING_TO.lock().unwrap().is_none();
    match want {
        Some((x, y, w, h)) if LOADED.load(std::sync::atomic::Ordering::SeqCst) && arrived => {
            let _ = page.set_position(LogicalPosition::new(x, y));
            let _ = page.set_size(LogicalSize::new(w, h));
        }
        Some((_, _, w, h)) => {
            let _ = page.set_position(LogicalPosition::new(-20_000.0, 0.0));
            let _ = page.set_size(LogicalSize::new(w, h));
        }
        None => {
            let _ = page.set_position(LogicalPosition::new(-20_000.0, 0.0));
        }
    }
}

/// Get YouTube's page ready in the background (a few seconds after StreamHub starts), so the first
/// video opens without loading all of YouTube first.
/// The YouTube tab was opened: YouTube's video page loads in the background, so the first video
/// opens quickly (not at startup, so it takes no memory when YouTube isn't used).
#[tauri::command]
pub async fn yw_preload(app: AppHandle) -> Result<(), String> {
    preload(&app).await;
    Ok(())
}

pub async fn preload(app: &AppHandle) {
    // back on the YouTube tab: a page about to be closed is kept
    HIDES.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    wait_closed().await;
    if app.get_webview(LABEL).is_some() || CREATING.swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        return;
    }
    let brave = crate::adblocker::youtube_rules(app).await.to_js();
    if let Ok(home) = "https://www.youtube.com/feed/you".parse() {
        let _ = make(app, home, &brave);
    }
    CREATING.store(false, std::sync::atomic::Ordering::SeqCst);
}

fn make(app: &AppHandle, url: Url, brave: &str) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or("StreamHub's window is missing")?;
    let nav_app = app.clone();
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(url))
        .initialization_script(&format!("{brave}\n{SCRIPT}"))
        .background_color(tauri::window::Color(14, 14, 20, 255))
        .on_page_load(|page, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                // a page that loaded anew has lost the segments sent to it: again, straight away
                if let Some(js) = SEGMENTS.lock().unwrap().clone() {
                    let _ = page.eval(&js);
                }
                LOADED.store(true, std::sync::atomic::Ordering::SeqCst);
                place(&page);
            }
        })
        .on_navigation(move |url| {
            if allowed(url) {
                return true;
            }
            if url.scheme() == "https" || url.scheme() == "http" {
                let _ = nav_app.opener().open_url(url.as_str(), None::<&str>);
            }
            false
        });
    // made out of sight; it comes into place once it has loaded
    LOADED.store(false, std::sync::atomic::Ordering::SeqCst);
    let (w, h) = PLACE
        .lock()
        .unwrap()
        .map(|p| (p.2, p.3))
        .unwrap_or((1280.0, 720.0));
    window
        .add_child(
            builder,
            LogicalPosition::new(-20_000.0, 0.0),
            LogicalSize::new(w, h),
        )
        .map_err(|e| e.to_string())?;
    // never wait more than 12 s for it
    {
        let app = app.clone();
        let made = MADE.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(12)).await;
            if MADE.load(std::sync::atomic::Ordering::SeqCst) != made || app.get_webview(LABEL).is_none() {
                return;
            }
            LOADED.store(true, std::sync::atomic::Ordering::SeqCst);
            if let Some(page) = app.get_webview(LABEL) {
                place(&page);
            }
        });
    }
    watch_video(app.clone());
    Ok(())
}

/// The video the page is on: when it moves to another one (YouTube's next videos), StreamHub is
/// told ("yt-watch-video", the id), so it looks up that one's SponsorBlock segments.
fn watch_video(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut last = String::new();
        let mut finished = String::new();
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
            let Some(page) = app.get_webview(LABEL) else {
                return;
            };
            let url = page.url().ok();
            let id = url
                .clone()
                .filter(|u| u.path() == "/watch")
                .and_then(|u| {
                    u.query_pairs()
                        .find(|(k, _)| k == "v")
                        .map(|(_, v)| v.into_owned())
                })
                .filter(|v| crate::ytdlp::valid_video_id(v));
            if let Some(id) = id.clone() {
                let done = url.as_ref().and_then(|u| u.fragment()) == Some("streamhub-finished");
                if done && id != finished {
                    finished = id.clone();
                    let _ = tauri::Emitter::emit(&app, "yt-finished", id.clone());
                }
            }
            if let Some(id) = id {
                if id != last {
                    last = id.clone();
                    let _ = tauri::Emitter::emit(&app, "yt-watch-video", id);
                }
            }
        }
    });
}

/// Being closed: a video opened meanwhile waits for it to be gone, then gets a new page (it
/// used to go to the closing page and stay black).
static CLOSING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Which page make() made last (its 12 s "loaded anyway" only counts for that one).
static MADE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

async fn close_page(app: &AppHandle) {
    let Some(page) = app.get_webview(LABEL) else {
        LOADED.store(false, std::sync::atomic::Ordering::SeqCst);
        return;
    };
    CLOSING.store(true, std::sync::atomic::Ordering::SeqCst);
    LOADED.store(false, std::sync::atomic::Ordering::SeqCst);
    let _ = page.close();
    for _ in 0..100 {
        if app.get_webview(LABEL).is_none() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    LOADED.store(false, std::sync::atomic::Ordering::SeqCst);
    CLOSING.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// Wait (up to 5 s) for a page being closed to be gone.
async fn wait_closed() {
    for _ in 0..100 {
        if !CLOSING.load(std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

/// Hide the video page (Back, or another tab): out of sight and paused.
#[tauri::command]
pub async fn yw_hide(app: AppHandle, close: Option<bool>) -> Result<(), String> {
    PLACE.lock().unwrap().take();
    // back to YouTube's lists (StreamHub's YouTube tab): kept, so the next video opens at once;
    // another StreamHub tab: closed soon (its memory freed)
    if close.unwrap_or(true) {
        // closed after a while hidden, to free its memory (it's made again when needed)
        let hide = HIDES.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(KEEP_HIDDEN).await;
            if HIDES.load(std::sync::atomic::Ordering::SeqCst) == hide
                && PLACE.lock().unwrap().is_none()
            {
                close_page(&app).await;
            }
        });
    }
    if let Some(page) = app.get_webview(LABEL) {
        let _ = page.eval(
            "window.__shHidden = true; for (const v of document.querySelectorAll('video')) v.pause(); if (document.fullscreenElement) document.exitFullscreen().catch(() => {});",
        );
        let _ = page.set_position(LogicalPosition::new(-20_000.0, 0.0));
    }
    Ok(())
}

/// The last segments sent, given again to a page that loads anew.
static SEGMENTS: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// The SponsorBlock segments for a video (`{ id, segments: [{ start, end, action, name }] }`).
#[tauri::command]
pub async fn yw_segments(app: AppHandle, segments: String) -> Result<(), String> {
    let value: serde_json::Value = serde_json::from_str(&segments).map_err(|e| e.to_string())?;
    let js = format!("window.__shSegments = {value};");
    *SEGMENTS.lock().unwrap() = Some(js.clone());
    if let Some(page) = app.get_webview(LABEL) {
        let _ = page.eval(&js);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_videos() {
        assert!(watch_url("dQw4w9WgXcQ").is_ok());
        assert!(watch_url("x'); alert(1); ('").is_err());
    }
}
