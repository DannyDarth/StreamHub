// Open in StreamHub: a YouTube video link that opens a new tab from outside the browser (Discord,
// email, a message) goes to StreamHub instead. Links you click inside the browser, and YouTube you
// browse yourself, are left alone. The toolbar button sends the video in the current tab.

const AUTO_KEY = "auto";
const MENU_ID = "auto";

/** The link, if it's a YouTube video (or Short, or live stream). */
function videoLink(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  if (host === "youtu.be") return /^\/[\w-]{6,}/.test(u.pathname) ? u.href : null;
  if (host !== "youtube.com") return null;
  if (u.pathname === "/watch" && u.searchParams.get("v")) return u.href;
  if (/^\/(shorts|live|embed)\/[\w-]{6,}/.test(u.pathname)) return u.href;
  return null;
}

async function autoOn() {
  const got = await chrome.storage.local.get(AUTO_KEY);
  return got[AUTO_KEY] !== false;
}

function setUpMenu() {
  chrome.contextMenus.removeAll(async () => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "Send YouTube links from other apps to StreamHub",
      type: "checkbox",
      checked: await autoOn(),
      contexts: ["action"],
    });
  });
}
chrome.runtime.onInstalled.addListener(setUpMenu);
chrome.runtime.onStartup.addListener(setUpMenu);
chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === MENU_ID) chrome.storage.local.set({ [AUTO_KEY]: info.checked });
});

// A tab opened by another app has no opener tab and goes straight to the link. (A tab you open
// from a page has an opener; a link you type is "typed".) Browsers report it two ways: the new
// tab already carries the link, or the tab is made first and then sent to it, so both are watched.
const sent = new Set();

/** The video's ID in a YouTube link. */
function videoId(link) {
  try {
    const u = new URL(link);
    if (u.hostname.endsWith("youtu.be")) return u.pathname.slice(1, 12);
    return u.searchParams.get("v") || (/^\/(?:shorts|live|embed)\/([\w-]{11})/.exec(u.pathname) || [])[1] || null;
  } catch {
    return null;
  }
}

async function send(tabId, url) {
  const link = videoLink(url);
  if (!link || sent.has(tabId) || !(await autoOn())) return;
  sent.add(tabId);
  // a video already sent in the last 12 hours stays in the browser: that's the browser reopening
  // an old tab (your last session), not a new link
  const id = videoId(link);
  const { sentVideos = {} } = await chrome.storage.local.get("sentVideos");
  const now = Date.now();
  for (const [k, t] of Object.entries(sentVideos)) if (now - t > 12 * 3600_000) delete sentVideos[k];
  if (id && sentVideos[id]) return;
  if (id) {
    sentVideos[id] = now;
    await chrome.storage.local.set({ sentVideos });
  }
  // straight to StreamHub (no prompt), then the tab closes; the handover page if that fails
  if (await toStreamHub(link)) {
    // the browser was only started for this link (it opened its last session's tabs too): close
    // it altogether, so those tabs come back next time you open it; otherwise just this tab
    if (await startedForLink()) {
      // the link's tab goes first, so the browser doesn't save it with your tabs (it would open
      // again, and go to StreamHub again, next time you start the browser)
      await chrome.tabs.remove(tabId).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
      for (const w of await chrome.windows.getAll()) chrome.windows.remove(w.id).catch(() => {});
    } else {
      chrome.tabs.remove(tabId).catch(() => {});
    }
    return;
  }
  const page = chrome.runtime.getURL("open.html") + "#" + encodeURIComponent(link);
  chrome.tabs.update(tabId, { url: page });
}

// when the browser started (the extension wakes with it)
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.session.set({ startedAt: Date.now() });
});

/** The browser started in the last 20 s: it was started by the link from another app. */
async function startedForLink() {
  try {
    const { startedAt } = await chrome.storage.session.get("startedAt");
    return typeof startedAt === "number" && Date.now() - startedAt < 20_000;
  } catch {
    return false;
  }
}

/** Hand a link to StreamHub through its helper (registered by StreamHub; no browser prompt). */
function toStreamHub(link) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage("com.streamhub.links", { url: link }, (reply) => {
        resolve(!chrome.runtime.lastError && reply?.ok === true);
      });
    } catch {
      resolve(false);
    }
  });
}

// tabs just opened without an opener, until their first page
const fresh = new Map();

chrome.tabs.onCreated.addListener((tab) => {
  if (tab.openerTabId !== undefined) return;
  fresh.set(tab.id, Date.now());
  if (tab.pendingUrl || tab.url) void send(tab.id, tab.pendingUrl || tab.url);
});

// how each tab's page was opened: a tab the browser reopens (your last session, back/forward,
// reload) is never sent to StreamHub
const reopened = new Set();

chrome.webNavigation.onCommitted.addListener(async (details) => {
  if (details.frameId !== 0) return;
  const q = details.transitionQualifiers || [];
  if (details.transitionType === "reload" || q.includes("forward_back")) reopened.add(details.tabId);
  else reopened.delete(details.tabId);
  const born = fresh.get(details.tabId);
  fresh.delete(details.tabId);
  // opened from outside the browser: the browser marks it as a top-level navigation it didn't start
  // from a page, or as a link in a tab with no opener
  const firstPage = born !== undefined && Date.now() - born < 10_000;
  const outside =
    details.transitionType === "auto_toplevel" ||
    (firstPage && details.transitionType === "link" && (details.transitionQualifiers || []).length === 0);
  if (!outside) return;
  try {
    const tab = await chrome.tabs.get(details.tabId);
    if (tab.openerTabId !== undefined) return;
  } catch {
    return;
  }
  void send(details.tabId, details.url);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  sent.delete(tabId);
  reopened.delete(tabId);
  fresh.delete(tabId);
});

// The toolbar button: send this tab's video to StreamHub.
chrome.action.onClicked.addListener(async (tab) => {
  const link = videoLink(tab.url || "");
  if (!link) return;
  if (await toStreamHub(link)) return;
  await chrome.tabs.update(tab.id, { url: "streamhub://open?url=" + encodeURIComponent(link) });
});

// open.html asks to be closed once StreamHub has the link: when focus leaves the browser
// (StreamHub came forward), or after a minute.
async function closing() {
  const got = await chrome.storage.session.get("closing");
  return got.closing || [];
}
chrome.runtime.onMessage.addListener((message, sender) => {
  // YouTube's page says it was opened from outside the browser (see content.js)
  if (message?.type === "outside-link" && sender.tab?.id !== undefined && sender.frameId === 0) {
    const tabId = sender.tab.id;
    // after the browser has said how the page was opened
    setTimeout(() => {
      if (!reopened.has(tabId)) void send(tabId, message.url);
    }, 150);
  }
  if (message?.type === "close-me" && sender.tab?.id !== undefined) {
    chrome.tabs.remove(sender.tab.id).catch(() => {});
  }
  if (message?.type === "sent" && sender.tab?.id !== undefined) {
    const id = sender.tab.id;
    closing().then((ids) => chrome.storage.session.set({ closing: [...ids, id] }));
  }
});
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) return;
  const ids = await closing();
  if (!ids.length) return;
  await chrome.storage.session.set({ closing: [] });
  for (const id of ids) chrome.tabs.remove(id).catch(() => {});
});
