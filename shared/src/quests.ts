/** The twelve Cozy Alchemy Story Clinic visits. Their words live in the interface's locale files (game:quests.*). */
export interface Quest {
  readonly id: string;
  /** Every listed molecule is needed, unless `any` is set, when one is enough. */
  readonly molecules: readonly string[];
  readonly any?: boolean;
  readonly stardust: number;
}

export const QUESTS: readonly Quest[] = [
  { id: "seedling", molecules: ["water"], stardust: 20 },
  { id: "baker", molecules: ["sodium-bicarbonate", "carbon-dioxide"], stardust: 30 },
  { id: "vinegar", molecules: ["acetic-acid"], stardust: 30 },
  { id: "candy", molecules: ["isoamyl-acetate", "ethyl-acetate"], any: true, stardust: 35 },
  { id: "hiker", molecules: ["menthol"], stardust: 40 },
  { id: "perfumer", molecules: ["vanillin"], stardust: 40 },
  { id: "barista", molecules: ["caffeine"], stardust: 45 },
  { id: "physician", molecules: ["aspirin"], stardust: 45 },
  { id: "nutritionist", molecules: ["vitamin-c"], stardust: 50 },
  { id: "neuroscientist", molecules: ["dopamine", "serotonin"], stardust: 60 },
  { id: "runner", molecules: ["atp"], stardust: 70 },
  { id: "botanist", molecules: ["chlorophyll-core"], stardust: 80 },
];

export const questDone = (quest: Quest, unlocked: ReadonlySet<string>): boolean =>
  quest.any ? quest.molecules.some((m) => unlocked.has(m)) : quest.molecules.every((m) => unlocked.has(m));
export const questsDone = (unlocked: ReadonlySet<string>): string[] => QUESTS.filter((q) => questDone(q, unlocked)).map((q) => q.id);
