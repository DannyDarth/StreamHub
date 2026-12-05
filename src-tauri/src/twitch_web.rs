//! Watching as you: StreamHub can ask Twitch for streams with your own Twitch sign-in (from
//! Twitch's own sign-in page), the way twitch.tv does in a browser. Twitch then treats StreamHub
//! like your browser (for example a channel's opening ad may be skipped, and a subscription or
//! Turbo removes ads). The sign-in is only sent to Twitch itself.

use std::sync::RwLock;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

static TOKEN: RwLock<Option<String>> = RwLock::new(None);
static DEVICE: RwLock<Option<String>> = RwLock::new(None);
const DEVICE_FILE: &str = "twitch-device-id";

/// StreamHub's own Twitch device ID, kept between runs (like a browser's). Twitch shows a device
/// the opening ad once, then leaves it out for a while (on any channel): StreamHub's player plays
/// that ad hidden and muted, so later streams start straight away.
pub fn device_id() -> String {
    if let Some(id) = DEVICE.read().ok().and_then(|d| d.clone()) {
        return id;
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let id = format!("{:032x}", nanos ^ ((std::process::id() as u128) << 64));
    *DEVICE.write().unwrap() = Some(id.clone());
    id
}
const FILE: &str = "twitch-web-token";
const LABEL: &str = "twitch-web-login";

/// Your Twitch sign-in for playback, if you signed in.
pub fn token() -> Option<String> {
    TOKEN.read().ok()?.clone()
}

fn path(app: &AppHandle) -> Option<std::path::PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join(FILE))
}

/// At startup: the saved sign-in and device ID.
pub fn load(app: &AppHandle) {
    if let Ok(dir) = app.path().app_local_data_dir() {
        let file = dir.join(DEVICE_FILE);
        match std::fs::read_to_string(&file) {
            Ok(id) if id.trim().len() == 32 && id.trim().chars().all(|c| c.is_ascii_hexdigit()) => {
                *DEVICE.write().unwrap() = Some(id.trim().to_string());
            }
            _ => {
                let _ = std::fs::create_dir_all(&dir);
                let _ = std::fs::write(file, device_id());
            }
        }
    }
    let Some(p) = path(app) else { return };
    if let Ok(text) = std::fs::read_to_string(p) {
        let t = text.trim();
        if valid(t) {
            *TOKEN.write().unwrap() = Some(t.to_string());
        }
    }
}

fn valid(token: &str) -> bool {
    (20..=64).contains(&token.len()) && token.chars().all(|c| c.is_ascii_alphanumeric())
}

fn save(app: &AppHandle, token: Option<&str>) {
    if let Some(p) = path(app) {
        match token {
            Some(t) => {
                if let Some(dir) = p.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                let _ = std::fs::write(p, t);
            }
            None => {
                let _ = std::fs::remove_file(p);
            }
        }
    }
    *TOKEN.write().unwrap() = token.map(str::to_string);
}

#[tauri::command]
pub fn twitch_web_signed_in() -> bool {
    token().is_some()
}

#[tauri::command]
pub fn twitch_web_logout(app: AppHandle) {
    save(&app, None);
}

/// Sign in on Twitch's own page; the window closes by itself once you're signed in.
#[tauri::command]
pub async fn twitch_web_login(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    let browser = app.clone();
    let window = WebviewWindowBuilder::new(
        &app,
        LABEL,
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
            let _ = closed.emit("twitch-web-login-closed", token().is_some());
        }
    });

    // watch for Twitch's sign-in cookie, then close the window
    let watcher = app.clone();
    tauri::async_runtime::spawn(async move {
        let url: tauri::Url = "https://www.twitch.tv/".parse().unwrap();
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
            let Some(window) = watcher.get_webview_window(LABEL) else {
                return;
            };
            let Ok(cookies) = window.cookies_for_url(url.clone()) else {
                continue;
            };
            if let Some(c) = cookies.iter().find(|c| c.name() == "auth-token") {
                let value = c.value().trim().to_string();
                if valid(&value) {
                    save(&watcher, Some(&value));
                    let _ = window.close();
                    return;
                }
            }
        }
    });
    Ok(())
}
