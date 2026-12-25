/** The frontier orbitals of a result, over both spins. */
import type { QcOrbitals } from "@/ipc/qc";
import { HARTREE_EV } from "./spectra";

export interface FrontierLevel {
  /** Orbital energy in hartree. */
  energy: number;
  /** Which spin the level belongs to, where each spin has its own orbitals. */
  spin?: "α" | "β";
}

export interface FrontierLevels {
  homo?: FrontierLevel;
  lumo?: FrontierLevel;
  gapEv?: number;
}

/**
 * The highest occupied and the lowest empty level of all: with orbitals for each spin they are often of different spins
 * (a methyl radical gives up an α electron, and takes its next one into a β orbital), and neither spin's own gap is
 * the molecule's.
 */
export function frontierLevels(orbitals: QcOrbitals): FrontierLevels {
  const sets = orbitals.unrestricted ? [{ spin: "α" as const, set: orbitals.alpha }, { spin: "β" as const, set: orbitals.beta }] : [{ spin: undefined, set: orbitals }];
  const out: FrontierLevels = {};
  for (const { spin, set } of sets) {
    const highest = set.homo === null ? undefined : set.energies[set.homo];
    const lowest = set.lumo === null ? undefined : set.energies[set.lumo];
    if (highest !== undefined && (!out.homo || highest > out.homo.energy)) out.homo = { energy: highest, ...(spin && { spin }) };
    if (lowest !== undefined && (!out.lumo || lowest < out.lumo.energy)) out.lumo = { energy: lowest, ...(spin && { spin }) };
  }
  if (out.homo && out.lumo) out.gapEv = (out.lumo.energy - out.homo.energy) * HARTREE_EV;
  return out;
}
