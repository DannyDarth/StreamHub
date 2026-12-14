# StreamHub Windows v2.8.2

## New: faster starts
- Twitch streams get ready ahead of time (StreamHub's own player): when StreamHub opens, it loads its hidden Twitch page and finds the ad-free stream of the first live channels you follow, and of a channel you point at, so they start straight away. A stream that has an ad is never kept. Settings → Twitch → Get streams ready ahead of time.
- YouTube videos get ready when you point at them: their SponsorBlock segments are looked up and, outside the YouTube tab, YouTube's video page loads in the background (closed again after a minute if you don't open a video). Settings → YouTube → Get videos ready when you point at them.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.8.2_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.8.2-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
