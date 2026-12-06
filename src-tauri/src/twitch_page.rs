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
const PAGE: &str = "https://www.twitch.tv/robots.txt";
const RESULT_HOST: &str = "streamhub-twitch.invalid";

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
        headers: { "Client-ID": CLIENT },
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

/// Load the hidden Twitch page at startup, so the first ad break doesn't wait for it.
pub fn preload(app: &AppHandle) {
    let _ = ensure_window(app);
}

/// What the hidden page found: an ad-free copy, or the copies that have the ad now (each copy's ad
/// break can end before the stream's own: the player watches them).
pub struct Backup {
    pub url: Option<String>,
    pub waiting: Vec<String>,
}

/// An ad-free copy of a live stream (its media playlist address), from the hidden Twitch page.
pub async fn backup(app: &AppHandle, channel: &str) -> Result<Backup, String> {
    let channel = channel.to_ascii_lowercase();
    if channel.is_empty()
        || !channel
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err("bad channel".into());
    }
    let window = ensure_window(app)?;
    let fetcher = app.state::<TwitchFetcher>();
    let mut ready = fetcher.ready.subscribe();
    tokio::time::timeout(Duration::from_secs(20), ready.wait_for(|r| *r))
        .await
        .map_err(|_| "Twitch's page didn't load in time".to_string())?
        .map_err(|e| e.to_string())?;
    let id = fetcher.next_id.fetch_add(1, Ordering::SeqCst) + 1;
    let (tx, rx) = oneshot::channel();
    fetcher.pending.lock().unwrap().insert(id, tx);
    let script = BACKUP
        .replace("__CHANNEL__", &serde_json::to_string(&channel).unwrap())
        .replace("__HOST__", RESULT_HOST)
        .replace("__ID__", &id.to_string());
    if let Err(e) = window.eval(&script) {
        fetcher.pending.lock().unwrap().remove(&id);
        return Err(e.to_string());
    }
    let data = match tokio::time::timeout(Duration::from_secs(25), rx).await {
        Ok(Ok(data)) => data,
        _ => {
            fetcher.pending.lock().unwrap().remove(&id);
            return Err("Twitch's page didn't answer in time".into());
        }
    };
    let value: serde_json::Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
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
