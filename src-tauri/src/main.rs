// No console window in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // started by a browser as the extension's helper: hand the link over and exit
    if streamhub_lib::native_host() {
        return;
    }
    streamhub_lib::run()
}
