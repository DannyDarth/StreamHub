mod adblock;
mod adblocker;
mod auth;
mod badge;
mod toast_window;
mod chat;
mod crunchyroll;
mod fastplay;
mod kick;
mod links;
mod shorts_page;
mod streamlink;
mod twitch_page;
mod updater;
mod watch_page;
mod youtube;
mod ytdlp;

use std::sync::atomic::Ordering;
use tauri::Emitter;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WindowEvent};

/// Open a StreamHub release page (from the update check) in the default browser.
#[tauri::command]
fn open_release_page(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if !url.starts_with("https://github.com/DannyDarth/StreamHub/releases/") {
        return Err("Not a StreamHub release page".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

/// Bring the main window back. It's looked up as a window, not a webview window: once StreamHub
/// adds its own webviews to it (chat, YouTube's pages), Tauri stops treating it as one, and the
/// webview-window lookup finds nothing.
/// What the window's X does: keep StreamHub in the tray (0), quit (1), or ask (2).
static CLOSE_ACTION: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(CLOSE_ASK);
const CLOSE_TRAY: u8 = 0;
const CLOSE_QUIT: u8 = 1;
const CLOSE_ASK: u8 = 2;

#[tauri::command]
fn set_close_action(action: String) {
    let value = match action.as_str() {
        "tray" => CLOSE_TRAY,
        "quit" => CLOSE_QUIT,
        _ => CLOSE_ASK,
    };
    CLOSE_ACTION.store(value, Ordering::SeqCst);
}

/// The answer to "close-asked": "quit" quits; "tray" keeps it running in the tray.
#[tauri::command]
fn close_choice(app: AppHandle, choice: String) {
    if choice == "quit" {
        quit(&app);
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        if updater::is_ready(&app) {
            app.state::<streamlink::Streams>().stop_all();
            if updater::apply(&app) {
                app.exit(0);
                return;
            }
        }
        crunchyroll::leave_fullscreen(&app);
        let _ = window.set_fullscreen(false);
        let _ = app.emit("window-closed-to-tray", ());
        let _ = window.hide();
    }
}

/// Stop everything and quit (a downloaded update installs now; StreamHub starts again after it).
fn quit(app: &AppHandle) {
    app.state::<streamlink::Streams>().stop_all();
    updater::apply(app);
    app.exit(0);
}

pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Started by a browser as the extension's helper (see links.rs): hand the link to StreamHub.
pub fn native_host() -> bool {
    links::native_host()
}

pub fn run() {
    links::remember_launch_link();
    tauri::Builder::default()
        // first: a second StreamHub stops here and the one already running comes forward (from
        // the tray too)
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            show_main(app);
            // started with a YouTube link (streamhub://, from the browser extension): open it here
            links::second_instance(app, args);
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        // the in-app player's playlists and video come through StreamHub (see fastplay.rs)
        .register_asynchronous_uri_scheme_protocol("stream", |_ctx, request, responder| {
            tauri::async_runtime::spawn(async move {
                responder.respond(fastplay::proxy(request).await)
            });
        })
        .manage(streamlink::Streams::default())
        .manage(updater::Update::default())
        .manage(youtube::YoutubeFetcher::default())
        .manage(twitch_page::TwitchFetcher::default())
        .manage(kick::KickFetcher::default())
        .invoke_handler(tauri::generate_handler![
            set_close_action,
            close_choice,
            auth::twitch_login,
            streamlink::watch,
            streamlink::resolve_stream,
            streamlink::prefetch_stream,
            twitch_page::twitch_page_warm,
            crunchyroll::cr_warm,
            crunchyroll::cr_close_when_hidden,
            streamlink::twitch_backup,
            twitch_page::twitch_page_login,
            twitch_page::twitch_page_keep,
            watch_page::yw_preload,
            twitch_page::twitch_page_logout,
            twitch_page::twitch_page_signed_in,
            streamlink::stop,
            streamlink::streamlink_info,
            badge::badge_hide,
            toast_window::toast_show,
            toast_window::toast_ready,
            toast_window::toast_fit,
            toast_window::toast_action,
            kick::kick_channels,
            kick::kick_browse,
            kick::kick_account,
            kick::kick_followed,
            kick::kick_login,
            kick::kick_logout,
            chat::open_chat,
            chat::close_chat,
            crunchyroll::cr_show,
            shorts_page::ys_show,
            shorts_page::ys_hide,
            shorts_page::ys_reload,
            watch_page::yw_show,
            watch_page::yw_hide,
            watch_page::yw_segments,
            crunchyroll::cr_hide,
            crunchyroll::cr_action,
            crunchyroll::cr_new_tab,
            crunchyroll::cr_select,
            crunchyroll::cr_close_tab,
            crunchyroll::cr_episodes_in_window,
            open_release_page,
            links::take_launch_link,
            links::install_browser_extension,
            updater::update_supported,
            updater::download_update,
            updater::restart_to_update,
            youtube::yt_account,
            youtube::yt_feed,
            youtube::yt_home,
            youtube::yt_ai_check,
            youtube::yt_categories,
            youtube::yt_history,
            youtube::yt_history_remove,
            youtube::yt_mark_watched,
            youtube::yt_comments,
            youtube::yt_comment_post,
            youtube::yt_subscribed,
            youtube::yt_watch_later,
            youtube::yt_watch_later_edit,
            youtube::yt_search,
            youtube::yt_channel,
            youtube::yt_login,
            youtube::yt_logout,
            ytdlp::yt_stream,
        ])
        .setup(|app| {
            // streamhub:// links (the browser extension's) open StreamHub
            std::thread::spawn(links::register_scheme);
            // and the browser extension can start StreamHub without a prompt
            let host_app = app.handle().clone();
            std::thread::spawn(move || links::register_native_host(&host_app));
            let show = MenuItem::with_id(app, "show", "Show StreamHub", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit StreamHub", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;

            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("StreamHub")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main(app),
                    "quit" => crate::quit(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            badge::create(app.handle())?;
            // load kick.com in the background now: the first Kick check doesn't wait for it then
            if let Err(e) = kick::ensure_window(app.handle()) {
                eprintln!("Couldn't prepare Kick: {e}");
            }
            // Brave's ad-blocking engine gets its lists ready in the background
            let adblock_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                let _ = adblocker::youtube_rules(&adblock_app).await;
            });
            // Deno for yt-dlp's YouTube challenges is fetched in the background (first time ~40 MB)
            let deno_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(20)).await;
                let _ = ytdlp::ensure_deno(&deno_app).await;
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            // closing the main window keeps StreamHub running in the tray
            if window.label() == "main" {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let app = window.app_handle();
                        // Settings → General → "When you close the window": quit, or ask
                        match CLOSE_ACTION.load(Ordering::SeqCst) {
                            CLOSE_QUIT => {
                                quit(app);
                                return;
                            }
                            CLOSE_ASK => {
                                let _ = app.emit("close-asked", ());
                                return;
                            }
                            _ => {}
                        }
                        if updater::is_ready(app) {
                            // an update is waiting: closing the window installs it
                            app.state::<streamlink::Streams>().stop_all();
                            if updater::apply(app) {
                                app.exit(0);
                                return;
                            }
                        }
                        // never left stuck in full screen (no title bar, no X): it opens again as a
                        // normal window from the tray
                        crunchyroll::leave_fullscreen(app);
                        let _ = window.set_fullscreen(false);
                        let _ = app.emit("window-closed-to-tray", ());
                        let _ = window.hide();
                    }
                    WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                        chat::layout_panel(window.app_handle());
                        crunchyroll::layout(window.app_handle());
                    }
                    _ => {}
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running StreamHub");
}
