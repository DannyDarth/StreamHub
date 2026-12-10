// Runs on YouTube's pages as they start. A video page that is the first page of its tab, with no
// page before it (opened from another app: Discord, email, a message), goes to StreamHub.
// YouTube you browse in the browser (reached from another page) is left alone.
(() => {
  if (history.length > 1 || document.referrer) return;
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
