/** The video in a YouTube link: youtube.com/watch?v=…, youtu.be/…, /shorts/…, /live/…, /embed/…. */
export function videoFromLink(text: string): string | null {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  const valid = (id: string | null | undefined) => (id && /^[\w-]{11}$/.test(id) ? id : null);
  if (host === "youtu.be") return valid(u.pathname.split("/")[1]);
  if (host !== "youtube.com") return null;
  if (u.pathname === "/watch") return valid(u.searchParams.get("v"));
  const m = /^\/(?:shorts|live|embed|v)\/([\w-]+)/.exec(u.pathname);
  return valid(m?.[1]);
}
