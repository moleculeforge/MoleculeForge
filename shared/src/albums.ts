/** The eight sticker albums: 78 molecules, and what completing each one unlocks. */
export interface Album {
  readonly code: string;
  readonly reward: string;
  readonly molecules: readonly string[];
}

export const ALBUMS: readonly Album[] = [
  { code: "KITCHEN_PANTRY", reward: "DECOR_BRASS_GLASSWARE", molecules: ["water", "acetic-acid", "citric-acid", "ethanol", "sucrose", "glucose", "fructose", "lactose", "piperine", "glutamic-acid"] },
  { code: "AROMA_GARDEN", reward: "DECOR_FLORAL_VASE", molecules: ["isoamyl-acetate", "ethyl-butyrate", "vanillin", "limonene", "cinnamaldehyde", "coumarin", "linalool", "geraniol", "eugenol", "benzaldehyde"] },
  { code: "MEDICINE_CABINET", reward: "OUTFIT_DOCTOR_COAT", molecules: ["paracetamol", "aspirin", "ibuprofen", "naproxen", "penicillin-g", "amoxicillin", "menthol", "camphor", "salicylic-acid", "vitamin-c"] },
  { code: "MOLECULES_OF_JOY", reward: "SKIN_COZY_WOODEN", molecules: ["dopamine", "serotonin", "caffeine", "theobromine", "phenethylamine", "adrenaline", "gaba", "melatonin"] },
  { code: "COSMIC_ATMOSPHERES", reward: "DECOR_NEBULA_WINDOW", molecules: ["hydrogen", "oxygen", "nitrogen", "methane", "ammonia", "hydrogen-sulfide", "carbon-dioxide", "hydrogen-cyanide", "ozone", "sulfur-dioxide"] },
  { code: "IONIC_CRYSTALS", reward: "SKIN_LIQUID_GLASS", molecules: ["sodium-chloride", "sodium-bicarbonate", "calcium-carbonate", "lithium-fluoride", "sodium-fluoride", "potassium-chloride", "potassium-iodide", "magnesium-chloride", "calcium-chloride", "potassium-nitrate"] },
  { code: "BUILDING_BLOCKS", reward: "DECOR_GOLDEN_TERRARIUM", molecules: ["glycine", "alanine", "serine", "cysteine", "phenylalanine", "tryptophan", "adenine", "guanine", "cytosine", "thymine", "ribose", "amp"] },
  { code: "LEGENDARY_MACROMOLECULES", reward: "SKIN_AURORA_GEM", molecules: ["atp", "nadh", "heme-b", "chlorophyll-a", "b12-core", "coenzyme-a", "erythromycin", "paclitaxel"] },
];

const albumByMolecule = new Map(ALBUMS.flatMap((a) => a.molecules.map((m) => [m, a.code] as const)));
export const albumOf = (molecule: string): string | null => albumByMolecule.get(molecule) ?? null;
