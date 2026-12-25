//! Fast start for "Play in StreamHub": finds the stream's ad-free HLS address directly, in about
//! a second, instead of starting Streamlink (a Python program that takes several seconds to start).
//!
//! Twitch works like streamlink-ttvlol and the iOS app: the playback token and master playlist are
//! requested from a country where Twitch doesn't serve ads, through the same proxy list
//! (`httpproxy://` entries are HTTP CONNECT proxies, `https://` entries TTV.LOL-style playlist
//! proxies). All proxies are tried at once and the first in the list that works is used, so a
//! dead proxy doesn't hold things up. A stream that starts with ads is skipped. It never falls
//! back to Twitch directly unless "Direct through my VPN" is on.

use std::time::Duration;

use serde::Serialize;
use tokio::task::JoinSet;

use crate::adblock;

const GQL_CLIENT_ID: &str = "kimne78kx3ncx6brgo4mv6wki5h1ko";
const TOKEN_HASH: &str = "ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9";
const USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    /// HTTP CONNECT proxy: the token and master playlist go through it.
    Forward { host: String, port: u16 },
    /// TTV.LOL-style API: `{base}/playlist/{channel}.m3u8` returns the master playlist.
    Playlist { base: String },
    /// Twitch itself (only for "Direct through my VPN").
    Direct,
}

impl Route {
    pub fn parse(entry: &str) -> Option<Route> {
        let entry = entry.trim().trim_end_matches('/');
        if let Some(rest) = entry
            .strip_prefix("httpproxy://")
            .or_else(|| entry.strip_prefix("http://"))
        {
            let (host, port) = rest.rsplit_once(':')?;
            return Some(Route::Forward {
                host: host.to_string(),
                port: port.parse().ok()?,
            });
        }
        entry.starts_with("https://").then(|| Route::Playlist {
            base: entry.to_string(),
        })
    }

    pub fn label(&self) -> String {
        match self {
            Route::Forward { host, port } => format!("{host}:{port}"),
            Route::Playlist { base } => base.trim_start_matches("https://").to_string(),
            Route::Direct => "Twitch".into(),
        }
    }
}

/// Whether what plays next in a media playlist is an ad. Twitch titles its pieces "live" and ads
/// otherwise ("Amazon|…", "DCM|…"), so the newest 6 pieces decide: after an ad break the ad's
/// pieces (and its markers) stay at the top of the playlist for a minute or more while the stream
/// is already back at the end, where players start. Without titles, Twitch's ad markers decide.
pub fn has_ads(playlist: &str) -> bool {
    let titles: Vec<&str> = playlist
        .lines()
        .filter_map(|l| l.strip_prefix("#EXTINF:"))
        .map(|rest| rest.split_once(',').map(|(_, t)| t.trim()).unwrap_or(""))
        .collect();
    // the newest 6: players start 3 pieces back from the end
    let newest = &titles[titles.len().saturating_sub(6)..];
    if newest.iter().any(|t| !t.is_empty()) {
        return newest.iter().any(|t| ad_title(t));
    }
    let lower = playlist.to_ascii_lowercase();
    lower.contains("twitch-stitched-ad")
        || lower.contains("\"stitched-ad-")
        || lower.contains("x-tv-twitch-ad-")
}

/// A piece Twitch titles as anything but "live" is an ad ("Amazon|…", "DCM|…", "InnovidAds…"):
/// some copies of a stream carry the ad without the ad markers.
fn ad_title(title: &str) -> bool {
    !title.is_empty() && !title.to_ascii_lowercase().starts_with("live")
}

#[derive(Debug, Clone, PartialEq)]
pub struct Variant {
    uri: String,
    video: String,
    height: u32,
    fps: f32,
}

fn attr<'a>(line: &'a str, name: &str) -> Option<&'a str> {
    let start = line.find(&format!("{name}="))? + name.len() + 1;
    let rest = &line[start..];
    if let Some(quoted) = rest.strip_prefix('"') {
        quoted.split('"').next()
    } else {
        rest.split(',').next()
    }
}

