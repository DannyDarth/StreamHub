//! Live notifications on top of everything: a small transparent, always-on-top window in the
//! bottom-right corner of the screen (Settings → Notifications → On top of everything). It shows
//! the same cards as inside StreamHub, without taking the focus, and is sized to its cards so it
//! never blocks clicks around them. Made when a notification comes, closed a minute after the
//! last card is gone.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "toasts";
const WIDTH: f64 = 392.0;

/// The page has loaded and listens for cards.
static READY: AtomicBool = AtomicBool::new(false);
/// Bumped with every fit: a close only happens if nothing showed since.
static SHOWN: AtomicU64 = AtomicU64::new(0);

async fn ensure(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window(LABEL).is_none() {
        READY.store(false, Ordering::SeqCst);
        let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("toasts.html".into()))
            .title("StreamHub notifications")
            .inner_size(WIDTH, 10.0)
            .resizable(false)
            .decorations(false)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .visible(false);
        #[cfg(not(target_os = "macos"))]
        let builder = builder.transparent(true);
        builder.build().map_err(|e| e.to_string())?;
    }
    for _ in 0..100 {
        if READY.load(Ordering::SeqCst) {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Err("the notification window didn't load".into())
}

/// Show these cards (the same as inside StreamHub: `{ items, seconds }`).
#[tauri::command]
pub async fn toast_show(app: AppHandle, payload: serde_json::Value) -> Result<(), String> {
    ensure(&app).await?;
    app.emit_to(LABEL, "toast-show", payload).map_err(|e| e.to_string())
}

/// The page is ready for cards.
#[tauri::command]
pub fn toast_ready() {
    READY.store(true, Ordering::SeqCst);
}

/// Where the cards are in the window (physical px): only there does the window take the mouse.
static CARDS: std::sync::Mutex<Vec<[f64; 4]>> = std::sync::Mutex::new(Vec::new());
static WATCHING: AtomicBool = AtomicBool::new(false);

/// While the window shows: the mouse goes through it except over a card, so its clear parts
/// never get in the way of what's under them (a video's controls in that corner).
fn watch_mouse(app: &AppHandle) {
    if WATCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut through: Option<bool> = None;
        loop {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let Some(window) = app.get_webview_window(LABEL) else { break };
            if !window.is_visible().unwrap_or(false) {
                break;
            }
            let over = match (app.cursor_position(), window.outer_position()) {
                (Ok(c), Ok(p)) => {
                    let (x, y) = (c.x - p.x as f64, c.y - p.y as f64);
                    CARDS
                        .lock()
                        .unwrap()
                        .iter()
                        .any(|r| x >= r[0] && x < r[0] + r[2] && y >= r[1] && y < r[1] + r[3])
                }
                _ => true,
            };
            if through != Some(!over) {
                let _ = window.set_ignore_cursor_events(!over);
                through = Some(!over);
            }
        }
        WATCHING.store(false, Ordering::SeqCst);
    });
}

/// The cards' height (CSS px; 0: none left) and places (CSS px, in the window): the window
/// takes their size in the corner of the screen StreamHub is on, shown without taking the focus,
/// or hides.
#[tauri::command]
pub async fn toast_fit(app: AppHandle, height: f64, rects: Option<Vec<[f64; 4]>>) -> Result<(), String> {
    let Some(window) = app.get_webview_window(LABEL) else {
        return Ok(());
    };
    let shown = SHOWN.fetch_add(1, Ordering::SeqCst) + 1;
    if height <= 0.0 {
        let _ = window.hide();
        // closed a minute later if nothing shows meanwhile (its memory freed)
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(60)).await;
            if SHOWN.load(Ordering::SeqCst) == shown {
                if let Some(w) = app.get_webview_window(LABEL) {
                    READY.store(false, Ordering::SeqCst);
                    let _ = w.close();
                }
            }
        });
        return Ok(());
    }
    let monitor = app
        .get_window("main")
        .and_then(|m| m.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or("no screen")?;
    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    let w = (WIDTH * scale).round() as i32;
    let h = (height.min(900.0) * scale).round() as i32;
    let x = work.position.x + work.size.width as i32 - w;
    let y = work.position.y + work.size.height as i32 - h;
    *CARDS.lock().unwrap() = rects
        .unwrap_or_default()
        .into_iter()
        .map(|r| [r[0] * scale, r[1] * scale, r[2] * scale, r[3] * scale])
        .collect();
    place(&window, x, y, w, h);
    watch_mouse(&app);
    Ok(())
}

#[cfg(windows)]
fn place(window: &tauri::WebviewWindow, x: i32, y: i32, w: i32, h: i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW,
    };
    let Ok(hwnd) = window.hwnd() else { return };
    // on top, shown, without taking the focus from what you're doing
    unsafe {
        SetWindowPos(hwnd.0 as _, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
    }
}

#[cfg(not(windows))]
fn place(window: &tauri::WebviewWindow, x: i32, y: i32, w: i32, h: i32) {
    let _ = window.set_size(tauri::PhysicalSize::new(w as u32, h as u32));
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    let _ = window.show();
}

/// Watch or "+N more" on a card: StreamHub comes forward and does it.
#[tauri::command]
pub fn toast_action(app: AppHandle, action: serde_json::Value) {
    crate::show_main(&app);
    let _ = app.emit_to("main", "toast-action", action);
}
