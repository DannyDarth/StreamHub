import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// The window's X (Settings → General → "When you close the window": Ask): keep StreamHub running
// in the tray (live notifications, updates) or quit it.

let open = false;

export function setUp(remember: (choice: "tray" | "quit") => void) {
  void listen("close-asked", () => {
    if (open) return;
    open = true;
    const backdrop = document.createElement("div");
    backdrop.className = "close-ask";
    const box = document.createElement("div");
    box.className = "close-ask-box";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "close-ask-title");
    const title = document.createElement("h2");
    title.id = "close-ask-title";
    title.textContent = "Close StreamHub?";
    const text = document.createElement("p");
    text.textContent =
      "Keep it running in the tray for live notifications and updates, or quit it completely.";
    const rememberLabel = document.createElement("label");
    rememberLabel.className = "check";
    const box2 = document.createElement("input");
    box2.type = "checkbox";
    rememberLabel.append(box2, document.createTextNode(" Remember my choice (change it in Settings)"));
    const buttons = document.createElement("div");
    buttons.className = "close-ask-buttons";
    const done = (choice: "tray" | "quit" | null) => {
      open = false;
      backdrop.remove();
      document.removeEventListener("keydown", onKey, true);
      if (!choice) return;
      if (box2.checked) remember(choice);
      void invoke("close_choice", { choice });
    };
    const cancel = document.createElement("button");
    cancel.textContent = "Cancel";
    cancel.onclick = () => done(null);
    const tray = document.createElement("button");
    tray.textContent = "Keep in tray";
    tray.onclick = () => done("tray");
    const quit = document.createElement("button");
    quit.className = "primary";
    quit.textContent = "Quit StreamHub";
    quit.onclick = () => done("quit");
    buttons.append(cancel, tray, quit);
    box.append(title, text, rememberLabel, buttons);
    backdrop.append(box);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) done(null);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        done(null);
      }
    };
    document.addEventListener("keydown", onKey, true);
    document.body.append(backdrop);
    quit.focus();
  });
}