/// The video variants of a master playlist (audio-only skipped), in the playlist's order.
fn variants(master: &str, master_url: &str) -> Vec<Variant> {
    let lines: Vec<&str> = master.lines().map(str::trim).collect();
    let mut out = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if !line.starts_with("#EXT-X-STREAM-INF") {
            continue;
        }
        let Some(resolution) = attr(line, "RESOLUTION") else {
            continue;
        };
        let Some(uri) = lines
            .get(i + 1)
            .filter(|u| !u.is_empty() && !u.starts_with('#'))
        else {
            continue;
        };
        let uri = if uri.starts_with("http") {
            uri.to_string()
        } else {
            match reqwest::Url::parse(master_url).and_then(|base| base.join(uri)) {
                Ok(url) => url.to_string(),
                Err(_) => continue,
            }
        };
        out.push(Variant {
            uri,
            video: attr(line, "VIDEO").unwrap_or_default().to_string(),
            height: resolution
                .split('x')
                .nth(1)
                .and_then(|h| h.parse().ok())
                .unwrap_or(0),
            fps: attr(line, "FRAME-RATE")
                .and_then(|f| f.parse().ok())
                .unwrap_or(30.0),
        });
    }
    out
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Quality {
    pub name: String,
    pub url: String,
}

/// The qualities to choose from in the player, best first ("1080p60", "720p", ...).
pub fn qualities(variants: &[Variant]) -> Vec<Quality> {
    let mut sorted: Vec<&Variant> = variants.iter().collect();
    sorted.sort_by(|a, b| (b.height, b.fps as u32).cmp(&(a.height, a.fps as u32)));
    let mut out: Vec<Quality> = Vec::new();
    for v in sorted {
        let fps = if v.fps >= 45.0 {
            format!("{}", v.fps.round() as u32)
        } else {
            String::new()
        };
        let name = if v.height > 0 {
            format!("{}p{fps}", v.height)
        } else {
            v.video.clone()
        };
        if !out.iter().any(|q| q.name == name) {
            out.push(Quality {
                name,
                url: proxied(&v.uri),
            });
        }
    }
    out
}

/// Whether a media playlist has an ad now (or nothing to play).
pub async fn media_has_ads(media: &str) -> Result<bool, String> {
    let res = proxy_client()
        .get(media)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    let text = res.text().await.map_err(|e| e.to_string())?;
    Ok(!text.contains("#EXTINF") || has_ads(&text))
}

/// Fetch a master playlist (Kick) and pick the quality; returns (media address, qualities).
pub async fn from_master(
    master_url: &str,
    quality: &str,
) -> Result<(String, Vec<Quality>), String> {
    let res = proxy_client()
        .get(master_url)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let base = res.url().to_string();
    let text = res.text().await.map_err(|e| e.to_string())?;
    if !valid_master(&text) {
        return Err("no playlist".into());
    }
    let v = variants(&text, &base);
    let media = pick(&v, quality).ok_or("no video")?;
    Ok((media, qualities(&v)))
}

/// Pick the variant for a quality setting ("best", "worst", "720p60", "480p", or a list "720p60,best").
fn pick(variants: &[Variant], quality: &str) -> Option<String> {
    let mut sorted: Vec<&Variant> = variants.iter().collect();
    sorted.sort_by(|a, b| (b.height, b.fps as u32).cmp(&(a.height, a.fps as u32)));
    for q in quality.split(',').map(str::trim) {
        let found = match q {
            "best" | "source" => sorted.first().copied(),
            "worst" => sorted.last().copied(),
            _ => {
                let (h, fps) = match q.split_once('p') {
                    Some((h, f)) => (h.parse::<u32>().ok(), f.parse::<u32>().ok()),
                    None => (None, None),
                };
                sorted.iter().copied().find(|v| v.video == q).or_else(|| {
                    let h = h?;
                    sorted.iter().copied().find(|v| {
                        v.height == h
                            && fps.map_or(v.fps < 45.0, |f| (v.fps - f as f32).abs() < 2.0)
                    })
                })
            }
        };
        if let Some(v) = found {
            return Some(v.uri.clone());
        }
    }
    sorted.first().map(|v| v.uri.clone())
}

fn client(proxy: Option<(&str, u16)>) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(9));
    if let Some((host, port)) = proxy {
        builder = builder.proxy(
            reqwest::Proxy::all(format!("http://{host}:{port}")).map_err(|e| e.to_string())?,
        );
    }
    builder.build().map_err(|e| e.to_string())
}

fn valid_master(text: &str) -> bool {
    text.trim_start().starts_with("#EXTM3U") && text.contains("#EXT-X-STREAM-INF")
}

