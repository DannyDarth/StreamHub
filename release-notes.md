# StreamHub Windows v2.7.3

## Fix
- Tray: Show StreamHub, clicking the tray icon and opening StreamHub again bring the window back after you close it. They did nothing once StreamHub had loaded YouTube's page in the background.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.7.3_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.7.3-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
