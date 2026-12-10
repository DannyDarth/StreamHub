# StreamHub Windows v2.7.4

## Twitch: far fewer ad breaks
- **Sign in to Twitch in StreamHub** (Settings → Twitch → Sign in on Twitch's page). StreamHub then also asks Twitch for the stream as you, from a hidden Twitch page, the way twitch.tv does in your browser. Twitch usually leaves the opening ad out for a signed-in viewer, so streams start at full quality straight away. Your sign-in stays in StreamHub's Twitch page and is only sent to Twitch.
- **Ad-free copy during ad breaks:** when an ad still comes through, StreamHub's player plays a lower-quality ad-free copy of the stream instead of a black screen, and goes back to full quality as soon as the ad break is over. When there's no ad-free copy, the ad is hidden and muted: an ad never plays.
- Streams start faster: a slow or dead proxy server no longer holds the stream up.
- Ads Twitch sends without its usual ad markers ("DCM", "InnovidAds"…) are caught too.
- Open in player (Streamlink): the ad-free proxies work again. Streamlink asked them at an old address that now errors.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.7.4_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.7.4-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