async fn token_and_master(
    client: &reqwest::Client,
    channel: &str,
) -> Result<(String, String), String> {
    token_and_master_as(client, channel, "embed").await
}

/// The master playlist Twitch gives a kind of player ("embed", "autoplay", "picture-by-picture"…).
/// The autoplay player is asked for as Android's (as TwitchAdSolutions' vaft does): its copy is
/// the one most often without the ad break.
async fn token_and_master_as(
    client: &reqwest::Client,
    channel: &str,
    player_type: &str,
) -> Result<(String, String), String> {
    token_and_master_signed(client, channel, player_type, None).await
}

/// As `token_and_master_as`, with your Twitch sign-in (`auth`, sent to Twitch only).
async fn token_and_master_signed(
    client: &reqwest::Client,
    channel: &str,
    player_type: &str,
    auth: Option<&str>,
) -> Result<(String, String), String> {
    let platform = if player_type == "autoplay" {
        "android"
    } else {
        "site"
    };
    // Twitch's saved query first, then the query written out (Twitch sometimes answers the saved one
    // with nothing outside its own pages)
    let saved = serde_json::json!({
        "operationName": "PlaybackAccessToken",
        "variables": { "isLive": true, "login": channel, "isVod": false, "vodID": "", "playerType": player_type, "platform": platform },
        "extensions": { "persistedQuery": { "version": 1, "sha256Hash": TOKEN_HASH } }
    });
    let written = serde_json::json!({
        "operationName": "PlaybackAccessToken_Template",
        "query": "query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: \"mediaplayer\", playerType: $playerType}) @include(if: $isLive) { value signature __typename } videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: \"mediaplayer\", playerType: $playerType}) @include(if: $isVod) { value signature __typename } }",
        "variables": { "isLive": true, "login": channel, "isVod": false, "vodID": "", "playerType": player_type, "platform": platform }
    });
    let mut token = serde_json::Value::Null;
    for body in [&saved, &written] {
        let mut request = client
            .post("https://gql.twitch.tv/gql")
            .header("Client-ID", GQL_CLIENT_ID)
            .header("Origin", "https://www.twitch.tv")
            .header("Referer", "https://www.twitch.tv/");
        if let Some(auth) = auth {
            request = request.header("Authorization", format!("OAuth {auth}"));
        }
        token = request
            .json(body)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())?;
        if token["data"]["streamPlaybackAccessToken"]["value"].is_string() {
            break;
        }
    }
    let t = &token["data"]["streamPlaybackAccessToken"];
    let (Some(value), Some(signature)) = (t["value"].as_str(), t["signature"].as_str()) else {
        // Twitch's own error (e.g. a failed check), else the channel isn't live
        if let Some(message) = token["errors"][0]["message"]
            .as_str()
            .or(token["error"].as_str())
        {
            return Err(format!("Twitch: {message}"));
        }
        if player_type != "embed" {
            let raw = token.to_string();
            return Err(format!("no token ({})", &raw[..raw.len().min(160)]));
        }
        return Err("offline".into());
    };
    let mut url = reqwest::Url::parse(&format!(
        "https://usher.ttvnw.net/api/channel/hls/{channel}.m3u8"
    ))
    .unwrap();
    url.query_pairs_mut()
        .append_pair("sig", signature)
        .append_pair("token", value)
        .append_pair("allow_source", "true")
        .append_pair("allow_audio_only", "true")
        .append_pair("fast_bread", "true")
        .append_pair("player_backend", "mediaplayer")
        .append_pair("supported_codecs", "h264")
        .append_pair("p", &(std::process::id() % 999_983).to_string());
    let master = client
        .get(url.clone())
        .header("Referer", "https://player.twitch.tv")
        .header("Origin", "https://player.twitch.tv")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if master.status().as_u16() == 404 {
        if player_type != "embed" {
            let body = master.text().await.unwrap_or_default();
            return Err(format!("usher 404 ({})", &body[..body.len().min(160)]));
        }
        return Err("offline".into());
    }
    let text = master.text().await.map_err(|e| e.to_string())?;
    if !valid_master(&text) {
        return Err("no playlist".into());
    }
    Ok((url.to_string(), text))
}

