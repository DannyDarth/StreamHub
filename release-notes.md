# StreamHub Windows v2.6.0

## YouTube Shorts, rebuilt
- The Shorts tab is now **YouTube's own Shorts page** inside StreamHub: YouTube's player, swiping, volume and quality, signed in with your account. Much smoother, and no more bot-check errors from Shorts.
- **No ads**: ad entries are taken out before the page sees them; an ad that shows anyway is muted and skipped at once.
- Only one Short plays at a time, and nothing plays while the Shorts tab is out of sight.
- **⊘ Hide channel** at the top right hides that channel everywhere.

## Filters (Settings → YouTube → Filters)
- **Hide AI-labelled videos** (on): videos YouTube labels "Made with AI" are hidden on Home, Shorts, Subscriptions, search and channel pages. Each video is checked once and remembered.
- **Hide videos with these words** in the title.
- **Hidden channels**: ⊘ Hide channel on a video (hover) or a Short; listed in Settings to show again.
- **Shorts in English only** (on).
- History and Watch later aren't filtered.

## Playback fixes
- yt-dlp now gets the JavaScript runtime YouTube needs (Deno, downloaded and checked by StreamHub in the background): fixes "No playable format for this video".
- When YouTube asks yt-dlp to prove it isn't a bot, StreamHub tries again with your YouTube sign-in.

## Also
- Only one StreamHub at a time: starting it again brings the open one forward.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.6.0_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.6.0-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
