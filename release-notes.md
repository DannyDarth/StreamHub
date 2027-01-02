# StreamHub Windows v2.8.11

## New
- YouTube: **Home doesn't recommend videos you've finished.** Once you've watched 90% of a video (or dragged to the end), in StreamHub or signed in on YouTube anywhere, it stops showing on Home. YouTube isn't told you're not interested, so your recommendations stay as they are (Settings → YouTube → Hide videos you've finished from Home).
- YouTube: **Hide News & Politics videos** (a separate setting, on): each video's own YouTube category is looked up once, and News & Politics videos are hidden, along with the rest of that channel's videos.

## Fixed
- The news filter catches more: strikes, Iran, Israel and other world-news words, and local network stations named by city (NBCLA, CBS Philadelphia, ABC7 Chicago).
- Messages at the top of the window can be closed, and "is the newest version" goes away by itself.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.8.11_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.8.11-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
