# StreamHub Windows v2.8.0

## New: YouTube links from other apps open in StreamHub
- Get the browser extension in Settings → YouTube (for Brave, Chrome or Edge: load it from the folder StreamHub opens, with Developer mode on). YouTube video links you open from Discord, email or messages then play in StreamHub, with no prompt, and the browser tab closes (or the browser, if it was only opened for the link). YouTube you browse in the browser stays there.
- Paste a YouTube link into the search box to play it.

## Uses much less memory
- About 190 MB when idle instead of about 1,250 MB: Crunchyroll, YouTube's video and Shorts pages and the hidden Twitch page only load when they're needed. YouTube's pages close when you leave the YouTube tab; the hidden Twitch page closes 15 minutes after your last Twitch stream.

## Twitch
- The hidden Twitch page (sign-in and ad-free copies) starts loading as soon as a stream is opened, so ad breaks are skipped quicker, and a page that stops answering is replaced.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.8.0_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.8.0-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
