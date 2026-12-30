/** Medals, the fifteen extended rewards, divisions, ribbons and the personal monthly pass. */

export const REWARD_KEYS = [
  "R01_QR_CERTIFICATE", "R02_MASTERY_TRANSCRIPT", "R03_LOBBY_MUSEUM_SPOT", "R04_ORBITAL_AVATAR_FRAME", "R05_EXOTIC_ATOM_SHADERS",
  "R06_LEGENDARY_LAB_DECOR", "R07_LOFI_MUSIC_PACKS", "R08_CHAMPION_CHALLENGE_PICK", "R09_CODEX_PRO_TIP_NOTE", "R10_SKILL_DIVISION_TROPHY",
  "R11_RIBBON_CALCULATOR", "R12_RIBBON_PIONEER", "R13_RIBBON_RISING_ROOKIE", "R14_RIBBON_STREAK_AND_STORY", "R15_PERSONAL_COZY_PASS",
] as const;
export type RewardKey = (typeof REWARD_KEYS)[number];

export const MEDAL_CODES = [
  "SOVEREIGN_PLATINUM_GOLD_1", "QUANTUM_SILVER_LAUREATE_2", "COVALENT_BRONZE_LAUREATE_3", "ELITE_TITANIUM_MASTER_4_5", "VANGUARD_TOP10_HONOR_6_10",
] as const;
export type MedalCode = (typeof MEDAL_CODES)[number];
export const medalFor = (rank: number): MedalCode | null =>
  !Number.isInteger(rank) || rank < 1 || rank > 10 ? null : rank <= 3 ? MEDAL_CODES[rank - 1]! : rank <= 5 ? MEDAL_CODES[3] : MEDAL_CODES[4];

/** Months in the top ten at which a medal gains a star. */
export const LAUREATE_STARS = [1, 3, 6, 12] as const;
export const laureateStars = (months: number): number => LAUREATE_STARS.filter((m) => months >= m).length;

export type AvatarFrame = "DEFAULT" | "ORBITAL_GOLD" | "ORBITAL_CYAN" | "ORBITAL_CRYSTAL";
export const frameFor = (rank: number): AvatarFrame => (rank === 1 ? "ORBITAL_GOLD" : rank <= 3 ? "ORBITAL_CYAN" : rank <= 10 ? "ORBITAL_CRYSTAL" : "DEFAULT");

export const DIVISIONS = ["APPRENTICE", "RESEARCHER", "MASTER"] as const;
export type Division = (typeof DIVISIONS)[number];
/** Division by the number of different molecules ever discovered, fixed when a player first scores in a season. */
export const divisionFor = (lifetimeMolecules: number): Division => (lifetimeMolecules >= 50 ? "MASTER" : lifetimeMolecules >= 15 ? "RESEARCHER" : "APPRENTICE");

/** Personal points in a month that open each tier of the free pass. */
export const PASS_TIERS = [1000, 3500, 7500] as const;
export const passTier = (points: number): number => PASS_TIERS.filter((t) => points >= t).length;

export const TRANSCRIPT_MOLECULES = 50;
export const CALCULATOR_MIN_MOLECULES = 30;
export const STREAK_DAYS = 25;

/** Whether a value from outside is one of a known list. */
export const oneOf = <T>(list: readonly T[], value: unknown): value is T => (list as readonly unknown[]).includes(value);

export type AtomSkin = "DEFAULT_CPK" | "LIQUID_GLASS" | "AURORA_GEM" | "COZY_WOODEN";
export const ATOM_SKINS: readonly AtomSkin[] = ["DEFAULT_CPK", "LIQUID_GLASS", "AURORA_GEM", "COZY_WOODEN"];

/** Where cosmetic items come from. "START" items belong to everyone. */
export const COSMETICS = {
  SKIN_COZY_WOODEN: { kind: "skin", from: "MOLECULES_OF_JOY" },
  SKIN_LIQUID_GLASS: { kind: "skin", from: "IONIC_CRYSTALS" },
  SKIN_AURORA_GEM: { kind: "skin", from: "LEGENDARY_MACROMOLECULES" },
  DECOR_OAK_DESK: { kind: "decor", from: "START" },
  DECOR_READING_LAMP: { kind: "decor", from: "START" },
  DECOR_POTTED_FERN: { kind: "decor", from: "START" },
  DECOR_BRASS_GLASSWARE: { kind: "decor", from: "KITCHEN_PANTRY" },
  DECOR_FLORAL_VASE: { kind: "decor", from: "AROMA_GARDEN" },
  DECOR_NEBULA_WINDOW: { kind: "decor", from: "COSMIC_ATMOSPHERES" },
  DECOR_GOLDEN_TERRARIUM: { kind: "decor", from: "BUILDING_BLOCKS" },
  DECOR_GRANDMASTER_DESK: { kind: "decor", from: "LEGENDARY_MACROMOLECULES" },
  DECOR_STUDY_SHELF: { kind: "decor", from: "PASS_1" },
  DECOR_ORRERY: { kind: "decor", from: "PASS_3" },
  DECOR_DIAMOND_TERRARIUM: { kind: "decor", from: "PIONEER" },
  OUTFIT_SCARF: { kind: "outfit", from: "START" },
  OUTFIT_DOCTOR_COAT: { kind: "outfit", from: "MEDICINE_CABINET" },
  OUTFIT_GOLDEN_COAT: { kind: "outfit", from: "TOP10" },
  MUSIC_COSMIC_SYNTHWAVE: { kind: "music", from: "PASS_2" },
  MUSIC_MIDNIGHT_PIANO_RAIN: { kind: "music", from: "PASS_2" },
} as const;
export type CosmeticId = keyof typeof COSMETICS;
export type CosmeticSource = (typeof COSMETICS)[CosmeticId]["from"];
export const COSMETIC_IDS = Object.keys(COSMETICS) as CosmeticId[];

/** Everything a player owns, from completed albums, the best pass tier, top-ten finishes and the Uncharted Pioneer ribbon. */
export function ownedCosmetics(albums: ReadonlySet<string>, bestPassTier: number, top10 = false, pioneer = false): Set<CosmeticId> {
  return new Set(COSMETIC_IDS.filter((id) => {
    const { from, kind } = COSMETICS[id];
    if (from === "START") return true;
    if (from.startsWith("PASS_")) return bestPassTier >= Number(from.slice(5));
    if (from === "TOP10") return top10;
    if (from === "PIONEER") return pioneer;
    // Top-ten finishers also receive the exotic atom shaders (R05).
    return albums.has(from) || (kind === "skin" && top10);
  }));
}
