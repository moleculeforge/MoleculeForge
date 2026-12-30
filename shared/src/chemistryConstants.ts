/**
 * Immutable chemistry constants shared by the browser and the server: 28 elements (IUPAC standard
 * atomic weights, Pauling electronegativities, covalent radii, allowed valences) and 25 average bond
 * enthalpies. Nothing else in the game may define its own copy of these numbers.
 */

/** Allowed total bond orders of a covalently bonded atom, by formal charge. */
export type ValenceTable = Readonly<Record<number, readonly number[]>>;

export interface ElementInfo {
  readonly z: number;
  readonly symbol: string;
  readonly nameEn: string;
  readonly nameTh: string;
  /** Standard atomic weight. */
  readonly weight: number;
  /** Pauling electronegativity; null for the noble gases that have none. */
  readonly en: number | null;
  /** Covalent radius, Å. */
  readonly radius: number;
  readonly valence: ValenceTable;
  /** Charges of the bare (monatomic) ion. */
  readonly ions: readonly number[];
  /** Coordination numbers accepted for a metal centre (empty: never a coordination centre). */
  readonly coordination: readonly number[];
  readonly color: string;
}

const freeze = <T>(value: T): Readonly<T> => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};

const E = (
  z: number, symbol: string, nameEn: string, nameTh: string, weight: number, en: number | null, radius: number,
  valence: ValenceTable, ions: number[], coordination: number[], color: string,
): ElementInfo => ({ z, symbol, nameEn, nameTh, weight, en, radius, valence, ions, coordination, color });

export const ELEMENTS: readonly ElementInfo[] = freeze([
  E(1, "H", "Hydrogen", "ไฮโดรเจน", 1.008, 2.2, 0.31, { 0: [1] }, [1, -1], [], "#F8FAFC"),
  E(2, "He", "Helium", "ฮีเลียม", 4.0026, null, 0.28, { 0: [0] }, [], [], "#D9FFFF"),
  E(3, "Li", "Lithium", "ลิเทียม", 6.94, 0.98, 1.28, {}, [1], [], "#CC80FF"),
  E(5, "B", "Boron", "โบรอน", 10.81, 2.04, 0.84, { 0: [3], [-1]: [4] }, [], [], "#FFB5B5"),
  E(6, "C", "Carbon", "คาร์บอน", 12.011, 2.55, 0.76, { 0: [4], 1: [3], [-1]: [3] }, [], [], "#334155"),
  E(7, "N", "Nitrogen", "ไนโตรเจน", 14.007, 3.04, 0.71, { 0: [3], 1: [4], [-1]: [2] }, [-3], [], "#3B82F6"),
  E(8, "O", "Oxygen", "ออกซิเจน", 15.999, 3.44, 0.66, { 0: [2], 1: [3], [-1]: [1] }, [-2], [], "#EF4444"),
  E(9, "F", "Fluorine", "ฟลูออรีน", 18.998, 3.98, 0.57, { 0: [1] }, [-1], [], "#22C55E"),
  E(10, "Ne", "Neon", "นีออน", 20.18, null, 0.58, { 0: [0] }, [], [], "#B3E3F5"),
  E(11, "Na", "Sodium", "โซเดียม", 22.99, 0.93, 1.66, {}, [1], [], "#AB5CF2"),
  E(12, "Mg", "Magnesium", "แมกนีเซียม", 24.305, 1.31, 1.41, {}, [2], [4, 5, 6], "#8AFF00"),
  E(13, "Al", "Aluminium", "อะลูมิเนียม", 26.982, 1.61, 1.21, { 0: [3], [-1]: [4] }, [3], [], "#BFA6A6"),
  E(14, "Si", "Silicon", "ซิลิคอน", 28.085, 1.9, 1.11, { 0: [4], [-2]: [6] }, [], [], "#F0C8A0"),
  E(15, "P", "Phosphorus", "ฟอสฟอรัส", 30.974, 2.19, 1.07, { 0: [3, 5], 1: [4], [-1]: [6] }, [-3], [], "#F97316"),
  E(16, "S", "Sulfur", "กำมะถัน", 32.06, 2.58, 1.05, { 0: [2, 4, 6], 1: [3], [-1]: [1] }, [-2], [], "#EAB308"),
  E(17, "Cl", "Chlorine", "คลอรีน", 35.45, 3.16, 1.02, { 0: [1, 3, 5, 7] }, [-1], [], "#16A34A"),
  E(18, "Ar", "Argon", "อาร์กอน", 39.95, null, 1.06, { 0: [0] }, [], [], "#80D1E3"),
  E(19, "K", "Potassium", "โพแทสเซียม", 39.098, 0.82, 2.03, {}, [1], [], "#8F40D4"),
  E(20, "Ca", "Calcium", "แคลเซียม", 40.078, 1.0, 1.76, {}, [2], [], "#3DFF00"),
  E(26, "Fe", "Iron", "เหล็ก", 55.845, 1.83, 1.32, {}, [2, 3], [4, 5, 6], "#E06633"),
  E(27, "Co", "Cobalt", "โคบอลต์", 58.933, 1.88, 1.26, {}, [2, 3], [4, 5, 6], "#F090A0"),
  E(29, "Cu", "Copper", "ทองแดง", 63.546, 1.9, 1.32, {}, [1, 2], [4, 5, 6], "#C88033"),
  E(30, "Zn", "Zinc", "สังกะสี", 65.38, 1.65, 1.22, {}, [2], [4], "#7D80B0"),
  E(35, "Br", "Bromine", "โบรมีน", 79.904, 2.96, 1.2, { 0: [1, 3, 5] }, [-1], [], "#A62929"),
  E(47, "Ag", "Silver", "เงิน", 107.87, 1.93, 1.45, {}, [1], [2], "#C0C0C0"),
  E(53, "I", "Iodine", "ไอโอดีน", 126.9, 2.66, 1.39, { 0: [1, 3, 5, 7] }, [-1], [], "#940094"),
  E(78, "Pt", "Platinum", "แพลตตินัม", 195.08, 2.28, 1.36, {}, [2, 4], [4, 6], "#D0D0E0"),
  E(79, "Au", "Gold", "ทองคำ", 196.97, 2.54, 1.36, {}, [1, 3], [2, 3, 4], "#FFD123"),
]);

