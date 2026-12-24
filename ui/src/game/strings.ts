/** The game's texts travel with its own part of the bundle and join the others once it is loaded. */
import i18next from "i18next";
import en from "@/locales/en/game.json";
import th from "@/locales/th/game.json";

const add = (): void => {
  i18next.addResourceBundle("en", "game", en, true, true);
  i18next.addResourceBundle("th", "game", th, true, true);
};
if (i18next.isInitialized) add();
else i18next.on("initialized", add);
