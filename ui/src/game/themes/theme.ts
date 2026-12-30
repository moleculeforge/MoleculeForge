/** Switch the document between the workbench's look and one of the game's three themes. */
import { useApp } from "@/state/app";
import { GAME_THEMES, type GameTheme } from "@shared/api.ts";

export const isGameTheme = (value: unknown): value is GameTheme => GAME_THEMES.includes(value as GameTheme);
export const isDark = (theme: GameTheme): boolean => theme !== "daylight-studio";

/** Dress the document in a game theme. The workbench's own theme preference is not touched. */
export function applyGameTheme(theme: GameTheme): void {
  const root = document.documentElement;
  root.dataset.gameTheme = theme;
  root.dataset.theme = isDark(theme) ? "dark" : "light";
}
export function leaveGameTheme(): void {
  const root = document.documentElement;
  delete root.dataset.gameTheme;
  root.dataset.theme = useApp.getState().theme;
}
