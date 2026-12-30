/** The first thirty seconds: Orbit shows how water is made, one step at a time, without a wall of text. */
import { useEffect, useState } from "react";
import { useEditor } from "@/state/editor";
import { audio } from "../state/audio";
import { useGame } from "../state/game";
import type { Phase } from "./flow";

export type GuideStep = "place" | "pickH" | "first" | "second" | "synthesize" | "pull";

/** Where the player is on the way to H–O–H. It follows the drawing, so doing things in another order never breaks it. */
export function guideStep(phase: Phase, atoms: readonly { el: string }[], bonds: number, holding: string | null): GuideStep | null {
  if (phase === "calc") return "pull";
  if (phase !== "draw") return null;
  const count = (el: string) => atoms.filter((a) => a.el === el).length;
  if (count("O") === 0) return "place";
  if (count("H") >= 2 && bonds >= 2) return "synthesize";
  if (holding !== "H") return "pickH";
  return count("H") === 0 ? "first" : "second";
}

export function useGuide(phase: Phase): { step: GuideStep | null; beckon: string | null; skip: () => void } {
  const introDone = useGame((s) => s.introDone);
  const challenge = useGame((s) => s.challenge);
  const [skipped, setSkipped] = useState(false);
  // The guide stays to the end of the molecule it began with, although the score already marks the intro as done.
  const [began] = useState(() => !introDone && challenge?.target === "water");
  const atoms = useEditor((s) => s.doc.molecule.atoms);
  const bonds = useEditor((s) => s.doc.molecule.bonds.length);
  const tool = useEditor((s) => s.tool);
  const element = useEditor((s) => s.element);
  const step = began && !skipped ? guideStep(phase, atoms, bonds, tool === "atom" ? element : null) : null;
  useEffect(() => {
    if (began) useEditor.getState().setElement("O");
  }, [began]);
  useEffect(() => {
    if (step && step !== "place") audio.play({ kind: "hint" });
  }, [step]);
  const beckon = step === "pickH" ? "vial-H" : step === "synthesize" ? "synthesize" : step === "place" || step === "first" || step === "second" ? "stage" : null;
  return { step, beckon, skip: () => setSkipped(true) };
}
