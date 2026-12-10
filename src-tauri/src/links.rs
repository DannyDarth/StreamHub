//! YouTube links opened from outside StreamHub: `streamhub://open?url=<link>` (what the browser
//! extension sends), or a YouTube link given to StreamHub.exe. Windows starts StreamHub with the
//! link; if StreamHub is already running, the single-instance plugin hands it the link instead.

use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

/// A link StreamHub was started with, until the page asks for it.
static PENDING: Mutex<Option<String>> = Mutex::new(None);

/// The first argument that's a link StreamHub opens.
pub fn from_args<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    args.into_iter().skip(1).find_map(|arg| link(&arg))
}

/// The YouTube link in `arg`: a streamhub:// link's url, or a YouTube link itself.
fn link(arg: &str) -> Option<String> {
    let arg = arg.trim().trim_matches('"');
    let url = if arg.to_ascii_lowercase().starts_with("streamhub:") {
        let parsed = reqwest::Url::parse(arg).ok()?;
        parsed
            .query_pairs()
            .find(|(k, _)| k == "url")?
            .1
            .into_owned()
    } else {
        arg.to_string()
    };
    let parsed = reqwest::Url::parse(&url).ok()?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let youtube = host == "youtu.be" || host == "youtube.com" || host.ends_with(".youtube.com");
    youtube.then(|| parsed.to_string())
}

/// At startup: keep the link StreamHub was started with for the page.
pub fn remember_launch_link() {
    if let Some(url) = from_args(std::env::args()) {
        *PENDING.lock().unwrap() = Some(url);
    }
}

/// A second StreamHub was started with these arguments: open its link here.
pub fn second_instance(app: &AppHandle, args: Vec<String>) {
    if let Some(url) = from_args(args) {
        let _ = app.emit("open-link", url);
    }
}

/// The link StreamHub was started with, once.
#[tauri::command]
pub fn take_launch_link() -> Option<String> {
    PENDING.lock().unwrap().take()
}

/// Make streamhub:// links open StreamHub (for this Windows user). Rewritten at every start so it
/// follows StreamHub when it moves (portable copies).
pub fn register_scheme() {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let exe = exe.to_string_lossy().to_string();
        let key = r"HKCU\Software\Classes\streamhub";
        let entries: [(String, Option<&str>, String); 4] = [
            (key.into(), None, "URL:StreamHub".into()),
            (key.into(), Some("URL Protocol"), String::new()),
            (format!(r"{key}\DefaultIcon"), None, format!("\"{exe}\",0")),
            (
                format!(r"{key}\shell\open\command"),
                None,
                format!("\"{exe}\" \"%1\""),
            ),
        ];
        for (path, name, value) in entries {
            let mut command = std::process::Command::new("reg");
            command.args(["add", &path]);
            match name {
                Some(name) => command.args(["/v", name]),
                None => command.arg("/ve"),
            };
            command.args(["/t", "REG_SZ", "/d", &value, "/f"]);
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            let _ = command.output();
        }
    }
}

/// The browser extension's ID (fixed by the key in its manifest).
const EXTENSION_ID: &str = "bpnkckddlblgogfojnahoiphpooanoaj";
const HOST_NAME: &str = "com.streamhub.links";

/// Started by the browser as the extension's helper ("native messaging"): the browser passes the
/// extension's address first. Read its one message ({"url": …}), start StreamHub with the link
/// (a running StreamHub gets it from the second launch), answer {"ok": true} and exit. No browser
/// prompt, unlike streamhub:// links.
pub fn native_host() -> bool {
    use std::io::{Read, Write};
    let is_host = std::env::args()
        .skip(1)
        .any(|a| a.starts_with("chrome-extension://"));
    if !is_host {
        return false;
    }
    let mut ok = false;
    let mut len = [0u8; 4];
    let mut stdin = std::io::stdin();
    if stdin.read_exact(&mut len).is_ok() {
        let n = u32::from_ne_bytes(len) as usize;
        if n > 0 && n < 64 * 1024 {
            let mut body = vec![0u8; n];
            if stdin.read_exact(&mut body).is_ok() {
                let url = serde_json::from_slice::<serde_json::Value>(&body)
                    .ok()
                    .and_then(|v| v["url"].as_str().and_then(link));
                if let (Some(url), Ok(exe)) = (url, std::env::current_exe()) {
                    // its own process, not tied to the browser's pipes
                    ok = std::process::Command::new(exe)
                        .arg(url)
                        .stdin(std::process::Stdio::null())
                        .stdout(std::process::Stdio::null())
                        .stderr(std::process::Stdio::null())
                        .spawn()
                        .is_ok();
                }
            }
        }
    }
    let reply = serde_json::json!({ "ok": ok }).to_string();
    let mut out = std::io::stdout();
    let _ = out.write_all(&(reply.len() as u32).to_ne_bytes());
    let _ = out.write_all(reply.as_bytes());
    let _ = out.flush();
    true
}

