/** T19/T20/T23: standing on the table, the Codex's search, mastery, rewards and arranging the lab. */
import { describe, expect, it } from "vitest";
import { catalog } from "@/game/lib/chem";
import { search } from "@/game/lib/search";
import { freeSpot, withDecor, withTerrarium } from "@/game/lab/arrange";
import { shownLayout } from "@/game/lab/room";
import { nextGoal } from "@/game/state/standing";
import { builtEntries, emblemsOf, masteryText } from "@/game/ui/download";
import { ALBUMS } from "@shared/albums.ts";
import type { CodexState, LabLayout, Leaderboard } from "@shared/api.ts";
import { LAB_LIMIT } from "@shared/api.ts";
import { mastery, MASTERY_AXES, masteryShare } from "@shared/mastery.ts";
import { COSMETICS, divisionFor, frameFor, laureateStars, medalFor, ownedCosmetics, passTier } from "@shared/rewards.ts";
import { calendarFeatured, seasonBounds, seasonCodeAt, seasonTheme } from "@shared/seasons.ts";

const row = (rank: number, handle: string, score: number) => ({ rank, handle, score, school: null, molecules: 1, firstTryPct: 0, medal: null, division: "APPRENTICE" as const, frame: "DEFAULT" as const });
const board = (me: Leaderboard["me"], top: Leaderboard["top"]): Pick<Leaderboard, "me" | "top"> => ({ me, top });

describe("what to reach for next", () => {
  const ten = Array.from({ length: 10 }, (_v, i) => row(i + 1, `C${i + 1}`, 1000 - i * 50));

  it("asks a newcomer for a first molecule", () => {
    expect(nextGoal(board(null, ten))).toEqual({ kind: "enter" });
  });

  it("counts the points to the tenth place, then to the one just above", () => {
    const outside = nextGoal(board(row(31, "Me", 300), ten));
    expect(outside).toMatchObject({ kind: "top10", points: 551 / 1 - 300 });
    expect(outside.kind === "top10" && outside.share).toBeCloseTo(300 / 550, 3);
    const inside = nextGoal(board(row(4, "Me", 870), ten));
    expect(inside).toMatchObject({ kind: "overtake", rank: 3, handle: "C3", points: 31 });
  });

  it("tells the leader how far ahead they are, and says so when nobody else is there", () => {
    expect(nextGoal(board(row(1, "Me", 1200), [row(1, "Me", 1200), row(2, "C2", 900)]))).toEqual({ kind: "lead", points: 300 });
    expect(nextGoal(board(row(1, "Me", 50), [row(1, "Me", 50)]))).toEqual({ kind: "alone" });
  });

  it("never asks for nothing: an equal score still needs one point", () => {
    const equal = nextGoal(board(row(2, "Me", 900), [row(1, "C1", 900), row(2, "Me", 900)]));
    expect(equal.kind === "overtake" && equal.points).toBe(1);
  });
});

describe("finding a molecule", () => {
  it("finds it by English name, Thai name, formula and key, however it is written", () => {
    const by = (query: string) => search(catalog.entries, query).map((e) => e.key);
    expect(by("water")).toContain("water");
    expect(by("น้ำ")).toContain("water");
    expect(by("C₆H₆")).toContain("benzene");
    expect(by("c6h6")).toContain("benzene");
    expect(by("sodium chloride")).toContain("sodium-chloride");
    expect(by("sodiumchloride")).toContain("sodium-chloride");
    expect(by("  ")).toHaveLength(catalog.entries.length);
    expect(by("zzzz")).toHaveLength(0);
  });

  it("needs every word, in any order", () => {
    expect(search(catalog.entries, "acid acetic").map((e) => e.key)).toContain("acetic-acid");
    expect(search(catalog.entries, "acetic nothing").map((e) => e.key)).toHaveLength(0);
  });
});

