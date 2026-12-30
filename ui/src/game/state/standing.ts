/** What a player could reach next on the monthly table. */
import type { Leaderboard } from "@shared/api.ts";

export type Goal =
  | { readonly kind: "enter" }
  | { readonly kind: "top10"; readonly points: number; readonly share: number }
  | { readonly kind: "overtake"; readonly points: number; readonly rank: number; readonly handle: string; readonly share: number }
  | { readonly kind: "lead"; readonly points: number }
  | { readonly kind: "alone" };

/** Points needed are one more than the gap, because equal scores keep the order in which they were reached. */
export function nextGoal({ me, top }: Pick<Leaderboard, "me" | "top">): Goal {
  if (!me) return { kind: "enter" };
  const toward = (score: number) => ({ points: Math.max(1, score - me.score + 1), share: Math.min(1, me.score / Math.max(1, score)) });
  if (me.rank > 10 && top[9]) return { kind: "top10", ...toward(top[9].score) };
  if (me.rank > 1) {
    const above = top[me.rank - 2];
    if (above) return { kind: "overtake", rank: above.rank, handle: above.handle, ...toward(above.score) };
  }
  const second = top.find((r) => r.rank === 2);
  return second ? { kind: "lead", points: me.score - second.score } : { kind: "alone" };
}
