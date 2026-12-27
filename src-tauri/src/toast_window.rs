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
        conceal(&window);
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
    let cards: Vec<[i32; 4]> = rects
        .unwrap_or_default()
        .into_iter()
        .map(|r| {
            [
                (r[0] * scale).floor() as i32,
                (r[1] * scale).floor() as i32,
                ((r[0] + r[2]) * scale).ceil() as i32,
                ((r[1] + r[3]) * scale).ceil() as i32,
            ]
        })
        .collect();
    place(&window, x, y, w, h, &cards);
    Ok(())
}

#[cfg(windows)]
fn place(window: &tauri::WebviewWindow, x: i32, y: i32, w: i32, h: i32, cards: &[[i32; 4]]) {
    use windows_sys::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, RGN_OR};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SetWindowRgn, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW,
    };
    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = hwnd.0 as _;
    unsafe {
        // on top, without taking the focus from what you're doing
        SetWindowPos(hwnd, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        // the window is only where its cards are (a little around them, for their shadow): the
        // clear parts around and between them aren't part of it, so the mouse goes to what's
        // under them (a video's controls in that corner)
        if !cards.is_empty() {
            const AROUND: i32 = 6;
            let region = CreateRectRgn(0, 0, 0, 0);
            for c in cards {
                let card = CreateRectRgn(c[0] - AROUND, c[1] - AROUND, c[2] + AROUND, c[3] + AROUND);
                CombineRgn(region, region, card, RGN_OR);
                DeleteObject(card);
            }
            // Windows keeps the region (it isn't deleted here)
            SetWindowRgn(hwnd, region, 1);
        }
    }
}

/// Hidden the same way it's shown (Windows' own calls, not Tauri's: mixing them left the page
/// inside undrawn the next time, an empty window that still took the mouse).
#[cfg(windows)]
fn conceal(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            ShowWindow(hwnd.0 as _, SW_HIDE);
        }
    }
}

#[cfg(not(windows))]
fn conceal(window: &tauri::WebviewWindow) {
    let _ = window.hide();
}

#[cfg(not(windows))]
fn place(window: &tauri::WebviewWindow, x: i32, y: i32, w: i32, h: i32, _cards: &[[i32; 4]]) {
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