/// Let the browsers start StreamHub as the extension's helper (Chrome, Brave, Edge), for this
/// Windows user: a small file saying where StreamHub is, and a registry entry pointing to it.
pub fn register_native_host(app: &AppHandle) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        let Ok(dir) = app.path().app_local_data_dir() else {
            return;
        };
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join(format!("{HOST_NAME}.json"));
        let manifest = serde_json::json!({
            "name": HOST_NAME,
            "description": "Opens YouTube links in StreamHub",
            "path": exe.to_string_lossy(),
            "type": "stdio",
            "allowed_origins": [format!("chrome-extension://{EXTENSION_ID}/")],
        });
        if std::fs::write(&file, manifest.to_string()).is_err() {
            return;
        }
        let file = file.to_string_lossy().to_string();
        for browser in [
            r"Software\Google\Chrome",
            r"Software\BraveSoftware\Brave-Browser",
            r"Software\Microsoft\Edge",
        ] {
            let key = format!(r"HKCU\{browser}\NativeMessagingHosts\{HOST_NAME}");
            let mut command = std::process::Command::new("reg");
            command.args(["add", &key, "/ve", "/t", "REG_SZ", "/d", &file, "/f"]);
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            let _ = command.output();
        }
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// The browser extension's files, written where the user can load them ("Load unpacked").
const EXTENSION: [(&str, &str); 7] = [
    (
        "content.js",
        include_str!("../../browser-extension/content.js"),
    ),
    (
        "manifest.json",
        include_str!("../../browser-extension/manifest.json"),
    ),
    (
        "background.js",
        include_str!("../../browser-extension/background.js"),
    ),
    (
        "open.html",
        include_str!("../../browser-extension/open.html"),
    ),
    ("open.js", include_str!("../../browser-extension/open.js")),
    ("open.css", include_str!("../../browser-extension/open.css")),
    (
        "README.txt",
        include_str!("../../browser-extension/README.txt"),
    ),
];

/// Write the browser extension to StreamHub's folder and show it in File Explorer. Returns the
/// folder, for the instructions.
#[tauri::command]
pub fn install_browser_extension(app: AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("browser-extension");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    for (name, text) in EXTENSION {
        std::fs::write(dir.join(name), text).map_err(|e| e.to_string())?;
    }
    use tauri_plugin_opener::OpenerExt;
    let _ = app.opener().open_path(dir.to_string_lossy(), None::<&str>);
    Ok(dir.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        std::iter::once("StreamHub.exe")
            .chain(list.iter().copied())
            .map(String::from)
            .collect()
    }

    #[test]
    fn finds_links() {
        assert_eq!(
            from_args(args(&[
                "streamhub://open?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ"
            ])),
            Some("https://www.youtube.com/watch?v=dQw4w9WgXcQ".into())
        );
        assert_eq!(
            from_args(args(&["https://youtu.be/dQw4w9WgXcQ?t=5"])),
            Some("https://youtu.be/dQw4w9WgXcQ?t=5".into())
        );
        assert_eq!(
            from_args(args(&["streamhub://open?url=https%3A%2F%2Fevil.com%2F"])),
            None
        );
        assert_eq!(from_args(args(&["https://notyoutube.com/watch?v=x"])), None);
        assert_eq!(from_args(args(&["--minimized"])), None);
        assert_eq!(from_args(args(&[])), None);
    }
}
