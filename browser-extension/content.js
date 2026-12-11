// Runs on YouTube's pages as they start. A video page that is the first page of its tab, with no
// page before it (opened from another app: Discord, email, a message), goes to StreamHub.
// YouTube you browse in the browser (reached from another page) is left alone.
(() => {
  if (history.length > 1 || document.referrer) return;
  // a page the browser reopened (your last session, back/forward, reload) stays
  const nav = performance.getEntriesByType("navigation")[0];
  if (nav && (nav.type === "reload" || nav.type === "back_forward")) return;
  if (sessionStorage.getItem("streamhub-stay") || location.hash.includes("streamhub-stay")) {
    sessionStorage.setItem("streamhub-stay", "1");
    return;
  }
  const u = new URL(location.href);
  const video =
    (u.pathname === "/watch" && u.searchParams.get("v")) ||
    (/^\/(?:shorts|live)\/[\w-]{11}/.test(u.pathname) && u.pathname.split("/")[2]);
  if (!video) return;
  chrome.runtime.sendMessage({ type: "outside-link", url: location.href });
})();