describe("mastery", () => {
  it("counts the six sides from what has been built, and never passes the goal", () => {
    const some = catalog.entries.filter((e) => e.rings > 0).slice(0, 30);
    const values = mastery(some);
    expect(values.map((m) => m.axis)).toEqual([...MASTERY_AXES]);
    for (const m of values) expect(masteryShare(m)).toBeLessThanOrEqual(1);
    expect(values.find((m) => m.axis === "RINGS")!.found).toBe(30);
  });

  it("counts as ions what is made of ions or holds a metal, not every molecule that shimmers like a crystal", () => {
    const ions = (...keys: string[]) => mastery(keys.map((key) => catalog.byKey.get(key)!)).find((m) => m.axis === "IONS")!.found;
    const shimmering = catalog.entries.filter((e) => e.effect === "IONIC_CRYSTAL_LATTICE" && !e.smiles.includes(".") && e.groups.METAL_CHELATE === undefined).map((e) => e.key);
    expect(shimmering).toEqual(expect.arrayContaining(["urea", "oxalic-acid", "acetamide"]));
    expect(ions(...shimmering)).toBe(0);
    expect(ions("sodium-chloride", "calcium-carbonate", "heme-b", "chlorophyll-a", "water")).toBe(4);
  });

  it("says 'full' instead of counting past the goal", () => {
    const t = ((key: string, vars: Record<string, number>) => `${key}:${vars.found}/${vars.goal}`) as never;
    expect(masteryText({ axis: "RINGS", found: 12, goal: 20 }, t)).toBe("game:mastery.value:12/20");
    expect(masteryText({ axis: "RINGS", found: 34, goal: 20 }, t)).toBe("game:mastery.full:34/20");
  });

  it("reads the Codex's cards back as catalogue entries, skipping what is not in it", () => {
    const codex = { cards: [{ key: "water", hash: "h1", formula: "H2O", best: 30, timesBuilt: 1, discoveredAt: "2026-05-01T00:00:00.000Z" }, { key: null, hash: "h2", formula: "C2H7N", best: 10, timesBuilt: 1, discoveredAt: "2026-05-02T00:00:00.000Z" }] } as CodexState;
    expect(builtEntries(codex).map((e) => e.key)).toEqual(["water"]);
    expect(builtEntries(null)).toEqual([]);
  });
});

