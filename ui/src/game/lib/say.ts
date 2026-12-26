/** Turning what went wrong into words and a toast. */
import i18next from "i18next";
import { useApp } from "@/state/app";
import { ServiceError } from "../service";

export function errorMessage(error: unknown): string {
  if (!(error instanceof ServiceError)) return i18next.t("game:error.INTERNAL");
  const params = Object.fromEntries(Object.entries(error.details).filter(([, v]) => typeof v === "string" || typeof v === "number"));
  return i18next.t(`game:error.${error.code}`, params);
}
/** Orbit's tone: a hiccup is information, not an alarm. */
export const report = (error: unknown, again?: () => void): void =>
  void useApp.getState().pushToast({ tone: "warning", title: errorMessage(error), ...(again ? { action: { label: i18next.t("game:arena.retry"), run: again } } : {}) });
/** Something that did not work just now and is caught up on without the player. */
export const later = (title: string, body: string): void => void useApp.getState().pushToast({ tone: "info", title, body });
export const cheer = (title: string, body?: string): void => void useApp.getState().pushToast({ tone: "success", title, ...(body ? { body } : {}) });
/** Run an action started by a click and say so when it fails. */
export function attempt(work: () => Promise<unknown>): void {
  work().catch((error: unknown) => report(error));
}
