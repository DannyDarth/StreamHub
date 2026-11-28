# StreamHub Windows v2.6.1

## Fix
- Subscriptions: the day sections are in order again, newest first (Today, Yesterday, the weekdays, Last week). YouTube's list isn't always in date order, so videos are now sorted by age before they're grouped.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.6.1_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.6.1-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