/// A playlist server's master playlist. Servers now answer at /live/<channel> (luminous-ttv and
/// TTV LOL PRO's, as twitch-hls-client uses them); the old TTV.LOL address
/// (/playlist/<channel>.m3u8) is tried after it, for servers that only have that.
async fn playlist_server(base: &str, channel: &str) -> Result<(String, String), String> {
    let client = client(None)?;
    let mut last_error = String::from("no playlist");
    // a full address with the channel in it ("…/live/[channel]"), or a server to ask at its
    // addresses
    let addresses = if base.contains("[channel]") {
        vec![base.replace("[channel]", channel)]
    } else {
        let base = base.trim_end_matches('/');
        vec![
            format!("{base}/live/{channel}"),
            format!("{base}/playlist/{channel}.m3u8"),
        ]
    };
    for address in addresses {
        let Ok(mut url) = reqwest::Url::parse(&address) else {
            continue;
        };
        url.query_pairs_mut()
            .append_pair("platform", "web")
            .append_pair("allow_source", "true")
            .append_pair("allow_audio_only", "true")
            .append_pair("fast_bread", "true")
            .append_pair("supported_codecs", "h264");
        let res = match client.get(url.clone()).send().await {
            Ok(res) => res,
            Err(e) => {
                last_error = e.to_string();
                continue;
            }
        };
        let status = res.status().as_u16();
        let text = res.text().await.unwrap_or_default();
        if valid_master(&text) {
            return Ok((url.to_string(), text));
        }
        // 404 at /live: the channel isn't live
        if status == 404 && address.contains("/live/") {
            return Err("offline".into());
        }
        last_error = format!("HTTP {status}");
    }
    Err(last_error)
}

/// What a route gave: the media playlist, the qualities, and whether Twitch put ads in it.
type RouteResult = (String, Vec<Quality>, bool);

/// One route: the media playlist address for this quality, or why it failed.
async fn try_route(route: Route, channel: String, quality: String) -> Result<RouteResult, String> {
    let (master_url, master) = match &route {
        Route::Forward { host, port } => {
            token_and_master(&client(Some((host, *port)))?, &channel).await?
        }
        Route::Direct => token_and_master(&client(None)?, &channel).await?,
        Route::Playlist { base } => playlist_server(base, &channel).await?,
    };
    let all = variants(&master, &master_url);
    let media = pick(&all, &quality).ok_or("no video")?;
    // skip a server whose stream starts with ads
    let playlist = client(None)?
        .get(&media)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    // a server whose stream starts with ads is only used when every one has them
    let ads = has_ads(&playlist);
    Ok((media, qualities(&all), ads))
}

