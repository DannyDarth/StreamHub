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

// A tab opened by another app has no opener tab and starts on the link itself. (A tab you open
// from a page has an opener; a new tab you type in starts on the new-tab page.)
chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.openerTabId !== undefined) return;
  const link = videoLink(tab.pendingUrl || tab.url || "");
  if (!link || !(await autoOn())) return;
  const page = chrome.runtime.getURL("open.html") + "#" + encodeURIComponent(link);
  chrome.tabs.update(tab.id, { url: page });
});

// The toolbar button: send this tab's video to StreamHub.
chrome.action.onClicked.addListener(async (tab) => {
  const link = videoLink(tab.url || "");
  if (!link) return;
  await chrome.tabs.update(tab.id, { url: "streamhub://open?url=" + encodeURIComponent(link) });
});

// open.html asks to be closed once StreamHub has the link: when focus leaves the browser
// (StreamHub came forward), or after a minute.
async function closing() {
  const got = await chrome.storage.session.get("closing");
  return got.closing || [];
}
chrome.runtime.onMessage.addListener((message, sender) => {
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
