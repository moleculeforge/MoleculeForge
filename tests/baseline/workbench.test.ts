/**
 * T03 / T04: the workbench before, during and after the game. The studio borrows the editor through
 * GameSimulationBridge, and nothing the workbench had may be lost or changed by that.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commit } from "@/features/canvas/actions";
import { bridge, useStudio } from "@/game/bridge/adapter";
import { api } from "@/ipc/api";
import { addAtom, addBondedAtom, emptyDoc } from "@/lib/molecule";
import { useEditor } from "@/state/editor";
import { useValidation } from "@/state/validation";

const editorState = () => {
  const { doc, past, future, selection, tool, element, bondOrder, dirty } = useEditor.getState();
  return { doc, past, future, selection, tool, element, bondOrder, dirty };
};
const validationState = () => {
  const { status, issues, implicitH, hybridization, lastLatencyMs, livePhysics, showCarbon, hideCarbonH, wedges, relaxing } = useValidation.getState();
  return { status, issues, implicitH, hybridization, lastLatencyMs, livePhysics, showCarbon, hideCarbonH, wedges, relaxing };
};

function drawEthanol(): void {
  const editor = useEditor.getState();
  editor.load(emptyDoc());
  let { doc } = addAtom(emptyDoc(), "C", [0, 0]);
  editor.execute("atom", doc);
  for (const [from, el] of [[0, "C"], [1, "O"]] as const) {
    ({ doc } = addBondedAtom(doc, from, el));
    editor.execute("bond", doc);
  }
  editor.undo();
  useEditor.setState({ selection: { atoms: [1], bonds: [0] }, tool: "bond", element: "S", bondOrder: "double" });
  useValidation.getState().set({ status: "valid", issues: [], implicitH: [3, 3], hybridization: ["SP3", "SP3"], lastLatencyMs: 12, showCarbon: false, hideCarbonH: true, wedges: [] });
}

describe("workbench and studio share one simulator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(api, "validateBonds").mockRejectedValue(new Error("engine not running in this test"));
    vi.spyOn(api, "sanitize").mockRejectedValue(new Error("engine not running in this test"));
    drawEthanol();
  });
  afterEach(() => {
    bridge.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns the document, the whole history, the selection, the tool and the validation untouched", () => {
    const [editor, validation] = [editorState(), validationState()];
    bridge.open();
    expect(useEditor.getState().doc.molecule.atoms).toHaveLength(0);
    useEditor.getState().setElement("O");
    bridge.placeFirst();
    useEditor.getState().setElement("H");
    bridge.clickAtom(0);
    bridge.clickAtom(0);
    expect(useStudio.getState().report.ok).toBe(true);
    vi.advanceTimersByTime(2000);
    bridge.close();
    expect(editorState()).toEqual(editor);
    expect(editorState().doc).toBe(editor.doc);
    expect(validationState()).toEqual(validation);
    // The history still works from where it was left.
    useEditor.getState().redo();
    expect(useEditor.getState().doc.molecule.atoms.map((a) => a.el)).toEqual(["C", "C", "O"]);
    useEditor.getState().undo();
    useEditor.getState().undo();
    useEditor.getState().undo();
    expect(useEditor.getState().doc.molecule.atoms).toHaveLength(0);
  });

  it("keeps the real workbench when the studio is opened twice, and closing twice is harmless", () => {
    const before = editorState();
    bridge.open();
    bridge.open();
    bridge.close();
    bridge.close();
    expect(editorState()).toEqual(before);
  });

  it("never asks the workbench's engine about the studio's drawing, and always asks about the workbench's", () => {
    bridge.open();
    commit("atom", addAtom(useEditor.getState().doc, "O", [0, 0], [0, 0, 0]).doc, { atoms: [0], bonds: [] });
    expect(api.validateBonds).not.toHaveBeenCalled();
    bridge.close();
    commit("atom", addAtom(useEditor.getState().doc, "O", [9, 0]).doc, { atoms: [2], bonds: [] });
    expect(api.validateBonds).toHaveBeenCalledTimes(1);
  });

  it("repeats a check that was still running when the studio opened", () => {
    commit("atom", addAtom(useEditor.getState().doc, "O", [9, 0]).doc, { atoms: [2], bonds: [] });
    expect(useValidation.getState().status).toBe("checking");
    bridge.open();
    expect(useValidation.getState().status).toBe("idle");
    bridge.close();
    expect(api.validateBonds).toHaveBeenCalledTimes(2);
  });

  it("does nothing at all while the studio is closed", () => {
    const before = editorState();
    bridge.clear();
    bridge.addHydrogens();
    bridge.clickAtom(0);
    bridge.relax();
    bridge.start();
    expect(editorState()).toEqual(before);
    expect(useStudio.getState().open).toBe(false);
  });
});