/// One kind of player's copy of the stream if it's ad-free, else why not.
async fn backup_copy(
    c: &reqwest::Client,
    channel: &str,
    player_type: &str,
) -> Result<String, String> {
    let (master_url, master) = token_and_master_as(c, channel, player_type)
        .await
        .map_err(|e| format!("token: {e}"))?;
    let all = variants(&master, &master_url);
    let media = pick(&all, "best").ok_or("no video")?;
    let res = client(None)?
        .get(&media)
        .send()
        .await
        .map_err(|e| format!("playlist: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("playlist: HTTP {}", res.status().as_u16()));
    }
    let playlist = res.text().await.map_err(|e| e.to_string())?;
    if !playlist.contains("#EXTINF") {
        return Err("empty playlist".into());
    }
    if has_ads(&playlist) {
        return Err("ads".into());
    }
    Ok(proxied(&media))
}

/// Twitch gives other kinds of player (the small autoplay player, picture-in-picture…) their own
/// copy of a stream, often without the ad break, in a lower quality. During an ad break StreamHub's
/// player plays one of those instead (the same as the plugin's backup stream).
const BACKUP_PLAYER_TYPES: [&str; 5] =
    ["autoplay", "picture-by-picture", "embed", "popout", "site"];

/// An ad-free copy of the stream for the ad break: its media playlist (through StreamHub), or
/// Err when every kind of player has the ads too. Asked directly, and through the forward proxies
/// in the list.
pub async fn backup(channel: &str, proxies: &[String]) -> Result<String, String> {
    let channel = channel.to_ascii_lowercase();
    // your own connection first (quickest), then the forward proxies
    let mut clients = vec![client(None)?];
    let list: Vec<String> = if proxies.is_empty() {
        crate::adblock::DEFAULT_PROXIES
            .iter()
            .map(|s| s.to_string())
            .collect()
    } else {
        proxies.to_vec()
    };
    for entry in &list {
        if let Some(Route::Forward { host, port }) = Route::parse(entry) {
            if let Ok(c) = client(Some((host.as_str(), port))) {
                clients.push(c);
            }
        }
    }
    // every kind of player through every way at once; the first in this order that's ad-free wins
    let mut tasks = Vec::new();
    for player_type in BACKUP_PLAYER_TYPES {
        for c in &clients {
            let (c, channel) = (c.clone(), channel.clone());
            tasks.push(tauri::async_runtime::spawn(async move {
                backup_copy(&c, &channel, player_type).await
            }));
        }
    }
    let mut why: Vec<String> = Vec::new();
    for (i, task) in tasks.into_iter().enumerate() {
        match task.await {
            Ok(Ok(url)) => return Ok(url),
            Ok(Err(e)) => {
                let player_type = BACKUP_PLAYER_TYPES[i / clients.len()];
                let way = if i % clients.len() == 0 {
                    "you"
                } else {
                    "proxy"
                };
                let line = format!("{player_type} ({way}): {e}");
                if why.len() < 6 {
                    why.push(line);
                }
            }
            Err(e) => why.push(e.to_string()),
        }
    }
    Err(why.join("; "))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub url: String,
    pub qualities: Vec<Quality>,
    pub server: Option<String>,
    /// Index in the proxy list of the server used: after an ad, ask again from the next one.
    pub index: usize,
    pub last: bool,
    pub direct: bool,
    /// Every server had Twitch's ads: the player hides the ad break.
    pub ad_break: bool,
}

/// Find an ad-free Twitch stream, trying the proxies from `start` on (all at once; the first in
/// the list that works wins). Err("offline") when the channel isn't live.
pub async fn twitch(
    channel: &str,
    quality: &str,
    proxies: &[String],
    start: usize,
    direct: bool,
) -> Result<Found, String> {
    let mut list: Vec<String> = proxies
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if list.is_empty() {
        list = adblock::DEFAULT_PROXIES
            .iter()
            .map(|s| s.to_string())
            .collect();
    }
    let routes: Vec<(usize, Route)> = list
        .iter()
        .enumerate()
        .skip(start)
        .filter_map(|(i, entry)| Route::parse(entry).map(|r| (i, r)))
        .collect();
    let count = routes.len();
    let mut results: Vec<Option<Result<RouteResult, String>>> = vec![None; count];
    let mut set = JoinSet::new();
    for (pos, (_, route)) in routes.iter().enumerate() {
        let (route, channel, quality) = (route.clone(), channel.to_string(), quality.to_string());
        set.spawn(async move { (pos, try_route(route, channel, quality).await) });
    }
    // a slow or dead server doesn't hold the stream up: once one has answered, the others get
    // a little longer (1.5 s if it's ad-free, 3 s if it has the ad), then the best so far is used
    let mut deadline: Option<tokio::time::Instant> = None;
    loop {
        let joined = match deadline {
            Some(d) => match tokio::time::timeout_at(d, set.join_next()).await {
                Ok(j) => j,
                Err(_) => break,
            },
            None => set.join_next().await,
        };
        let Some(joined) = joined else { break };
        let Ok((pos, result)) = joined else { continue };
        let wait = match &result {
            Ok((_, _, false)) => Some(Duration::from_millis(1500)),
            Ok(_) => Some(Duration::from_secs(3)),
            Err(_) => None,
        };
        if let (Some(w), None) = (wait, deadline) {
            deadline = Some(tokio::time::Instant::now() + w);
        }
        results[pos] = Some(result);
        // the first route in the list that isn't still pending decides
        for (pos, result) in results.iter().enumerate() {
            match result {
                None => break,
                Some(Ok((url, qualities, false))) => {
                    let (index, route) = &routes[pos];
                    return Ok(Found {
                        url: url.clone(),
                        qualities: qualities.clone(),
                        server: Some(route.label()),
                        index: *index,
                        last: pos + 1 >= count,
                        direct: false,
                        ad_break: false,
                    });
                }
                // with ads: only if none is without (below)
                Some(Ok(_)) | Some(Err(_)) => continue,
            }
        }
    }
    set.abort_all();
    // time's up: the first ad-free one that answered, if any
    if let Some((pos, (url, qualities, _))) =
        results.iter().enumerate().find_map(|(pos, r)| match r {
            Some(Ok(found)) if !found.2 => Some((pos, found)),
            _ => None,
        })
    {
        let (index, route) = &routes[pos];
        return Ok(Found {
            url: url.clone(),
            qualities: qualities.clone(),
            server: Some(route.label()),
            index: *index,
            last: pos + 1 >= count,
            direct: false,
            ad_break: false,
        });
    }
    let all_offline = !results.is_empty()
        && results
            .iter()
            .all(|r| matches!(r, Some(Err(e)) if e == "offline"));
    if all_offline {
        return Err("offline".into());
    }
    // every server has Twitch's ads (it shows them everywhere at times, e.g. a pre-roll): the
    // first that works is used, and StreamHub's player hides and mutes the ad break until the
    // stream is back (it never shows it); no other server is tried after it
    // (your own connection first: Twitch counts the hidden ad for StreamHub's device, so the next
    // streams start without it)
    let ok = |pos: usize| matches!(results[pos], Some(Ok(_)));
    let direct_pos = routes
        .iter()
        .position(|(_, r)| matches!(r, Route::Direct))
        .filter(|&p| ok(p));
    let fallback = direct_pos.or_else(|| (0..results.len()).find(|&p| ok(p)));
    if let Some((pos, (url, qualities, _))) = fallback.and_then(|pos| match &results[pos] {
        Some(Ok(found)) => Some((pos, found)),
        _ => None,
    }) {
        let (index, route) = &routes[pos];
        return Ok(Found {
            url: url.clone(),
            qualities: qualities.clone(),
            server: Some(route.label()),
            index: *index,
            last: true,
            direct: false,
            ad_break: true,
        });
    }
    if direct {
        let (url, qualities, _) =
            try_route(Route::Direct, channel.to_string(), quality.to_string()).await?;
        return Ok(Found {
            url,
            qualities,
            server: None,
            index: list.len(),
            last: true,
            direct: true,
            ad_break: false,
        });
    }
    Err("no-ad-free".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ads_without_markers() {
        assert!(has_ads(
            "#EXTM3U\n#EXTINF:2.000,DCM|2660|x\nhttps://a/1.ts\n"
        ));
        assert!(has_ads("#EXTINF:2.0,InnovidAds\nhttps://a/1.ts\n"));
        assert!(!has_ads(
            "#EXTINF:2.002,live\nhttps://a/1.ts\n#EXTINF:2.000,\nhttps://a/2.ts\n"
        ));
    }

    const MASTER: &str = "#EXTM3U\n\
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID=\"chunked\",NAME=\"1080p60\"\n\
#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS=\"avc1\",VIDEO=\"chunked\",FRAME-RATE=60.000\n\
https://cdn/chunked.m3u8\n\
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,VIDEO=\"720p60\",FRAME-RATE=60.000\n\
https://cdn/720p60.m3u8\n\
#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=852x480,VIDEO=\"480p30\",FRAME-RATE=30.000\n\
480p30.m3u8\n\
#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS=\"mp4a.40.2\",VIDEO=\"audio_only\"\n\
https://cdn/audio.m3u8\n";

    #[test]
    fn parses_routes() {
        assert_eq!(
            Route::parse("httpproxy://firefox.api.cdn-perfprod.com:2023"),
            Some(Route::Forward {
                host: "firefox.api.cdn-perfprod.com".into(),
                port: 2023
            })
        );
        assert_eq!(
            Route::parse("https://eu.luminous.dev/"),
            Some(Route::Playlist {
                base: "https://eu.luminous.dev".into()
            })
        );
        assert_eq!(Route::parse("ftp://x"), None);
    }

    #[test]
    fn picks_qualities() {
        let v = variants(MASTER, "https://proxy/playlist/x.m3u8?a=1");
        assert_eq!(v.len(), 3, "audio-only skipped");
        assert_eq!(v[2].uri, "https://proxy/playlist/480p30.m3u8");
        assert_eq!(
            pick(&v, "best").as_deref(),
            Some("https://cdn/chunked.m3u8")
        );
        assert_eq!(
            pick(&v, "720p60,best").as_deref(),
            Some("https://cdn/720p60.m3u8")
        );
        assert_eq!(
            pick(&v, "480p").as_deref(),
            Some("https://proxy/playlist/480p30.m3u8")
        );
        assert_eq!(
            pick(&v, "worst").as_deref(),
            Some("https://proxy/playlist/480p30.m3u8")
        );
        assert_eq!(
            pick(&v, "160p").as_deref(),
            Some("https://cdn/chunked.m3u8"),
            "falls back to best"
        );
        let names: Vec<String> = qualities(&v).into_iter().map(|q| q.name).collect();
        assert_eq!(names, ["1080p60", "720p60", "480p"]);
    }

    #[test]
    fn finds_ads() {
        assert!(has_ads(
            "#EXT-X-DATERANGE:ID=\"stitched-ad-1\",CLASS=\"twitch-stitched-ad\""
        ));
        assert!(has_ads("#EXTINF:2.000,Amazon|123\nseg.ts"));
        assert!(!has_ads("#EXTINF:2.000,live\nseg.ts"));
    }

    #[test]
    fn ad_break_over_while_its_pieces_remain() {
        let mut p = String::from("#EXT-X-DATERANGE:ID=\"stitched-ad-1\",CLASS=\"twitch-stitched-ad\"\n");
        for i in 0..10 {
            p.push_str(&format!("#EXTINF:2.000,Amazon|1\nad{i}.ts\n"));
        }
        assert!(has_ads(&p));
        for i in 0..3 {
            p.push_str(&format!("#EXTINF:2.000,live\nlive{i}.ts\n"));
        }
        // the player would still start on ad pieces
        assert!(has_ads(&p));
        for i in 3..6 {
            p.push_str(&format!("#EXTINF:2.000,live\nlive{i}.ts\n"));
        }
        assert!(!has_ads(&p));
    }
}

// ---- stream proxy for the in-app player ----
//
// Twitch's and Kick's video servers don't all allow requests from StreamHub's window (cross-origin
// rules), which stopped the in-app player. The player loads playlists and video through
// `http://stream.localhost/p?u=<address>` instead: StreamHub fetches them itself and rewrites the
// playlists so their video segments come through here too. Only Twitch/Kick video hosts.

const PROXY_BASE: &str = "http://stream.localhost/p?u=";

fn allowed_video_host(url: &reqwest::Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let under = |d: &str| host == d || host.ends_with(&format!(".{d}"));
    url.scheme() == "https"
        && (under("ttvnw.net")
            || under("twitch.tv")
            || under("jtvnw.net")
            || under("live-video.net")
            || under("kick.com")
            || under("cdn-perfprod.com")
            || under("luminous.dev")
            || under("googlevideo.com")
            || under("youtube.com"))
}

/// The address the in-app player loads a stream URL through.
pub fn proxied(url: &str) -> String {
    let encoded: String = url::form_urlencoded::byte_serialize(url.as_bytes()).collect();
    format!("{PROXY_BASE}{encoded}")
}

/// Point a playlist's entries (variants, segments, EXT-X-MAP) at the proxy.
pub fn rewrite_playlist(text: &str, base: &reqwest::Url) -> String {
    let absolute = |uri: &str| {
        base.join(uri)
            .map(|u| proxied(u.as_str()))
            .unwrap_or_else(|_| uri.to_string())
    };
    let mut out = String::with_capacity(text.len() * 2);
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            out.push('\n');
            continue;
        }
        if trimmed.starts_with('#') {
            if let Some(start) = trimmed.find("URI=\"") {
                let rest = &trimmed[start + 5..];
                if let Some(end) = rest.find('"') {
                    out.push_str(&trimmed[..start + 5]);
                    out.push_str(&absolute(&rest[..end]));
                    out.push_str(&rest[end..]);
                    out.push('\n');
                    continue;
                }
            }
            out.push_str(trimmed);
        } else {
            out.push_str(&absolute(trimmed));
        }
        out.push('\n');
    }
    out
}

