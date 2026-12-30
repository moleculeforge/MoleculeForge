/** Context help: F1, the command palette and help buttons open the manual at the topic on screen. */
import type { DocId } from "./content";
import { useApp, type View } from "@/state/app";

/** The user guide's section for each screen. */
const HELP: Record<Exclude<View, "manual" | "play">, string> = {
  build: "building-in-3d-build",
  elements: "elements",
  library: "library",
  simulate: "simulate",
  quantum: "quantum-chemistry-quantum",
};

/** Opens the manual at the guide's section on the screen in front of the user (F1). */
export function openHelp(): void {
  const { view, openManual } = useApp.getState();
  if (view !== "manual" && view !== "play") openManual("guide", HELP[view]);
}

/** Opens the manual at a document and heading (help buttons). */
export function openManualAt(doc: DocId, anchor?: string): void {
  useApp.getState().openManual(doc, anchor);
}
