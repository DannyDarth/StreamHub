//! Asking Twitch from a hidden Twitch page. Outside Twitch's own pages, Twitch now answers
//! StreamHub's requests for a stream's pass with nothing ("data": {}), so the ad-free copies
//! (other kinds of player's) are asked for from a hidden twitch.tv page instead, like a browser
//! (the way the YouTube side works).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;

const LABEL: &str = "twitch-fetcher";
// a page of Twitch's app (it loads Twitch's browser check, which Twitch wants with a sign-in)
// without a video on it
const PAGE: &str = "https://www.twitch.tv/turbo";
const LOGIN: &str = "twitch-page-login";
const RESULT_HOST: &str = "streamhub-twitch.invalid";

/// A Twitch stream is playing in StreamHub (its ad breaks need the page).
static KEEP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// When the page was last used (seconds since StreamHub started).
static LAST_USE: AtomicU64 = AtomicU64::new(0);
static STARTED: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
static WATCHING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// How long the page stays loaded unused (with no Twitch stream playing) before it's closed.
const IDLE: u64 = 15 * 60;

fn now() -> u64 {
    STARTED
        .get_or_init(std::time::Instant::now)
        .elapsed()
        .as_secs()
}

/// While a Twitch stream plays (`on`), the hidden Twitch page stays loaded; a few minutes after,
/// it's closed (it runs part of Twitch's site, ~200 MB).
#[tauri::command]
pub async fn twitch_page_keep(app: AppHandle, on: bool) {
    KEEP.store(on, std::sync::atomic::Ordering::SeqCst);
    LAST_USE.store(now(), Ordering::SeqCst);
    // a Twitch stream is opening: the page starts loading now, so it's ready for its ad breaks
    // (made from a background task: making a window on the main thread, where this command runs,
    // locks up on Windows)
    if on {
        tauri::async_runtime::spawn(async move {
            if ensure_window(&app).is_ok() {
                watch_idle(&app);
            }
        });
    }
}

/// Get the page ready before any stream is opened (Settings → Twitch → "Get streams ready ahead
/// of time"): its browser check is the slowest part of asking Twitch as you or for an ad-free
/// copy. It closes again after the usual idle time if no stream is opened.
#[tauri::command]
pub async fn twitch_page_warm(app: AppHandle) {
    LAST_USE.store(now(), Ordering::SeqCst);
    tauri::async_runtime::spawn(async move {
        if ensure_window(&app).is_ok() {
            watch_idle(&app);
        }
    });
}

/// Close the page once it's been unused for a while (checked every minute while it's open).
fn watch_idle(app: &AppHandle) {
    if WATCHING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let Some(window) = app.get_webview_window(LABEL) else {
                break;
            };
            let idle = now().saturating_sub(LAST_USE.load(Ordering::SeqCst));
            if !KEEP.load(std::sync::atomic::Ordering::SeqCst) && idle >= IDLE {
                let _ = app.state::<TwitchFetcher>().ready.send_replace(false);
                let _ = window.close();
                break;
            }
        }
        WATCHING.store(false, std::sync::atomic::Ordering::SeqCst);
    });
}

pub struct TwitchFetcher {
    next_id: AtomicU64,
    ready: tokio::sync::watch::Sender<bool>,
    pending: Mutex<HashMap<u64, oneshot::Sender<String>>>,
}

impl Default for TwitchFetcher {
    fn default() -> Self {
        Self {
            next_id: AtomicU64::new(0),
            ready: tokio::sync::watch::channel(false).0,
            pending: Mutex::new(HashMap::new()),
        }
    }
}

