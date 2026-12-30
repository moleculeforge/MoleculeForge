/**
 * What is in the player's hand. Everything on the bench works the same way: with atoms or bonds
 * selected it changes them, otherwise it decides what the next tap does.
 */
import { useMemo, useState } from "react";
import { useEditor } from "@/state/editor";
import { ELEMENTS, isMetal, VIAL_ELEMENTS } from "@shared/chemistryConstants.ts";
import { BOND_MODES, type BondMode, bridge } from "../bridge/adapter";
import { audio } from "../state/audio";

export const METALS = ELEMENTS.filter((e) => isMetal(e.z)).map((e) => e.symbol);
export const nextMetal = (metal: string): string => METALS[(METALS.indexOf(metal) + 1) % METALS.length]!;

export interface Tools {
  readonly mode: BondMode;
  readonly metal: string;
  readonly step: 1 | -1;
  readonly pick: (symbol: string) => void;
  /** Number keys: 1–8 are the non-metals, 9 is a metal, and again the next one. */
  readonly pickSlot: (slot: number) => void;
  readonly setMode: (mode: BondMode) => void;
  readonly nextMode: () => void;
  readonly charge: (step: 1 | -1) => void;
}

const chosen = () => {
  const { tool, selection } = useEditor.getState();
  return tool === "select" ? selection : { atoms: [], bonds: [] };
};

/** `onChooseAtom` is called when a charge needs an atom to go to. */
export function useTools(onChooseAtom: (step: 1 | -1) => void): Tools {
  const [mode, putMode] = useState<BondMode>(bridge.bondMode);
  const [metal, setMetal] = useState("Na");
  const [step, setStep] = useState<1 | -1>(1);
  return useMemo(() => {
    const pick = (symbol: string) => {
      if (METALS.includes(symbol)) setMetal(symbol);
      const { atoms } = chosen();
      if (atoms.length > 0) bridge.changeElement(atoms, symbol);
      else {
        useEditor.getState().setElement(symbol);
        audio.play({ kind: "pick" });
      }
    };
    const setMode = (next: BondMode) => {
      putMode(next);
      bridge.bondMode = next;
      const { atoms, bonds } = chosen();
      if (atoms.length + bonds.length === 0 || !bridge.joinSelection()) audio.play({ kind: "pick" });
    };
    return {
      mode, metal, step, pick, setMode,
      pickSlot: (slot) => {
        const element = VIAL_ELEMENTS[slot - 1];
        if (element) pick(element);
        else if (slot === 9) pick(useEditor.getState().tool === "atom" && useEditor.getState().element === metal ? nextMetal(metal) : metal);
      },
      nextMode: () => setMode(BOND_MODES[(BOND_MODES.indexOf(mode) + 1) % BOND_MODES.length]!),
      charge: (next) => {
        setStep(next);
        bridge.chargeStep = next;
        const { atoms } = chosen();
        if (atoms.length > 0) return bridge.changeCharge(atoms, next);
        useEditor.getState().setTool("charge");
        audio.play({ kind: "pick" });
        onChooseAtom(next);
      },
    };
  }, [mode, metal, step, onChooseAtom]);
}
