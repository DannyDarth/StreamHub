// In-app "went live" notifications: small cards that slide in at the bottom-right of StreamHub's
// window (Settings → Notifications). Built outside render(), so StreamHub's re-renders don't
// touch them.

export interface LiveToast {
  platform: "twitch" | "kick";
  channel: string;
  name: string;
  title: string;
  game: string;
  avatar?: string | null;
}

const MAX = 3;
const COLORS = { twitch: "#9147ff", kick: "#53fc18" } as const;
const LABELS = { twitch: "Twitch", kick: "Kick" } as const;

let box: HTMLElement | null = null;
let more: HTMLElement | null = null;
let extra = 0;

export function container(): HTMLElement {
  if (box && document.body.contains(box)) return box;
  box = document.createElement("div");
  box.className = "toasts";
  box.setAttribute("role", "region");
  box.setAttribute("aria-label", "Live notifications");
  document.body.appendChild(box);
  return box;
}

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Slide it out, then remove it. */
function dismiss(card: HTMLElement) {
  if (card.classList.contains("leaving")) return;
  card.classList.add("leaving");
  const gone = () => {
    card.remove();
    if (more && box && box.querySelectorAll(".toast:not(.toast-more)").length < MAX) {
      more.remove();
      more = null;
      extra = 0;
    }
  };
  // the card's own slide-out (not the timer bar's end bubbling up)
  card.addEventListener("animationend", (e) => {
    if (e.target === card) gone();
  });
  window.setTimeout(gone, 600);
}

/** Timer bar: drains over `seconds` (0: stays until dismissed); hovering pauses it. */
function timer(card: HTMLElement, seconds: number) {
  if (seconds <= 0) return;
  const bar = el("div", "toast-bar");
  bar.style.animationDuration = `${seconds}s`;
  bar.addEventListener("animationend", () => dismiss(card));
  card.appendChild(bar);
}

function showMore(n: number, onMore: () => void, seconds: number) {
  extra += n;
  const root = container();
  if (!more) {
    more = el("button", "toast toast-more");
    (more as HTMLButtonElement).type = "button";
    more.addEventListener("click", () => {
      onMore();
      if (more) dismiss(more);
    });
    root.appendChild(more);
    timer(more, seconds);
  }
  more.firstChild?.remove();
  more.prepend(document.createTextNode(`+${extra} more went live`));
}

/** Show these channels' notifications (newest at the bottom; at most 3, then "+N more"). */
export function show(
  items: LiveToast[],
  seconds: number,
  onWatch: (t: LiveToast) => void,
  onMore: () => void,
) {
  const root = container();
  for (const t of items) {
    if (root.querySelectorAll(".toast:not(.toast-more):not(.leaving)").length >= MAX) {
      showMore(1, onMore, seconds);
      continue;
    }
    const color = COLORS[t.platform];
    const card = el("div", "toast");
    card.setAttribute("role", "status");
    card.style.setProperty("--toast-color", color);

    const pic = el("div", "toast-pic");
    if (t.avatar) {
      const img = document.createElement("img");
      img.src = t.avatar;
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.onerror = () => {
        img.remove();
        pic.textContent = t.name.slice(0, 1).toUpperCase();
      };
      pic.appendChild(img);
    } else {
      pic.textContent = t.name.slice(0, 1).toUpperCase();
    }

    const text = el("div", "toast-text");
    const top = el("div", "toast-top");
    top.append(el("strong", "", t.name), el("span", "toast-live", "LIVE"));
    const where = el("div", "toast-where");
    where.append(el("span", "toast-dot"), document.createTextNode([LABELS[t.platform], t.game].filter(Boolean).join(" · ")));
    text.append(top);
    if (t.title) text.append(el("div", "toast-title", t.title));
    text.append(where);

    const actions = el("div", "toast-actions");
    const close = el("button", "toast-close", "✕") as HTMLButtonElement;
    close.type = "button";
    close.setAttribute("aria-label", `Dismiss ${t.name}`);
    close.addEventListener("click", () => dismiss(card));
    const watch = el("button", "toast-watch", "Watch") as HTMLButtonElement;
    watch.type = "button";
    watch.addEventListener("click", () => {
      onWatch(t);
      dismiss(card);
    });
    actions.append(close, watch);

    card.append(pic, text, actions);
    timer(card, seconds);
    // above the "+N more" line, which stays last
    if (more) root.insertBefore(card, more);
    else root.appendChild(card);
  }
}