/// Find an ad-free copy: each kind of player in turn; the first whose playlist has no ad.
const BACKUP: &str = r##"
(async () => {
  const CLIENT = "kimne78kx3ncx6brgo4mv6wki5h1ko";
  const channel = __CHANNEL__;
__HEADERS__
  const kinds = [["autoplay", "android"], ["embed", "web"], ["popout", "web"], ["picture-by-picture", "web"], ["site", "web"]];
  const why = [];
  let result = null;
  const query = `query PlaybackAccessToken_Template($login: String!, $playerType: String!, $platform: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) { value signature } }`;
  const isAd = (text) => /twitch-stitched-ad|X-TV-TWITCH-AD|"stitched-ad-/i.test(text) ||
    text.split("\n").some((l) => l.startsWith("#EXTINF") && /,\s*\S/.test(l) && !/,\s*live/i.test(l));
  // every kind of player at once; the first in this order without the ad wins
  const tries = kinds.map(async ([playerType, platform]) => {
    try {
      const r = await fetch("https://gql.twitch.tv/gql", {
        method: "POST",
        headers: await headers(),
        body: JSON.stringify({ query, variables: { login: channel, playerType, platform } }),
      });
      const t = (await r.json())?.data?.streamPlaybackAccessToken;
      if (!t) return { why: `${playerType}: no token` };
      const u = new URL(`https://usher.ttvnw.net/api/channel/hls/${channel}.m3u8`);
      for (const [k, v] of [["sig", t.signature], ["token", t.value], ["allow_source", "true"], ["allow_audio_only", "true"],
        ["fast_bread", "true"], ["player_backend", "mediaplayer"], ["supported_codecs", "h264"], ["p", String(Math.floor(Math.random() * 999999))]]) {
        u.searchParams.set(k, v);
      }
      const master = await (await fetch(u)).text();
      // the highest quality video variant
      const lines = master.split("\n");
      let best = null, bestHeight = -1;
      for (let i = 0; i < lines.length; i++) {
        const m = /RESOLUTION=\d+x(\d+)/.exec(lines[i]);
        if (m && lines[i + 1]?.startsWith("http") && Number(m[1]) > bestHeight) { bestHeight = Number(m[1]); best = lines[i + 1]; }
      }
      if (!best) return { why: `${playerType}: no video` };
      const media = await (await fetch(best)).text();
      if (!media.includes("#EXTINF")) return { why: `${playerType}: empty` };
      // with the ad now: kept, since this copy's ad break may end before the stream's own
      if (isAd(media)) return { why: `${playerType}: ads`, waiting: best };
      return { url: best, kind: playerType };
    } catch (e) {
      return { why: `${playerType}: ${String(e)}` };
    }
  });
  const waiting = [];
  for (const t of tries) {
    const r = await t;
    if (r.url) { result = { status: 200, url: r.url, kind: r.kind }; break; }
    why.push(r.why);
    if (r.waiting) waiting.push(r.waiting);
  }
  if (!result) result = { status: 404, error: why.join("; "), waiting };
  location.href = "https://__HOST__/r?id=__ID__&data=" + encodeURIComponent(JSON.stringify(result));
})();
"##;

/// Twitch's headers, as twitch.tv sends them: with your sign-in (if you signed in to Twitch in
/// StreamHub), the page's device ID and Twitch's browser check (Twitch leaves the opening ad out
/// for a signed-in viewer asking this way, as in your browser).
const HEADERS: &str = r##"
  const cookie = (name) => { const m = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]+)")); return m ? decodeURIComponent(m[1]) : null; };
  let integrity = null;
  const headers = async () => {
    const h = { "Client-ID": CLIENT };
    const auth = cookie("auth-token");
    const device = cookie("unique_id");
    if (!auth) return h;
    h["Authorization"] = "OAuth " + auth;
    if (device) h["X-Device-Id"] = device;
    if (!integrity) {
      try {
        const r = await fetch("https://gql.twitch.tv/integrity", { method: "POST", headers: { ...h } });
        integrity = (await r.json())?.token ?? null;
      } catch (e) {}
    }
    if (integrity) h["Client-Integrity"] = integrity;
    return h;
  };
"##;

/// The stream's master playlist, asked for as you (site player), or why not.
const SIGNED: &str = r##"
(async () => {
  const CLIENT = "kimne78kx3ncx6brgo4mv6wki5h1ko";
  const channel = __CHANNEL__;
__HEADERS__
  let result;
  try {
    const h = await headers();
    if (!h.Authorization) {
      result = { status: 401, error: "not signed in" };
    } else {
      const query = `query PlaybackAccessToken_Template($login: String!, $playerType: String!, $platform: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) { value signature } }`;
      const r = await fetch("https://gql.twitch.tv/gql", { method: "POST", headers: h, body: JSON.stringify({ query, variables: { login: channel, playerType: "site", platform: "web" } }) });
      const t = (await r.json())?.data?.streamPlaybackAccessToken;
      if (!t) {
        result = { status: 404, error: "no token" };
      } else {
        const u = new URL(`https://usher.ttvnw.net/api/channel/hls/${channel}.m3u8`);
        for (const [k, v] of [["sig", t.signature], ["token", t.value], ["allow_source", "true"], ["allow_audio_only", "true"],
          ["fast_bread", "true"], ["player_backend", "mediaplayer"], ["playlist_include_framerate", "true"], ["supported_codecs", "h264"],
          ["p", String(Math.floor(Math.random() * 999999))]]) {
          u.searchParams.set(k, v);
        }
        result = { status: 200, url: u.href };
      }
    }
  } catch (e) {
    result = { status: 0, error: String(e) };
  }
  location.href = "https://__HOST__/r?id=__ID__&data=" + encodeURIComponent(JSON.stringify(result));
})();
"##;

