# StreamHub Windows v2.7.4

## Twitch: fewer black screens
- During an ad break, StreamHub's player now plays an ad-free copy of the stream (Twitch's small autoplay player's, in a lower quality, the same trick Brave's blocker uses) instead of hiding the stream, and goes back to full quality as soon as the ad break is over. The copy is asked for from a hidden Twitch page, since Twitch no longer answers StreamHub's own requests for it. When no copy is ad-free, the ad is still hidden and muted: an ad never plays.
- Ads Twitch sends without its usual ad markers (titled "DCM", "InnovidAds"…) are caught too.
- Streams opened in your own player (Open in player): the ad-free proxies work again. Streamlink asked them at an old address that now errors, so no proxy worked.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.7.4_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.7.4-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
