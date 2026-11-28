// The Shorts tab as YouTube's own Shorts page inside StreamHub (shorts_page.rs), ads taken out.
// This is the place it fills: StreamHub keeps the page over it while the Shorts tab shows, and
// hides it otherwise (another tab, or StreamHub's player opened over it).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { h } from "./ui";
import * as player from "./player";
import type { Settings } from "./types";

// Common words, for the English only filter: English ones, and other languages' written in the
// same letters.
export const ENGLISH_WORDS =
  "the a an and or but is are was were be been to of in on at for with this that these those it its you your i my me we our they their he she his her what how why when who not no yes do does did can will just so if all get got have has had from by about out up like one new day time love when here there more most best video watch wait vs how top first make made try trying funny cute food cat dog life world people man woman girl boy guy kids baby game car house never ever every only really now today still after before over why perfect satisfying amazing insane crazy part challenge prank fail win epic real good bad big little old back look see know think want need go going come take give say said don didn isn won t s m ll ve re skills shorts tutorial tips hack hacks recipe home work school family friend friends mom dad wife husband would could should than then them him us viral funny fyp foryou trending edit edits meme memes comedy music song dance gaming gameplay cats dogs animals pets cute moments best clip clips movie movies anime football soccer basketball nba nfl sports cooking asmr art diy fitness gym motivation fashion beauty makeup travel nature science tech news reaction reacts story storytime ai shorts short youtube".split(" ");
export const FOREIGN_WORDS =
  "el la los las un una unos y o pero es son fue ser de del en con por para que qué como cómo cuando muy más mi tu su sus nuestro lo le se no sí ya hay este esta eso aquí pra não é você eu meu minha uma com por isso essa esse mais muito também le les des du et est sont avec pour dans sur pas je tu il elle nous vous ce cette qui quoi der die das und ist sind mit für nicht ich du ein eine auf zu im den dem il lo gli e è sono di da per che non io tu ma nel della degli del ve bir bu ne ile için çok ben sen ya da ang ng mga sa na at ay ko mo siya hindi ako ikaw yang dan di ini itu tidak saya kamu apa ada untuk dengan".split(" ");

let getSettings: () => Settings;
let hideChannel: (id: string, name: string) => void;

const slot = h("div", { class: "shorts-page-slot" }, h("div", { class: "shorts-page-loading" }, "Loading Shorts…"));

let last = "";
let lastFilters = "";

function filters(): string {
  const s = getSettings();
  return JSON.stringify({
    hideAi: s.ytHideAi,
    words: s.ytHiddenWords
      .split(",")
      .map((w) => w.trim().toLowerCase())
      .filter(Boolean),
    channels: s.ytHiddenChannels.filter((c) => !c.id.startsWith("name:")).map((c) => c.id),
    names: s.ytHiddenChannels.map((c) => c.name.toLowerCase()),
    english: s.ytShortsEnglish,
    en: ENGLISH_WORDS,
    foreign: FOREIGN_WORDS,
  });
}

/** Keep the page over the slot while it's on screen (and StreamHub's player isn't covering it). */
function sync() {
  if (!getSettings) return;
  const covered = player.covering();
  if (!slot.isConnected || covered) {
    if (last !== "hidden") {
      last = "hidden";
      void invoke("ys_hide").catch(() => {});
    }
    return;
  }
  const r = slot.getBoundingClientRect();
  const f = filters();
  const key = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
  if (key === last && f === lastFilters) return;
  last = key;
  lastFilters = f;
  void invoke("ys_show", { x: r.left, y: r.top, width: r.width, height: r.height, filters: f }).catch(() => {
    // still being made: try again
    last = "";
  });
}

export function setUp(settings: () => Settings, hide: (id: string, name: string) => void): void {
  getSettings = settings;
  hideChannel = hide;
  window.setInterval(sync, 200);
  window.addEventListener("resize", sync);
  void listen<{ id: string; name: string }>("shorts-hide-channel", (e) => {
    hideChannel(e.payload.id || `name:${e.payload.name}`, e.payload.name);
    lastFilters = "";
    sync();
  });
}

/** Start over with fresh Shorts (Refresh). */
export function refresh(): void {
  void invoke("ys_reload").catch(() => {});
}

/** The Shorts tab's place for the page. */
export function view(): HTMLElement {
  queueMicrotask(sync);
  return slot;
}
