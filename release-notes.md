# StreamHub Windows v2.8.3

## Crunchyroll
- Less memory: when you switch to another StreamHub tab, Crunchyroll's tabs are closed (an episode playing stops; Crunchyroll remembers where you were). Back on the Crunchyroll tab, they open again at the same pages. Settings → Crunchyroll → Close Crunchyroll when you leave its tab (on; off keeps them playing in the background).
- Faster to open: rest the pointer on the Crunchyroll tab and crunchyroll.com starts loading out of sight, so it's there when you click (closed again after a minute if you don't). Settings → Crunchyroll → Get Crunchyroll ready when you point at its tab.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.8.3_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.8.3-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