const byZ = new Map(ELEMENTS.map((e) => [e.z, e]));
const bySymbol = new Map(ELEMENTS.map((e) => [e.symbol, e]));
export const elementByZ = (z: number): ElementInfo | undefined => byZ.get(z);
export const elementBySymbol = (symbol: string): ElementInfo | undefined => bySymbol.get(symbol);

/** Metals that form salts by giving electrons away. */
const S_BLOCK = new Set([3, 11, 19, 20]);
/** Metals that act as coordination centres (magnesium does both). */
const COORDINATING = new Set(ELEMENTS.filter((e) => e.coordination.length > 0).map((e) => e.z));
export const isSaltMetal = (z: number): boolean => S_BLOCK.has(z) || z === 12;
export const isCoordinationMetal = (z: number): boolean => COORDINATING.has(z);
export const isMetal = (z: number): boolean => S_BLOCK.has(z) || COORDINATING.has(z);

export interface BondEnthalpy {
  readonly key: string;
  readonly label: string;
  readonly kj: number;
}

/** Average bond dissociation enthalpies, kJ/mol. Keys: lower Z first, then the order ("ar" = 1.5). */
export const BOND_ENTHALPIES: readonly BondEnthalpy[] = freeze([
  { key: "1-1-1", label: "H–H", kj: 436 },
  { key: "1-6-1", label: "C–H", kj: 413 },
  { key: "6-6-1", label: "C–C", kj: 347 },
  { key: "6-6-2", label: "C=C", kj: 614 },
  { key: "6-6-3", label: "C≡C", kj: 839 },
  { key: "6-6-ar", label: "C–C (aromatic)", kj: 518 },
  { key: "6-8-1", label: "C–O", kj: 358 },
  { key: "6-8-2", label: "C=O", kj: 745 },
  { key: "6-8-2-co2", label: "C=O (CO₂)", kj: 799 },
  { key: "6-8-3", label: "C≡O", kj: 1072 },
  { key: "6-7-1", label: "C–N", kj: 305 },
  { key: "6-7-2", label: "C=N", kj: 615 },
  { key: "6-7-3", label: "C≡N", kj: 891 },
  { key: "1-8-1", label: "O–H", kj: 467 },
  { key: "8-8-2", label: "O=O", kj: 498 },
  { key: "8-8-1", label: "O–O", kj: 146 },
  { key: "1-7-1", label: "N–H", kj: 391 },
  { key: "7-7-1", label: "N–N", kj: 160 },
  { key: "7-7-2", label: "N=N", kj: 418 },
  { key: "7-7-3", label: "N≡N", kj: 945 },
  { key: "6-17-1", label: "C–Cl", kj: 339 },
  { key: "1-17-1", label: "H–Cl", kj: 431 },
  { key: "1-16-1", label: "S–H", kj: 347 },
  { key: "8-15-1", label: "P–O", kj: 335 },
  { key: "8-15-2", label: "P=O", kj: 544 },
]);
const enthalpyByKey = new Map(BOND_ENTHALPIES.map((b) => [b.key, b.kj]));
export const enthalpyOf = (key: string): number | undefined => enthalpyByKey.get(key);

/** The 1–9 hotkeys of the studio's element vials; 9 opens the metals. */
export const VIAL_ELEMENTS = freeze(["H", "C", "N", "O", "F", "P", "S", "Cl"] as const);
