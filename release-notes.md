# StreamHub Windows v2.8.10

## New
- YouTube: **SponsorBlock is looked up ahead.** As videos show on Home, Subscriptions, search and channels, StreamHub looks up their SponsorBlock segments (a few at a time, the one under the pointer first), so a video you open has them already and doesn't wait (Settings → YouTube → Look up SponsorBlock for videos on screen).

## Fixed
- The SponsorBlock button could stay on "Checking…" when SponsorBlock was slow: each lookup now has a time limit in all, and an opened video never waits behind lookups running ahead.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.8.10_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.8.10-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
