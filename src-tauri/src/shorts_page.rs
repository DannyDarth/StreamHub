//! The Shorts tab as YouTube's own Shorts page (youtube.com/shorts) inside StreamHub, with the ads
//! taken out: YouTube's player, swiping, volume and quality, signed in with your account.
//!
//! No ads: Brave's ad-blocking engine (adblocker.rs) with uBlock Origin's lists runs first, taking
//! ads out of YouTube's data and hiding ad boxes; StreamHub's own ad removal is a backup (the ad
//! entries in the Shorts list, marked with adClientParams, and the player's ad placements). If an
//! ad shows anyway, it's muted and skipped at once.
//! Your filters (AI-labelled, hidden channels and words, English only) take Shorts out of the list
//! the same way, before the page sees it.

use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};
use tauri_plugin_opener::OpenerExt;

const LABEL: &str = "yt-shorts";

/// Being made: a second call meanwhile only moves it (two pages would play over each other).
static SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static HIDES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static CREATING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
const HOME: &str = "https://www.youtube.com/shorts";

/// Runs in the Shorts page before YouTube's own scripts.
const SCRIPT: &str = r##"
(() => {
  if (window.__streamhubShorts) return;
  window.__streamhubShorts = true;
  const filters = () => window.__shFilters || { hideAi: true, words: [], channels: [], names: [], english: false, en: [], foreign: [] };

  // ---- StreamHub's look: only the Shorts, no YouTube header or menu; ad boxes hidden ----
  const style = document.createElement("style");
  style.textContent = `
    #masthead-container, tp-yt-app-drawer, ytd-mini-guide-renderer, #guide { display: none !important; }
    ytd-app { --ytd-masthead-height: 0px !important; }
    ytd-page-manager { margin-top: 0 !important; margin-left: 0 !important; }
    ytd-shorts { --ytd-shorts-player-height: calc(100vh - 32px) !important; }
    html, body, ytd-app { background: #0e0e14 !important; }
    ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-reel-video-renderer:has(ytd-ad-slot-renderer),
    #player-ads, .ytp-ad-module, .ytp-ad-overlay-container { display: none !important; }
  `;
  const addStyle = () => (document.head || document.documentElement).appendChild(style);
  if (document.documentElement) addStyle(); else document.addEventListener("DOMContentLoaded", addStyle);

  // ---- ads out of YouTube's answers ----
  const AD_KEYS = ["adPlacements", "adSlots", "playerAds", "adBreakHeartbeatParams"];
  const blocked = new Set();
  const isAd = (entry) => {
    const ep = entry && entry.command && entry.command.reelWatchEndpoint;
    if (!ep || typeof ep.videoId !== "string") return true;
    if (ep.adClientParams || Object.keys(ep).some((k) => /^ad[A-Z]/.test(k))) return true;
    return false;
  };
  const prune = (data) => {
    if (!data || typeof data !== "object") return data;
    for (const k of AD_KEYS) if (k in data) delete data[k];
    if (data.playerResponse) prune(data.playerResponse);
    if (Array.isArray(data.entries)) {
      data.entries = data.entries.filter((e) => !isAd(e) && !blocked.has(e.command.reelWatchEndpoint.videoId));
    }
    return data;
  };
  const parse = JSON.parse;
  JSON.parse = function (...args) {
    const value = parse.apply(this, args);
    try {
      if (value && typeof value === "object" && (AD_KEYS.some((k) => k in value) || Array.isArray(value.entries))) prune(value);
    } catch (e) {}
    return value;
  };
  const json = Response.prototype.json;
  Response.prototype.json = async function () {
    const value = await json.call(this);
    try { prune(value); } catch (e) {}
    return value;
  };

  // ---- your filters: Shorts checked before the page gets them ----
  const realFetch = window.fetch.bind(window);
  const known = new Map(); // id -> { ai, title, channel, channelId }
  const innertube = async (endpoint, body) => {
    const cfg = window.ytcfg && window.ytcfg.get ? window.ytcfg : null;
    const context = (cfg && cfg.get("INNERTUBE_CONTEXT")) || { client: { clientName: "WEB", clientVersion: "2.20251120.01.00", hl: "en", gl: "US" } };
    const r = await realFetch(`/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context, ...body }),
    });
    return r.ok ? parse(await r.text()) : null;
  };
  const marked = (node) => {
    if (!node || typeof node !== "object") return false;
    if (node.howThisWasMadeSectionViewModel) return /answer\/15447836/.test(JSON.stringify(node.howThisWasMadeSectionViewModel));
    for (const k in node) if (marked(node[k])) return true;
    return false;
  };
  const details = async (id) => {
    if (known.has(id)) return known.get(id);
    const f = filters();
    const [player, next] = await Promise.all([
      innertube("player", { videoId: id }).catch(() => null),
      f.hideAi ? innertube("next", { videoId: id }).catch(() => null) : null,
    ]);
    const d = (player && player.videoDetails) || {};
    const info = {
      ai: next ? marked(next) : false,
      title: d.title || "",
      description: (d.shortDescription || "").slice(0, 400),
      channel: d.author || "",
      channelId: d.channelId || null,
    };
    known.set(id, info);
    return info;
  };
  const notEnglish = (title, description) => {
    const f = filters();
    const EN = new Set(f.en || []), FOREIGN = new Set(f.foreign || []);
    const text = `${title} ${description}`.replace(/https?:\/\/\S+/g, " ").replace(/@\S+/g, " ").replace(/#/g, " ");
    const letters = text.match(/\p{L}/gu) || [];
    if (letters.length >= 4) {
      const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
      if (latin / letters.length < 0.8) return true;
      const accented = letters.filter((c) => /[^a-zA-Z]/.test(c) && /\p{Script=Latin}/u.test(c)).length;
      if (accented / letters.length > 0.02) return true;
    }
    const words = text.toLowerCase().match(/\p{L}+/gu) || [];
    const english = words.filter((w) => EN.has(w)).length;
    const foreign = words.filter((w) => FOREIGN.has(w) && !EN.has(w)).length;
    if (foreign > english) return true;
    const other = words.filter((w) => !EN.has(w) && !/^\d+$/.test(w)).length;
    if (other >= 3 && other > english * 2) return true;
    return words.length >= 3 && english === 0;
  };
  const keep = async (id) => {
    const f = filters();
    const info = await details(id);
    if (f.hideAi && info.ai) return false;
    if (info.channelId && (f.channels || []).includes(info.channelId)) return false;
    if (info.channel && (f.names || []).includes(info.channel.toLowerCase())) return false;
    const title = info.title.toLowerCase();
    if ((f.words || []).some((w) => title.includes(w))) return false;
    if (f.english && info.title && notEnglish(info.title, info.description)) return false;
    return true;
  };
  // with what's known already (no waiting): is this Short still wanted?
  const stillWanted = (info) => {
    const f = filters();
    if (info.channelId && (f.channels || []).includes(info.channelId)) return false;
    if (info.channel && (f.names || []).includes(info.channel.toLowerCase())) return false;
    return true;
  };
  const filterEntries = async (data) => {
    if (!data || !Array.isArray(data.entries)) return;
    const ids = data.entries.filter((e) => !isAd(e)).map((e) => e.command.reelWatchEndpoint.videoId);
    let i = 0;
    const worker = async () => {
      while (i < ids.length) {
        const id = ids[i++];
        try { if (!(await keep(id))) blocked.add(id); } catch (e) {}
      }
    };
    // never hold the page up for long: what isn't checked in time stays
    await Promise.race([
      Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]),
      new Promise((r) => setTimeout(r, 4000)),
    ]);
  };
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const response = await realFetch(input, init);
    if (!/\/youtubei\/v1\/reel\/reel_watch_sequence/.test(url)) return response;
    try {
      const data = parse(await response.clone().text());
      await filterEntries(data);
      prune(data);
      return new Response(JSON.stringify(data), { status: response.status, statusText: response.statusText, headers: response.headers });
    } catch (e) {
      return response;
    }
  };

  // ---- StreamHub's Hide channel button over the Short ----
  const hideButton = document.createElement("button");
  hideButton.textContent = "⊘ Hide channel";
  hideButton.title = "Hide this channel everywhere in StreamHub's YouTube (undo in Settings → YouTube)";
  hideButton.style.cssText = "position:fixed;top:10px;right:12px;z-index:2147483647;padding:7px 12px;border:0;border-radius:999px;background:rgba(0,0,0,0.7);color:#fff;font:600 13px system-ui,sans-serif;cursor:pointer";
  hideButton.addEventListener("click", async () => {
    const id = (location.pathname.match(/\/shorts\/([A-Za-z0-9_-]{11})/) || [])[1];
    if (!id) return;
    hideButton.textContent = "…";
    let info = null;
    try { info = await details(id); } catch (e) {}
    hideButton.textContent = "⊘ Hide channel";
    if (!info || !info.channel) return;
    // StreamHub picks this up (it's not a page that opens)
    const q = new URLSearchParams({ id: info.channelId || "", name: info.channel });
    location.href = "https://streamhub.invalid/hide-channel?" + q.toString();
  });
  const addButton = () => document.body && !hideButton.isConnected && document.body.appendChild(hideButton);
  setInterval(addButton, 1000);

  // ---- one Short's sound at a time ----
  // Every video and audio player YouTube starts is kept track of, also ones that aren't on the page
  // (YouTube readies the next Short in a player of its own, and that one could play too): only the
  // Short on screen plays.
  const media = new Set();
  const onScreen = () =>
    [...document.querySelectorAll("video")].find((v) => {
      const r = v.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top < innerHeight / 2 && r.bottom > innerHeight / 2;
    }) || null;
  const realPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    media.add(this);
    // out of sight (another StreamHub tab), or not the Short on screen: it doesn't play
    // (one on the page that isn't on screen yet may be the next Short arriving: the check below
    // stops it if it doesn't come into view)
    if (window.__shHidden || !this.isConnected) return Promise.resolve();
    return realPlay.apply(this, args);
  };
  const quiet = () => {
    for (const v of document.querySelectorAll("video, audio")) media.add(v);
    const shown = window.__shHidden ? null : onScreen();
    for (const m of media) {
      if (!m.isConnected && m.paused) { media.delete(m); continue; }
      if (!m.paused && m !== shown) m.pause();
    }
  };
  document.addEventListener("play", () => setTimeout(quiet, 400), true);
  setInterval(quiet, 300);

  // ---- an ad that shows anyway, or a Short that was filtered: muted and skipped ----
  const next = () => {
    const button = document.querySelector("#navigation-button-down button, #navigation-button-down ytd-button-renderer button");
    if (button) button.click();
    else document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, bubbles: true }));
  };
  let skipping = 0;
  setInterval(() => {
    if (window.__shHidden) return;
    // stay on the Shorts
    if (!location.pathname.startsWith("/shorts")) {
      location.replace("/shorts");
      return;
    }
    const active = document.querySelector("ytd-reel-video-renderer[is-active]") || document.querySelector("ytd-shorts");
    const player = document.querySelector("#shorts-player") || document.querySelector(".html5-video-player");
    const id = (location.pathname.match(/\/shorts\/([A-Za-z0-9_-]{11})/) || [])[1];
    const ad =
      (player && (player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting"))) ||
      (active && active.querySelector("ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, [is-ad], .ytd-ad-slot-renderer")) ||
      (id && blocked.has(id)) ||
      (id && known.has(id) && !stillWanted(known.get(id)));
    if (ad && Date.now() - skipping > 1200) {
      skipping = Date.now();
      for (const v of document.querySelectorAll("video")) v.muted = true;
      next();
    }
  }, 300);
})();
"##;

/// Back in sight: the Short on screen plays again.
const SHOWN_AGAIN: &str = r#"
if (window.__shHidden) {
  window.__shHidden = false;
  const onScreen = [...document.querySelectorAll("video")].find((v) => {
    const r = v.getBoundingClientRect();
    return r.width > 0 && r.top < innerHeight / 2 && r.bottom > innerHeight / 2;
  });
  if (onScreen) onScreen.play().catch(() => {});
}
"#;

fn allowed(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let under = |domain: &str| host == domain || host.ends_with(&format!(".{domain}"));
    url.scheme() == "https" && (under("youtube.com") || under("google.com"))
}

fn page(app: &AppHandle) -> Option<tauri::Webview> {
    app.get_webview(LABEL)
}

/// The filters as JSON StreamHub sent (checked to be JSON before going into the page).
fn filters_js(filters: &str) -> Result<String, String> {
    let value: serde_json::Value = serde_json::from_str(filters).map_err(|e| e.to_string())?;
    Ok(format!("window.__shFilters = {};", value))
}

/// Show the Shorts page at this place in StreamHub's window (made the first time).
#[tauri::command]
pub async fn ys_show(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    filters: String,
) -> Result<(), String> {
    let set = filters_js(&filters)?;
    let (width, height) = (width.max(1.0), height.max(1.0));
    SHOWN.store(true, std::sync::atomic::Ordering::SeqCst);
    HIDES.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    if let Some(page) = page(&app) {
        let _ = page.set_position(LogicalPosition::new(x, y));
        let _ = page.set_size(LogicalSize::new(width, height));
        let _ = page.eval(&format!("{set}\n{SHOWN_AGAIN}"));
        return Ok(());
    }
    if CREATING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Err("busy".into());
    }
    // Brave's engine's rules for YouTube (uBlock Origin's lists) run first; StreamHub's own ad
    // removal stays as a backup
    let brave = crate::adblocker::youtube_rules(&app).await.to_js();
    let made = make(&app, x, y, width, height, &format!("{set}\n{brave}"));
    CREATING.store(false, std::sync::atomic::Ordering::SeqCst);
    made
}

fn make(app: &AppHandle, x: f64, y: f64, width: f64, height: f64, set: &str) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or("StreamHub's window is missing")?;
    let nav_app = app.clone();
    let builder = WebviewBuilder::new(
        LABEL,
        WebviewUrl::External(HOME.parse().map_err(|e| format!("{e}"))?),
    )
    .initialization_script(&format!("{set}\n{SCRIPT}"))
    .background_color(tauri::window::Color(14, 14, 20, 255))
    .on_navigation(move |url| {
        if url.host_str() == Some("streamhub.invalid") && url.path() == "/hide-channel" {
            let mut id = String::new();
            let mut name = String::new();
            for (k, v) in url.query_pairs() {
                match k.as_ref() {
                    "id" => id = v.into_owned(),
                    "name" => name = v.into_owned(),
                    _ => {}
                }
            }
            let id_ok = id.is_empty()
                || (id.len() <= 40
                    && id
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
            if id_ok && !name.is_empty() && name.len() <= 200 {
                let _ = tauri::Emitter::emit(
                    &nav_app,
                    "shorts-hide-channel",
                    serde_json::json!({ "id": id, "name": name }),
                );
            }
            return false;
        }
        if allowed(url) {
            return true;
        }
        if url.scheme() == "https" || url.scheme() == "http" {
            let _ = nav_app.opener().open_url(url.as_str(), None::<&str>);
        }
        false
    });
    window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width, height),
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Hide the Shorts page (another tab, or StreamHub's player opened): out of sight and paused.
#[tauri::command]
pub async fn ys_hide(app: AppHandle) -> Result<(), String> {
    if SHOWN.swap(false, std::sync::atomic::Ordering::SeqCst) {
        // closed after a while hidden, to free its memory (it's made again when Shorts is opened)
        let hide = HIDES.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(5 * 60)).await;
            if HIDES.load(std::sync::atomic::Ordering::SeqCst) == hide
                && !SHOWN.load(std::sync::atomic::Ordering::SeqCst)
            {
                if let Some(page) = page(&app) {
                    let _ = page.close();
                }
            }
        });
    }
    if let Some(page) = page(&app) {
        let _ = page.eval(
            "window.__shHidden = true; for (const v of document.querySelectorAll('video')) v.pause();",
        );
        let _ = page.set_position(LogicalPosition::new(-20_000.0, 0.0));
    }
    Ok(())
}

/// Start the Shorts over (Refresh).
#[tauri::command]
pub async fn ys_reload(app: AppHandle) -> Result<(), String> {
    if let Some(page) = page(&app) {
        let _ = page.eval("location.replace('/shorts')");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_on_youtube() {
        let ok = |u: &str| allowed(&u.parse().unwrap());
        assert!(ok("https://www.youtube.com/shorts/abc"));
        assert!(ok("https://accounts.google.com/signin"));
        assert!(!ok("https://example.com/"));
        assert!(!ok("http://www.youtube.com/"));
    }

    #[test]
    fn filters_must_be_json() {
        assert!(filters_js("{\"hideAi\":true}").is_ok());
        assert!(filters_js("alert(1)").is_err());
    }
}