fn proxy_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(20))
            // a redirect must stay on a video host too: never to another site or the local network
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 5 {
                    attempt.error("too many redirects")
                } else if allowed_video_host(attempt.url()) {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .build()
            .expect("HTTP client")
    })
}

/// Only StreamHub's own page may read what the proxy returns: not the web pages shown in
/// StreamHub's other webviews (Crunchyroll, chat, the hidden Kick and YouTube pages).
fn own_origin(request: &tauri::http::Request<Vec<u8>>) -> Option<String> {
    let origin = request.headers().get("Origin")?.to_str().ok()?;
    matches!(
        origin,
        "http://tauri.localhost"
            | "https://tauri.localhost"
            | "tauri://localhost"
            | "http://localhost:1420"
    )
    .then(|| origin.to_string())
}

fn respond_to(
    origin: Option<&str>,
    status: u16,
    content_type: &str,
    body: Vec<u8>,
) -> tauri::http::Response<Vec<u8>> {
    let mut response = tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("Cache-Control", "no-store")
        .header("Vary", "Origin");
    if let Some(origin) = origin {
        response = response.header("Access-Control-Allow-Origin", origin);
    }
    response.body(body).unwrap()
}

/// Handle a request to `stream.localhost`.
pub async fn proxy(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let origin = own_origin(&request);
    let origin = origin.as_deref();
    let respond = |status: u16, content_type: &str, body: Vec<u8>| {
        respond_to(origin, status, content_type, body)
    };
    if request.method() == tauri::http::Method::OPTIONS {
        return tauri::http::Response::builder()
            .status(204)
            .header("Access-Control-Allow-Origin", origin.unwrap_or("null"))
            .header("Access-Control-Allow-Methods", "GET, OPTIONS")
            .header("Access-Control-Allow-Headers", "*")
            .body(Vec::new())
            .unwrap();
    }
    let query = request.uri().query().unwrap_or_default();
    let target = url::form_urlencoded::parse(query.as_bytes())
        .find(|(k, _)| k == "u")
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default();
    let Ok(url) = reqwest::Url::parse(&target) else {
        return respond(400, "text/plain", b"bad address".to_vec());
    };
    if !allowed_video_host(&url) {
        return respond(403, "text/plain", b"not a video host".to_vec());
    }
    let mut upstream = proxy_client().get(url.clone());
    if let Some(range) = request.headers().get("Range") {
        upstream = upstream.header("Range", range);
    }
    let res = match upstream.send().await {
        Ok(res) => res,
        Err(e) => return respond(502, "text/plain", e.to_string().into_bytes()),
    };
    let status = res.status().as_u16();
    let content_type = res
        .headers()
        .get("Content-Type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let final_url = res.url().clone();
    let body = match res.bytes().await {
        Ok(b) => b.to_vec(),
        Err(e) => return respond(502, "text/plain", e.to_string().into_bytes()),
    };
    let is_playlist = content_type.contains("mpegurl")
        || final_url.path().ends_with(".m3u8")
        || body.starts_with(b"#EXTM3U");
    if is_playlist && status < 400 {
        let text = String::from_utf8_lossy(&body);
        return respond(
            status,
            "application/vnd.apple.mpegurl",
            rewrite_playlist(&text, &final_url).into_bytes(),
        );
    }
    respond(status, &content_type, body)
}

#[cfg(test)]
mod proxy_tests {
    use super::*;

    #[test]
    fn rewrites_playlists() {
        let base =
            reqwest::Url::parse("https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/abc.m3u8")
                .unwrap();
        let text = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:2.000,live\nhttps://video-edge-1.abs.hls.ttvnw.net/seg1.ts\nseg2.ts\n";
        let out = rewrite_playlist(text, &base);
        assert!(out.contains("#EXT-X-MAP:URI=\"http://stream.localhost/p?u=https%3A%2F%2Fvideo-weaver.fra05.hls.ttvnw.net%2Fv1%2Fplaylist%2Finit.mp4\""));
        assert!(out.contains(
            "http://stream.localhost/p?u=https%3A%2F%2Fvideo-edge-1.abs.hls.ttvnw.net%2Fseg1.ts\n"
        ));
        assert!(out.contains("#EXTINF:2.000,live\n"));
    }

    #[test]
    fn only_video_hosts() {
        let ok = |u: &str| allowed_video_host(&reqwest::Url::parse(u).unwrap());
        assert!(ok("https://video-weaver.fra05.hls.ttvnw.net/x.m3u8"));
        assert!(ok(
            "https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/x.m3u8"
        ));
        assert!(!ok("https://example.com/x"));
        assert!(!ok("http://usher.ttvnw.net/x"));
        assert!(ok(
            "https://manifest.googlevideo.com/api/manifest/hls_variant/x/index.m3u8"
        ));
    }
}
