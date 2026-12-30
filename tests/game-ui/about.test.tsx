/** "Never leaves this device" is true of the trial, and of all but the game on a page that comes from a game server. */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { AboutLite } from "@/app/LiteNotice";
import { TooltipProvider } from "@/design-system/primitives";
import { initI18n } from "@/lib/i18n";

vi.mock("@/lib/edition", async (original) => ({ ...(await original<typeof import("@/lib/edition")>()), IS_LITE: true }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let t: Awaited<ReturnType<typeof initI18n>>["t"];
beforeAll(async () => void ({ t } = await initI18n()));
afterEach(() => document.querySelector('meta[name="mf-game-api"]')?.remove());

async function about(): Promise<string> {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<TooltipProvider><AboutLite /></TooltipProvider>));
  await act(async () => host.querySelector<HTMLElement>('[data-testid="about-lite"]')!.click());
  const text = document.querySelector('[data-testid="about-lite-dialog"]')!.textContent!;
  await act(async () => root.unmount());
  host.remove();
  return text;
}

it("About names the game as the exception where the page comes from a game server, and only there", async () => {
  expect(await about()).toContain(t("lite.about.body"));
  expect(await about()).not.toContain(t("lite.about.served"));
  document.head.insertAdjacentHTML("beforeend", '<meta name="mf-game-api" content="/api">');
  expect(await about()).toContain(t("lite.about.served"));
});
