# StreamHub Windows v2.8.4

## New
- YouTube: **Don't recommend channel** on a channel's page. Nothing from that channel shows on Home, Subscriptions, search, recommendations or Shorts. Undo it with **Recommend again** on its page, or in Settings → YouTube → Hidden channels.
- Test builds: with Settings → Updates → **Get test builds** on, the update banner also offers test builds (new things to try before they're released), and Restart to update installs them. Off by default; the next release updates over a test build.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.8.4_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.8.4-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