/// Whether you're signed in to Twitch in StreamHub's Twitch page.
const STATUS: &str = r##"
(async () => {
  const signedIn = /(?:^|; )auth-token=/.test(document.cookie);
  location.href = "https://__HOST__/r?id=__ID__&data=" + encodeURIComponent(JSON.stringify({ status: 200, signedIn }));
})();
"##;

fn navigation(app: &AppHandle, url: &tauri::Url) -> bool {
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
            let tx = app
                .state::<TwitchFetcher>()
                .pending
                .lock()
                .unwrap()
                .remove(&id);
            if let Some(tx) = tx {
                let _ = tx.send(data);
            }
        }
        return false;
    }
    url.scheme() == "https" && url.host_str() == Some("www.twitch.tv")
}

fn ensure_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return Ok(window);
    }
    let nav_app = app.clone();
    let load_app = app.clone();
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(PAGE.parse().unwrap()))
        .title("StreamHub Twitch")
        .visible(false)
        .skip_taskbar(true)
        .focused(false)
        .inner_size(400.0, 300.0)
        .on_navigation(move |url| navigation(&nav_app, url))
        .on_page_load(move |_, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished)
                && payload.url().host_str() == Some("www.twitch.tv")
            {
                let _ = load_app.state::<TwitchFetcher>().ready.send_replace(true);
            }
        })
        .build()
        .map_err(|e| e.to_string())
}

/// What the hidden page found: an ad-free copy, or the copies that have the ad now (each copy's ad
/// break can end before the stream's own: the player watches them).
pub struct Backup {
    pub url: Option<String>,
    pub waiting: Vec<String>,
}

/// Run one of the scripts above in the hidden Twitch page; its JSON answer.
async fn run(app: &AppHandle, script: &str, channel: &str) -> Result<serde_json::Value, String> {
    LAST_USE.store(now(), Ordering::SeqCst);
    let window = ensure_window(app)?;
    watch_idle(app);
    let fetcher = app.state::<TwitchFetcher>();
    let mut ready = fetcher.ready.subscribe();
    tokio::time::timeout(Duration::from_secs(15), ready.wait_for(|r| *r))
        .await
        .map_err(|_| "Twitch's page didn't load in time".to_string())?
        .map_err(|e| e.to_string())?;
    let id = fetcher.next_id.fetch_add(1, Ordering::SeqCst) + 1;
    let (tx, rx) = oneshot::channel();
    fetcher.pending.lock().unwrap().insert(id, tx);
    let script = script
        .replace("__HEADERS__", HEADERS)
        .replace("__CHANNEL__", &serde_json::to_string(channel).unwrap())
        .replace("__HOST__", RESULT_HOST)
        .replace("__ID__", &id.to_string());
    // a page that doesn't answer is closed, so the next try makes a fresh one
    let reset = |app: &AppHandle| {
        let _ = app.state::<TwitchFetcher>().ready.send_replace(false);
        if let Some(window) = app.get_webview_window(LABEL) {
            let _ = window.close();
        }
    };
    if let Err(e) = window.eval(&script) {
        fetcher.pending.lock().unwrap().remove(&id);
        reset(app);
        return Err(e.to_string());
    }
    let data = match tokio::time::timeout(Duration::from_secs(20), rx).await {
        Ok(Ok(data)) => data,
        _ => {
            fetcher.pending.lock().unwrap().remove(&id);
            reset(app);
            return Err("Twitch's page didn't answer in time".into());
        }
    };
    serde_json::from_str(&data).map_err(|e| e.to_string())
}

