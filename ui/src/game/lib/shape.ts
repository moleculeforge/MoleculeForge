/** How a screen of the game is put together: `wide` on a desk, `tall` on a phone held upright, `low` on one lying down. */
import { useIsPhone, useMediaQuery } from "@/lib/useMedia";
import { LOW_QUERY } from "./low";

export type Shape = "wide" | "tall" | "low";

export function useShape(): Shape {
  const low = useMediaQuery(LOW_QUERY);
  const phone = useIsPhone();
  return low ? "low" : phone ? "tall" : "wide";
}
