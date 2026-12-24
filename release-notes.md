# StreamHub Windows v2.8.6

## Fixed
- Crunchyroll: episodes play again instead of stopping with "Not Available" (KAT-6005). Crunchyroll's player now uses the same copy protection it uses in Chrome and Brave.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.8.6_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.8.6-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
