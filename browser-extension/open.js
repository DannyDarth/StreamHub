// The tab a YouTube link from another app opened: hand the link to StreamHub.
const link = decodeURIComponent(location.hash.slice(1));
const valid = /^https?:\/\/([\w-]+\.)?(youtube\.com|youtu\.be)\//i.test(link);

function send() {
  if (!valid) return;
  document.getElementById("hint").textContent =
    "If nothing happens, click Open in StreamHub. If your browser asks, choose Open (tick Always allow so it doesn't ask again).";
  chrome.runtime.sendMessage({ type: "sent" });
  location.href = "streamhub://open?url=" + encodeURIComponent(link);
}

document.getElementById("again").addEventListener("click", send);
const here = document.getElementById("here");
if (valid) here.href = link + (link.includes("#") ? "" : "#streamhub-stay");
else here.remove();
send();
