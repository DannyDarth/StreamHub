# StreamHub Windows v2.8.9

## New
- **What's new:** the update banner shows what's in the new version, and the first time StreamHub opens after an update it shows what changed (Settings → Updates → Show what's new after an update).
- **Closing the window:** the X asks whether to keep StreamHub running in the tray (live notifications and updates keep working) or quit it completely, with "Remember my choice". Set it any time in Settings → General → When you close the window.
- YouTube: a **SponsorBlock** button above each video shows how many segments SponsorBlock has for it; click it to ask again, and new segments are skipped right away. Videos are also checked again 4 minutes in.
- YouTube: **Hide news, weather and politics** (on by default, Settings → YouTube) hides news channels, local TV stations and political videos from your feeds.

## Fixed
- The "update is ready" banner has a **Later** button and says when the update installs (when you quit StreamHub, or now).

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.8.9_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.8.9-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
