// Telling English titles from other languages, for the "English only" filter (Home,
// Subscriptions, search, and Shorts through shorts_page.rs, which gets the word lists).

// Common words, for the English only filter: English ones, and other languages' written in the
// same letters.
export const ENGLISH_WORDS =
  "the a an and or but is are was were be been to of in on at for with this that these those it its you your i my me we our they their he she his her what how why when who not no yes do does did can will just so if all get got have has had from by about out up like one new day time love when here there more most best video watch wait vs how top first make made try trying funny cute food cat dog life world people man woman girl boy guy kids baby game car house never ever every only really now today still after before over why perfect satisfying amazing insane crazy part challenge prank fail win epic real good bad big little old back look see know think want need go going come take give say said don didn isn won t s m ll ve re skills shorts tutorial tips hack hacks recipe home work school family friend friends mom dad wife husband would could should than then them him us viral funny fyp foryou trending edit edits meme memes comedy music song dance gaming gameplay cats dogs animals pets cute moments best clip clips movie movies anime football soccer basketball nba nfl sports cooking asmr art diy fitness gym motivation fashion beauty makeup travel nature science tech news reaction reacts story storytime ai shorts short youtube".split(" ");
export const FOREIGN_WORDS =
  "el la los las un una unos y o pero es son fue ser de del en con por para que qué como cómo cuando muy más mi tu su sus nuestro lo le se no sí ya hay este esta eso aquí pra não é você eu meu minha uma com por isso essa esse mais muito também le les des du et est sont avec pour dans sur pas je tu il elle nous vous ce cette qui quoi der die das und ist sind mit für nicht ich du ein eine auf zu im den dem il lo gli e è sono di da per che non io tu ma nel della degli del ve bir bu ne ile için çok ben sen ya da ang ng mga sa na at ay ko mo siya hindi ako ikaw yang dan di ini itu tidak saya kamu apa ada untuk dengan".split(" ");

const ENGLISH = new Set(ENGLISH_WORDS);
const FOREIGN = new Set(FOREIGN_WORDS);

/**
 * Whether a title (and description, when there is one) looks like it isn't English: mostly
 * another alphabet, accented letters (ñ, ã, ç…), more common words of other languages than
 * English ones, mostly words that aren't common English, or three or more words and none English.
 * Hashtags count as words.
 */
export function notEnglish(title: string, description = ""): boolean {
  const text = `${title} ${description}`.replace(/https?:\/\/\S+/g, " ").replace(/@\S+/g, " ").replace(/#/g, " ");
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length >= 4) {
    const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
    if (latin / letters.length < 0.8) return true;
    const accented = letters.filter((c) => /[^a-zA-Z]/.test(c) && /\p{Script=Latin}/u.test(c)).length;
    if (accented / letters.length > 0.02) return true;
  }
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const english = words.filter((w) => ENGLISH.has(w)).length;
  const foreign = words.filter((w) => FOREIGN.has(w) && !ENGLISH.has(w)).length;
  if (foreign > english) return true;
  const other = words.filter((w) => !ENGLISH.has(w) && !/^\d+$/.test(w)).length;
  if (other >= 3 && other > english * 2) return true;
  return words.length >= 3 && english === 0;
}
