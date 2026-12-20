# StreamHub Windows v2.8.5

## YouTube
- Home never ends: past YouTube's own recommendations, it keeps going with videos related to the ones on your Home, and the next batch loads well before you reach the bottom.
- The first video opens much faster: Brave's ad-blocking rules for YouTube are saved between runs instead of being worked out again at every start.
- Going back from a video to YouTube's lists keeps the video page ready, so the next video opens at once (it's still closed when you leave the YouTube tab).
- Videos open straight onto the video, without your "You" page (or the last video) flashing first.
- Fixed: a video opened just as the YouTube page was closing stayed black.

## Window
- StreamHub can't get stuck in full screen (no title bar or X) any more: Esc gets it out, and closing it to the tray from the taskbar ends full screen, so Show StreamHub brings back a normal window.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.8.5_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.8.5-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
