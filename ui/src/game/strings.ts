/**
 * The game's texts. English travels with the game's own part of the bundle; the reader's language is fetched
 * the way the app fetches every other catalogue (lib/i18n.ts), and from then on changes with the app's language.
 */
import i18next from "i18next";
import en from "@/locales/en/game.json";

/** Resolves when the texts are there in the language on screen. A language the game has no texts in reads English. */
export async function loadStrings(): Promise<void> {
  i18next.addResourceBundle("en", "game", en, true, true);
  await i18next.loadNamespaces("game");
}