fn valid_channel(channel: &str) -> Option<String> {
    let channel = channel.to_ascii_lowercase();
    (!channel.is_empty()
        && channel
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_'))
    .then_some(channel)
}

/// The stream's master playlist asked for as you (only when you signed in to Twitch in StreamHub).
pub async fn signed_master(app: &AppHandle, channel: &str) -> Result<String, String> {
    let channel = valid_channel(channel).ok_or("bad channel")?;
    let value = run(app, SIGNED, &channel).await?;
    match value["url"].as_str() {
        Some(url) if url.starts_with("https://usher.ttvnw.net/") => Ok(url.to_string()),
        _ => Err(value["error"].as_str().unwrap_or("no stream").to_string()),
    }
}

/// Signed in to Twitch in StreamHub's Twitch page.
#[tauri::command]
pub async fn twitch_page_signed_in(app: AppHandle) -> Result<bool, String> {
    let value = run(&app, STATUS, "").await?;
    Ok(value["signedIn"].as_bool().unwrap_or(false))
}

/// Sign in to Twitch on Twitch's own page (in StreamHub); the hidden Twitch page then asks as you.
#[tauri::command]
pub async fn twitch_page_login(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LOGIN) {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    let browser = app.clone();
    let window = WebviewWindowBuilder::new(
        &app,
        LOGIN,
        WebviewUrl::External("https://www.twitch.tv/login".parse().unwrap()),
    )
    .title("Sign in to Twitch - StreamHub")
    .inner_size(1000.0, 780.0)
    .center()
    .on_navigation(move |url| {
        let host = url.host_str().unwrap_or_default();
        let under = |d: &str| host == d || host.ends_with(&format!(".{d}"));
        let allowed = url.scheme() == "https"
            && [
                "twitch.tv",
                "twitchcdn.net",
                "ttvnw.net",
                "jtvnw.net",
                "arkoselabs.com",
                "hcaptcha.com",
                "recaptcha.net",
                "google.com",
                "gstatic.com",
            ]
            .iter()
            .any(|d| under(d));
        if !allowed && url.scheme() == "https" {
            use tauri_plugin_opener::OpenerExt;
            let _ = browser.opener().open_url(url.as_str(), None::<&str>);
        }
        allowed || url.scheme() == "about" || url.scheme() == "blob" || url.scheme() == "data"
    })
    .build()
    .map_err(|e| e.to_string())?;
    let closed = app.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Destroyed = event {
            // the hidden page reloads, so it has the new sign-in
            if let Some(page) = closed.get_webview_window(LABEL) {
                let _ = closed.state::<TwitchFetcher>().ready.send_replace(false);
                let _ = page.eval(&format!(
                    "location.href = {}",
                    serde_json::to_string(PAGE).unwrap()
                ));
            }
            let _ = tauri::Emitter::emit(&closed, "twitch-page-login-closed", ());
        }
    });
    // close the window once Twitch has signed you in (back on twitch.tv, off the login page)
    let watcher = app.clone();
    tauri::async_runtime::spawn(async move {
        let url: tauri::Url = "https://www.twitch.tv/".parse().unwrap();
        loop {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            let Some(window) = watcher.get_webview_window(LOGIN) else {
                return;
            };
            let Ok(cookies) = window.cookies_for_url(url.clone()) else {
                continue;
            };
            if cookies
                .iter()
                .any(|c| c.name() == "auth-token" && !c.value().is_empty())
            {
                tokio::time::sleep(Duration::from_millis(1500)).await;
                let _ = window.close();
                return;
            }
        }
    });
    Ok(())
}

/// Sign out of Twitch in StreamHub's Twitch page.
#[tauri::command]
pub async fn twitch_page_logout(app: AppHandle) -> Result<(), String> {
    let script = r##"(async () => {
  for (const name of ["auth-token", "login", "name", "persistent", "twilight-user", "api_token"]) {
    for (const domain of [".twitch.tv", "www.twitch.tv", ""]) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/` + (domain ? `; domain=${domain}` : "");
    }
  }
  location.href = "https://__HOST__/r?id=__ID__&data=" + encodeURIComponent(JSON.stringify({ status: 200 }));
})();"##;
    run(&app, script, "").await.map(|_| ())
}

/// An ad-free copy of a live stream (its media playlist address), from the hidden Twitch page.
pub async fn backup(app: &AppHandle, channel: &str) -> Result<Backup, String> {
    let channel = valid_channel(channel).ok_or("bad channel")?;
    let value = run(app, BACKUP, &channel).await?;
    let waiting: Vec<String> = value["waiting"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|u| u.as_str())
                .filter(|u| u.starts_with("https://") && u.contains(".ttvnw.net/"))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    match value["url"].as_str() {
        Some(url) if url.starts_with("https://") => Ok(Backup {
            url: Some(url.to_string()),
            waiting,
        }),
        _ if !waiting.is_empty() => Ok(Backup { url: None, waiting }),
        _ => Err(value["error"]
            .as_str()
            .unwrap_or("no ad-free copy")
            .to_string()),
    }
}
