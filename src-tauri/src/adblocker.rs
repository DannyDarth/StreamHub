//! Brave's ad-blocking engine (adblock-rust, the one in the Brave browser) for StreamHub's YouTube
//! pages, with uBlock Origin's and EasyList's filter lists and the scriptlets Brave publishes.
//!
//! The lists are downloaded into StreamHub's app data folder and refreshed once a day (the copy
//! there is used when that fails). For a page, the engine gives the scripts that take ads out of
//! YouTube's data (uBlock Origin's scriptlets, such as json-prune) and the selectors of ad boxes to
//! hide; StreamHub injects them before YouTube's own scripts run.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use adblock::lists::{FilterSet, ParseOptions};
use adblock::resources::Resource;
use adblock::Engine;
use tauri::{AppHandle, Manager};

/// The filter lists, as uBlock Origin uses them for YouTube, and EasyList.
const LISTS: [(&str, &str); 5] = [
    (
        "ubo-filters.txt",
        "https://ublockorigin.github.io/uAssets/filters/filters.txt",
    ),
    (
        "ubo-quick-fixes.txt",
        "https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt",
    ),
    (
        "ubo-unbreak.txt",
        "https://ublockorigin.github.io/uAssets/filters/unbreak.txt",
    ),
    (
        "ubo-privacy.txt",
        "https://ublockorigin.github.io/uAssets/filters/privacy.txt",
    ),
    ("easylist.txt", "https://easylist.to/easylist/easylist.txt"),
];
/// The scriptlets and redirect resources (Brave's build of uBlock Origin's).
const RESOURCES: (&str, &str) = (
    "adblock-resources.json",
    "https://raw.githubusercontent.com/brave/adblock-resources/master/dist/resources.json",
);
const REFRESH: Duration = Duration::from_secs(24 * 60 * 60);

fn dir(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_local_data_dir().ok()?.join("adblock");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

fn fresh(path: &Path) -> bool {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .is_some_and(|age| age < REFRESH)
}

/// A list, from its saved copy when that's less than a day old, else downloaded (falling back to
/// the saved copy).
async fn fetch(client: &reqwest::Client, dir: &Path, file: &str, url: &str) -> Option<String> {
    let path = dir.join(file);
    if fresh(&path) {
        if let Ok(text) = std::fs::read_to_string(&path) {
            return Some(text);
        }
    }
    let downloaded = async {
        let res = client.get(url).send().await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        res.text().await.ok()
    }
    .await
    .filter(|t| t.len() > 100);
    match downloaded {
        Some(text) => {
            let tmp = path.with_extension("download");
            if std::fs::write(&tmp, &text).is_ok() {
                let _ = std::fs::rename(&tmp, &path);
            }
            Some(text)
        }
        None => std::fs::read_to_string(&path).ok(),
    }
}

/// What a page gets from the engine: the scriptlets to run first, and CSS hiding the ad boxes.
#[derive(Clone, Default)]
pub struct PageRules {
    pub script: String,
    pub css: String,
}

impl PageRules {
    /// As one script to run at the start of the page.
    pub fn to_js(&self) -> String {
        if self.script.is_empty() && self.css.is_empty() {
            return String::new();
        }
        let css = serde_json::to_string(&self.css).unwrap_or_else(|_| "\"\"".into());
        format!(
            "/* Brave's ad-blocking engine (adblock-rust) with uBlock Origin's lists */\n\
             try {{ {script} }} catch (e) {{}}\n\
             (() => {{ const s = document.createElement('style'); s.textContent = {css};\n\
             const add = () => (document.head || document.documentElement).appendChild(s);\n\
             if (document.documentElement) add(); else document.addEventListener('DOMContentLoaded', add); }})();\n",
            script = self.script
        )
    }
}

static CACHE: tokio::sync::Mutex<Option<(SystemTime, PageRules)>> =
    tokio::sync::Mutex::const_new(None);

/// The engine's rules for a YouTube page (worked out once, again after a day). Empty when the
/// lists can't be had: StreamHub's own ad removal still runs.
pub async fn youtube_rules(app: &AppHandle) -> PageRules {
    let mut cache = CACHE.lock().await;
    if let Some((at, rules)) = cache.as_ref() {
        if SystemTime::now().duration_since(*at).unwrap_or_default() < REFRESH {
            return rules.clone();
        }
    }
    let Some(dir) = dir(app) else {
        return PageRules::default();
    };
    let Ok(client) = reqwest::Client::builder()
        .user_agent("StreamHub")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .build()
    else {
        return PageRules::default();
    };
    let mut lists = Vec::new();
    for (file, url) in LISTS {
        if let Some(text) = fetch(&client, &dir, file, url).await {
            lists.push(text);
        }
    }
    let resources = fetch(&client, &dir, RESOURCES.0, RESOURCES.1).await;
    if lists.is_empty() {
        return PageRules::default();
    }
    let rules = tauri::async_runtime::spawn_blocking(move || build(lists, resources))
        .await
        .unwrap_or_default();
    *cache = Some((SystemTime::now(), rules.clone()));
    rules
}

fn build(lists: Vec<String>, resources: Option<String>) -> PageRules {
    let mut set = FilterSet::new(false);
    for list in &lists {
        // uBlock Origin's own lists may use its trusted scriptlets
        let options = ParseOptions {
            permissions: adblock::resources::PermissionMask::from_bits(u8::MAX),
            ..ParseOptions::default()
        };
        set.add_filters(list.lines(), options);
    }
    let mut engine = Engine::new_with_filter_set(set);
    if let Some(json) = resources {
        if let Ok(list) = serde_json::from_str::<Vec<Resource>>(&json) {
            engine.use_resources(list);
        }
    }
    let found = engine.url_cosmetic_resources("https://www.youtube.com/shorts/");
    let mut selectors: Vec<String> = found.hide_selectors.into_iter().collect();
    selectors.sort();
    // one rule per selector: a selector the page's CSS doesn't understand only drops itself
    let css = selectors
        .iter()
        .map(|sel| format!("{sel} {{ display: none !important; }}"))
        .collect::<Vec<_>>()
        .join("\n");
    PageRules {
        script: found.injected_script,
        css,
    }
}
