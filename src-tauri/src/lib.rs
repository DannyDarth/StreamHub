mod adblock;
mod adblocker;
mod auth;
mod badge;
mod chat;
mod crunchyroll;
mod fastplay;
mod kick;
mod shorts_page;
mod streamlink;
mod twitch_page;
mod updater;
mod watch_page;
mod youtube;
mod ytdlp;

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
pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        // first: a second StreamHub stops here and the one already running comes forward (from
        // the tray too)
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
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
            auth::twitch_login,
            streamlink::watch,
            streamlink::resolve_stream,
            streamlink::twitch_backup,
            twitch_page::twitch_page_login,
            twitch_page::twitch_page_logout,
            twitch_page::twitch_page_signed_in,
            streamlink::stop,
            streamlink::streamlink_info,
            badge::badge_hide,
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
            updater::update_supported,
            updater::download_update,
            updater::restart_to_update,
            youtube::yt_account,
            youtube::yt_feed,
            youtube::yt_home,
            youtube::yt_ai_check,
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
            let show = MenuItem::with_id(app, "show", "Show StreamHub", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit StreamHub", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;

            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("StreamHub")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main(app),
                    "quit" => {
                        app.state::<streamlink::Streams>().stop_all();
                        // a downloaded update installs now (StreamHub starts again after it)
                        updater::apply(app);
                        app.exit(0);
                    }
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
            // the hidden Twitch page (ad-free copies during ad breaks) loads now, so it's ready
            let twitch_app = app.handle().clone();
            let _ = app
                .handle()
                .run_on_main_thread(move || twitch_page::preload(&twitch_app));
            // the Crunchyroll tab loads in the background, so it's ready when opened
            let preload_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(8)).await;
                let app = preload_app.clone();
                let _ = preload_app.run_on_main_thread(move || crunchyroll::preload(&app));
            });
            // Brave's ad-blocking engine gets its lists ready in the background
            let adblock_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                let _ = adblocker::youtube_rules(&adblock_app).await;
                // then YouTube's video page, so the first video opens quickly
                watch_page::preload(&adblock_app).await;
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
                        if updater::is_ready(app) {
                            // an update is waiting: closing the window installs it
                            app.state::<streamlink::Streams>().stop_all();
                            if updater::apply(app) {
                                app.exit(0);
                                return;
                            }
                        }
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
