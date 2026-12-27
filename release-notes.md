# StreamHub Windows v2.8.8

## Fixed
- Live notifications in the screen's corner: the card shows in full (it was cut off), comes up on the first try, and only the card itself takes the mouse, so the video's controls in that corner (mute) keep working while one is showing.
- Muting during a Twitch ad break: a press now sets whether the stream comes back muted or with sound (it said nothing before), and the ad always stays silent.
- A Kick or YouTube stream opened right after a Twitch one can no longer be muted by the Twitch stream's leftover ad-break work.

## Install
StreamHub updates itself: click **Restart to update** in the banner, or close StreamHub. If it doesn't install, run the installer below by hand; the update log is in `%TEMP%\StreamHub-update\update.log`.
- **StreamHub_2.8.8_x64-setup.exe**: installer (installs over 2.x, settings are kept)
- **StreamHub-2.8.8-Windows-x64-portable.zip**: unzip and run StreamHub.exe (keep the streamlink-plugins folder next to it)

Needs [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer for Twitch and Kick (and a video player such as VLC unless you use Play in StreamHub). The installer isn't code-signed yet: if Windows SmartScreen warns when you install it by hand, choose More info → Run anyway.