describe("what a season gives", () => {
  it("gives a medal to the first ten and nothing to the eleventh", () => {
    expect([1, 2, 3, 4, 5, 6, 10].every((r) => medalFor(r) !== null)).toBe(true);
    expect(medalFor(11)).toBeNull();
    expect(frameFor(1)).toBe("ORBITAL_GOLD");
    expect(frameFor(3)).toBe("ORBITAL_CYAN");
    expect(frameFor(10)).toBe("ORBITAL_CRYSTAL");
    expect(frameFor(11)).toBe("DEFAULT");
  });

  it("adds a star at one, three, six and twelve months", () => {
    expect([0, 1, 2, 3, 5, 6, 11, 12, 40].map(laureateStars)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it("moves a chemist up a division as their Codex grows", () => {
    expect([0, 14, 15, 49, 50].map(divisionFor)).toEqual(["APPRENTICE", "APPRENTICE", "RESEARCHER", "RESEARCHER", "MASTER"]);
    expect([0, 999, 1000, 7500].map(passTier)).toEqual([0, 0, 1, 3]);
  });

  it("unlocks a cosmetic only from the album, pass tier, rank or pioneering that names it", () => {
    const start = ownedCosmetics(new Set(), 0);
    expect([...start].every((id) => COSMETICS[id].from === "START")).toBe(true);
    const extra = (owned: ReadonlySet<string>) => [...owned].filter((id) => !start.has(id as never));
    for (const album of ALBUMS) {
      expect(extra(ownedCosmetics(new Set([album.code]), 0)).every((id) => COSMETICS[id as never].from === album.code), album.code).toBe(true);
    }
    expect(extra(ownedCosmetics(new Set(), 1))).toEqual(["DECOR_STUDY_SHELF"]);
    expect(ownedCosmetics(new Set(), 3).size).toBeGreaterThan(ownedCosmetics(new Set(), 1).size);
    expect(extra(ownedCosmetics(new Set(), 0, false, true))).toEqual(["DECOR_DIAMOND_TERRARIUM"]);
    // A top-ten finish brings the golden coat, and the atom shaders that albums otherwise hold.
    const top10 = extra(ownedCosmetics(new Set(), 0, true, false));
    expect(top10).toContain("OUTFIT_GOLDEN_COAT");
    expect(top10.every((id) => COSMETICS[id as never].from === "TOP10" || COSMETICS[id as never].kind === "skin")).toBe(true);
  });

  it("names the emblems a player has earned, and marks the holographic one", () => {
    const t = ((key: string) => key) as never;
    const reward = (key: string, metadata: Record<string, unknown> = {}) => ({ key, season: "2026-05", rank: 1, medal: null, certificateToken: null, metadata } as never);
    const earned = emblemsOf([reward("R14_RIBBON_STREAK_AND_STORY", { streak: true }), reward("R11_RIBBON_CALCULATOR")], t);
    expect(earned).toEqual([{ text: "game:ribbon.streak.name", shiny: true }, { text: "game:ribbon.calculator.name", shiny: false }]);
    expect(emblemsOf([reward("R14_RIBBON_STREAK_AND_STORY", { helper: false })], t)).toEqual([]);
  });
});

describe("the month itself", () => {
  it("runs from the first of the month in Bangkok to the first of the next", () => {
    const { startsAt, endsAt } = seasonBounds("2026-05");
    expect(new Date(startsAt).toISOString()).toBe("2026-04-30T17:00:00.000Z");
    expect(new Date(endsAt).toISOString()).toBe("2026-05-31T17:00:00.000Z");
    expect(seasonCodeAt(Date.parse("2026-04-30T16:59:00.000Z"))).toBe("2026-04");
    expect(seasonCodeAt(Date.parse("2026-04-30T17:00:01.000Z"))).toBe("2026-05");
  });

  it("gives every month a theme and a molecule, the same one on every device", () => {
    const codes = ["2026-01", "2026-05", "2026-12", "2027-03"];
    for (const code of codes) {
      const theme = seasonTheme(code);
      expect(theme.en.length).toBeGreaterThan(3);
      expect(theme.th.length).toBeGreaterThan(3);
      expect(calendarFeatured(catalog, code).key).toBe(calendarFeatured(catalog, code).key);
    }
    expect(new Set(codes.map((c) => calendarFeatured(catalog, c).key)).size).toBeGreaterThan(1);
  });
});

describe("arranging the lab", () => {
  const empty: LabLayout = { items: [], outfit: null };

  it("puts a new piece at arm's length from everything already there", () => {
    let layout: LabLayout = { items: [{ item: "DECOR_OAK_DESK", x: 0, z: 0, turn: 0 }], outfit: null };
    const added: [number, number][] = [];
    for (let i = 0; i < 12; i++) {
      layout = withDecor(layout, [], "DECOR_READING_LAMP")!;
      const last = layout.items.at(-1)!;
      for (const [x, z] of [...added, [0, 0] as [number, number]]) expect(Math.hypot(last.x - x, last.z - z)).toBeGreaterThanOrEqual(0.75);
      added.push([last.x, last.z]);
    }
    expect(layout.items.every((i) => Math.abs(i.x) < 5 && Math.abs(i.z) < 5)).toBe(true);
  });

  it("shows no molecule twice, and stops at the lab's limit", () => {
    const once = withTerrarium(empty, ["water"], "water")!;
    expect(once.items.filter((i) => i.item === "TERRARIUM" && i.molecule === "water")).toHaveLength(1);
    expect(withTerrarium(once, ["water"], "water")).toBeNull();
    let full: LabLayout = { items: [{ item: "DECOR_OAK_DESK", x: 0, z: 0, turn: 0 }], outfit: null };
    while (full.items.length < LAB_LIMIT) full = withDecor(full, [], "DECOR_READING_LAMP")!;
    expect(full.items).toHaveLength(LAB_LIMIT);
    expect(withDecor(full, [], "DECOR_READING_LAMP")).toBeNull();
    expect(withTerrarium(full, ["water"], "water")).toBeNull();
  });

  it("fills an untouched lab with the starter furniture and the newest molecules", () => {
    expect(shownLayout(empty, []).items.map((i) => i.item)).toEqual(["DECOR_OAK_DESK", "DECOR_READING_LAMP", "DECOR_POTTED_FERN"]);
    const shown = shownLayout(empty, ["water", "benzene"]);
    expect(shown.items.filter((i) => i.item === "TERRARIUM").map((i) => i.molecule)).toEqual(["water", "benzene"]);
    // Once it has been arranged, the lab is left exactly as its owner left it.
    const mine: LabLayout = { items: [{ item: "DECOR_ORRERY", x: 1, z: 1, turn: 0 }], outfit: null };
    expect(shownLayout(mine, ["water"])).toBe(mine);
  });
});
