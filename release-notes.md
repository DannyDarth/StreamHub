# StreamHub Windows v2.7.0

## YouTube videos on YouTube's own page
- Videos open on YouTube's video page inside StreamHub: YouTube's player with every quality (up to 4K), captions and audio languages, its comments and next videos, and it remembers where you left off. They start quickly, and switching to another video doesn't reload the page.
- StreamHub's bar on top: **← Back** (or Esc), the title, and **StreamHub's player** to play that video in StreamHub's own player instead.
- Settings → YouTube → **Play videos on YouTube's own page** (on); off brings back StreamHub's player everywhere.

## Ads blocked with Brave's engine
- Brave's ad-blocking engine (adblock-rust, the one in the Brave browser) with uBlock Origin's lists and EasyList, on the video page and the Shorts page. The lists are downloaded and refreshed daily.
- StreamHub's own ad removal runs too, and an ad that shows anyway is muted and skipped.
- Settings → YouTube → **Block ads with Brave's engine** (on).

## SponsorBlock on the video page
- Segments set to Skip are skipped (with a notice), and they show on YouTube's progress bar in SponsorBlock's colours; it follows along to the next videos.

## English only
- Now on Home, Subscriptions and search too, not just Shorts (Settings → YouTube → Filters).

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.7.0_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.7.0-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
