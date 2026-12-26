# StreamHub Windows v2.8.7

## New: live notifications in StreamHub's style
- When a Twitch or Kick channel goes live, a small card slides in at the bottom-right of your screen, on top of everything (games, YouTube, Crunchyroll, other apps, even with StreamHub in the tray), without taking the focus. It shows the channel, title and game, with **Watch** to open the stream; a bar shows how long it stays (pointing at it pauses it).
- Settings → Notifications: **Where they show** (corner of the screen / inside StreamHub / Windows notifications), **Keep them on screen for** (5 s to until closed), **Show a test notification**, and what happened to the last one.

## Twitch ad breaks
- Back to full quality as soon as an ad break ends, instead of getting stuck on the lower-quality copy.
- An ad no longer shows when coming back from a break or on the ad-free copy: the piece that's playing decides, so an ad piece is covered and muted the moment it plays.

## YouTube
- SponsorBlock is ready before the video plays: a new video waits a moment for its segments, so a sponsor read at the very start is skipped instead of playing first. Videos with no segments are checked again after 15 minutes.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.8.7_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.8.7-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
