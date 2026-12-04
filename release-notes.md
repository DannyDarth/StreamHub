# StreamHub Windows v2.7.2

## Fixes
- Twitch: the ad-free proxies work again. StreamHub was asking them at an old address that now errors, so every proxy failed with "No ad-free stream is available". It now uses the address they answer at, with the old one as a fallback.
- Twitch: more ad-free proxies (13 in all, North America, Europe, Asia and South America).
- Twitch: when every proxy has an ad at the start, StreamHub plays the stream anyway and hides the ad ("Ad break hidden") until the stream itself starts, instead of stopping with an error. The ad never plays.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.7.2_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.7.2-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
