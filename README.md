# StreamHub

**Twitch, Kick, YouTube and Crunchyroll in one Windows app, without the ads.**

![StreamHub](docs/streamhub.jpg)

[**Download the latest release**](https://github.com/DannyDarth/StreamHub/releases/latest) · [StreamHub for iPhone](https://github.com/DannyDarth/StreamHub-iOS)

StreamHub's one rule: **ads must not interrupt streams.** It never plays an ad on its own. If it can't get a stream without ads, it hides the ad instead of playing it.

## What it does

### Home
- Everything worth watching on one screen: pick up the stream or video you were watching, your Twitch and Kick follows that are live (together, most watched first), new videos from your YouTube subscriptions, and one-click shortcuts to what you watched recently.

### Twitch
- **Ad-free streams.** Streams come through ad-free proxy servers, so most never show an ad.
- **Opening ads skipped.** Sign in to Twitch in StreamHub (Settings → Twitch), and StreamHub also asks for the stream as you, the way twitch.tv does in your browser. Twitch usually leaves the opening ad out, so streams start straight away at full quality.
- **Ad breaks without the ad.** If an ad still gets through, StreamHub plays a lower-quality ad-free copy of the stream until the break is over, then goes back to full quality. If there's no ad-free copy, the ad is hidden and muted until it ends.
- **Your follows.** The channels you follow that are live, with notifications, plus browsing and search for categories, streams and channels.

### Kick
- Sign in on kick.com inside StreamHub to see every channel you follow, checked every minute, with notifications.
- Browse top categories and live streams. Kick doesn't put ads in its streams.

### YouTube
- **Home, Subscriptions (grouped by day), History, Watch later and Liked videos.** Sign in on Google's own page.
- **No ads.** Videos play on YouTube's own page inside StreamHub, with every quality, captions and comments. Ads are removed by Brave's ad-blocking engine with uBlock Origin's lists.
- **[SponsorBlock](https://sponsor.ajay.app)** skips sponsor segments and marks them on the timeline.
- **Shorts** with the ads taken out.
- **Filters** to hide AI-labelled videos, chosen words, channels you hide, and non-English videos.
- **Links from other apps open in StreamHub.** Add StreamHub's browser extension (below), and YouTube links from Discord, email or messages play in StreamHub, not your browser. You can also paste a YouTube link into the search box.

### Crunchyroll
- crunchyroll.com in its own StreamHub tabs. Sign in on Crunchyroll's page and watch in its player. Tabs keep playing in the background.

### Everything else
- Watch in **StreamHub's own player** (small player in the corner, full screen, quality menu) or in your own player, such as VLC.
- Chat beside the stream for Twitch and Kick (optional).
- **Light on memory:** about 190 MB when idle. Pages for YouTube, Crunchyroll and Twitch's ad skipping load only when needed, and close again after.
- Automatic updates, checked against each release's checksums. Dark, light or system theme. Tray icon.
- **Your passwords stay with each site.** You sign in on Twitch's, Kick's, Google's and Crunchyroll's own pages, and StreamHub never sees your passwords.

## Install

1. Download **StreamHub_…_x64-setup.exe** (installer) or **StreamHub-…-Windows-x64-portable.zip** from the [latest release](https://github.com/DannyDarth/StreamHub/releases/latest).
2. Install [Streamlink](https://streamlink.github.io/install.html) 8.3 or newer. StreamHub uses it for Twitch and Kick. YouTube and Crunchyroll need nothing else.
3. The installer isn't code-signed yet, so Windows SmartScreen may warn about it. Choose **More info → Run anyway**.

### YouTube links from other apps (optional)

1. In StreamHub, open Settings → YouTube → **Get the browser extension**. File Explorer opens the extension's folder.
2. In Brave, Chrome or Edge, open `brave://extensions` (or `chrome://extensions`, `edge://extensions`), turn on **Developer mode**, click **Load unpacked**, and choose that folder.

From then on, YouTube links you open from Discord, email or messages play in StreamHub. Brave doesn't ask first, and its tab closes by itself. YouTube you browse in the browser stays in the browser.

## How the ad blocking works

- **Twitch:** StreamHub asks every ad-free proxy server at once and plays the first stream without an ad. If you signed in, it also asks for your own stream from a hidden Twitch page. When every copy has the ad, StreamHub watches Twitch's other player copies (autoplay, picture-in-picture and more) and switches to the first one whose ad ends, otherwise it hides and mutes the ad. StreamHub never falls back to Twitch with ads unless you turn on **Direct through my VPN**.
- **YouTube:** YouTube's page runs with [adblock-rust](https://github.com/brave/adblock-rust) (Brave's engine) and uBlock Origin's lists, plus StreamHub's own removal of ad data as a backup.
- **Streams in your own player** use the bundled [streamlink-ttvlol](https://github.com/2bc4/streamlink-ttvlol) plugin (pinned and checksum-checked) with the same proxies.

## Security

A dependency audit (npm audit and cargo audit) runs every week and on every change. Updates and yt-dlp are checked against their release checksums before they run.

## For developers

StreamHub is built with [Tauri 2](https://tauri.app): a Rust core and a TypeScript UI with no framework. StreamHub 1.x (NW.js + Ember) is on the [`v1` branch](https://github.com/DannyDarth/StreamHub/tree/v1).

Needs Node 24, Rust stable and Python 3.

```sh
npm install
npm run plugin        # builds src-tauri/resources/streamlink-plugins
npm run tauri dev
```

Tests: `cargo test` in `src-tauri/`, and `pytest plugin/tests` with `STREAMHUB_TWITCH_PLUGIN` set to the built `twitch.py`.

**Test builds:** every push builds an installer and a portable build. Open the latest successful run of [Build](../../actions/workflows/build.yml) and download **StreamHub-Windows-x64-installer** or **StreamHub-Windows-x64-portable**.

**Releases:** raise `version` in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, and write `release-notes.md`. The first build of `master` with the new version publishes release **StreamHub Windows v&lt;version&gt;**.

### Layout

| Path | What |
| --- | --- |
| `src/main.ts`, `src/browse.ts` | Pages, settings, browsing and search |
| `src/player.ts` | StreamHub's player: hls.js, quality menu, small player, ad-break handling |
| `src-tauri/src/fastplay.rs` | Finding the ad-free Twitch stream (every proxy at once) and the local `stream.localhost` proxy the player plays through |
| `src-tauri/src/twitch_page.rs` | The hidden Twitch page: sign-in, streams as you, ad-free copies during ad breaks |
| `src-tauri/src/streamlink.rs`, `src-tauri/src/adblock.rs` | Streamlink, the plugin and proxy rotation |
| `src-tauri/src/kick.rs` | Kick sign-in, follows and browsing |
| `src-tauri/src/youtube.rs`, `src-tauri/src/watch_page.rs`, `src-tauri/src/shorts_page.rs`, `src-tauri/src/adblocker.rs` | YouTube: feeds, the video and Shorts pages, Brave's ad-blocking engine |
| `src-tauri/src/links.rs`, `browser-extension/` | YouTube links from other apps: `streamhub://` links, the browser extension and its helper |
| `src-tauri/src/crunchyroll.rs` | The Crunchyroll tabs |
| `src-tauri/src/chat.rs` | The chat panel |
| `src-tauri/src/updater.rs` | Automatic updates |
| `plugin/` | Builds and tests the patched streamlink-ttvlol plugin |

## License

MIT, see [LICENSE](LICENSE). The bundled streamlink-ttvlol plugin is BSD-2-Clause (`plugin/LICENSE-streamlink-ttvlol.txt`).
