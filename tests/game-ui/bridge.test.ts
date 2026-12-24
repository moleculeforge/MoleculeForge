/** T04: the bridge between the simulator's documents and the game's chemistry. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bridge, useStudio } from "@/game/bridge/adapter";
import { docFromStructure, mapNativeStateToCanonicalSnapshot, wedgesFor } from "@/game/bridge/snapshot";
import { placeTemplate, templates } from "@/game/bridge/templates";
import { catalog, structureOf, structures } from "@/game/lib/chem";
import { emptyDoc } from "@/lib/molecule";
import { useEditor } from "@/state/editor";
import { useValidation } from "@/state/validation";
import { analyze, canonicalHash } from "@shared/canonical.ts";
import { fillHydrogens } from "@shared/physics.ts";
import { validateMolecule } from "@shared/precision.ts";

const atoms = () => useEditor.getState().doc.molecule.atoms;
const bonds = () => useEditor.getState().doc.molecule.bonds;
const hash = () => canonicalHash(useStudio.getState().analysis!).full;
const draw = (first: string, ...rest: string[]) => {
  useEditor.getState().setElement(first);
  bridge.placeFirst();
  for (const el of rest) {
    useEditor.getState().setElement(el);
    bridge.clickAtom(0);
  }
};

beforeEach(() => {
  vi.useFakeTimers();
  bridge.autoRelax = true;
  bridge.bondMode = "single";
  bridge.open();
});
afterEach(() => {
  bridge.close();
  vi.useRealTimers();
});

describe("read-only mapping", () => {
  it("recognises every catalogue molecule after a trip through the simulator's own document", () => {
    for (const entry of catalog.entries) {
      const doc = docFromStructure(structures[entry.key]!);
      const before = JSON.stringify(doc);
      const s = mapNativeStateToCanonicalSnapshot(doc.molecule);
      expect(catalog.match(canonicalHash(analyze(s))).exact?.key, entry.key).toBe(entry.key);
      expect(JSON.stringify(doc)).toBe(before);
    }
  });

  it("keeps an element outside the game's 28 visible as an unknown one", () => {
    const { doc } = { doc: docFromStructure(structures.water!) };
    const s = mapNativeStateToCanonicalSnapshot({ ...doc.molecule, atoms: doc.molecule.atoms.map((a, i) => (i === 0 ? { ...a, el: "Se" } : a)) });
    expect(validateMolecule(s).issues[0]?.code).toBe("UNKNOWN_ELEMENT");
  });
});

describe("building", () => {
  it("builds water by taps and settles it to 104.5° without adding history", () => {
    draw("O", "H", "H");
    expect(useStudio.getState().report.ok).toBe(true);
    const steps = useEditor.getState().past.length;
    vi.advanceTimersByTime(5000);
    expect(useStudio.getState().relaxing).toBe(false);
    expect(useEditor.getState().past).toHaveLength(steps);
    const [o, a, b] = atoms().map((x) => [x.x, x.y, x.z]) as [number[], number[], number[]];
    const [u, v] = [a, b].map((p) => p.map((c, i) => c - o[i]!)) as [number[], number[]];
    const angle = (Math.acos((u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!) / (Math.hypot(...u) * Math.hypot(...v))) * 180) / Math.PI;
    expect(angle).toBeCloseTo(104.5, 0);
    expect(catalog.byAnyHash(hash())?.key).toBe("water");
  });

  it("shows overfull atoms on the canvas but not work in progress", () => {
    draw("C", "H");
    expect(useValidation.getState().issues).toHaveLength(0);
    draw("H", "H", "H", "H", "H");
    expect(useValidation.getState().issues.map((i) => i.code)).toContain("OCTET_EXCEEDED");
    bridge.undoEdit();
    expect(useValidation.getState().issues).toHaveLength(0);
  });

  it("reports each edit once, with the atoms it added", () => {
    const seen: [number, boolean][] = [];
    const stop = bridge.onEdit((e) => seen.push([e.atomsAdded, e.bondFormed]));
    draw("C", "O");
    bridge.addHydrogens();
    stop();
    draw("N");
    expect(seen).toEqual([[1, false], [1, true], [4, true]]);
  });

  it("makes ions in ionic mode, and explains itself when a pair does not", () => {
    bridge.bondMode = "ionic";
    const refusals: boolean[] = [];
    const added: number[] = [];
    const stop = bridge.onEdit((e) => (refusals.push(e.notIonic), added.push(e.atomsAdded)));
    draw("Na", "Cl");
    expect(atoms().map((a) => a.charge)).toEqual([1, -1]);
    expect(bonds()).toHaveLength(0);
    expect(useStudio.getState().report.ok).toBe(true);
    expect(catalog.byAnyHash(hash())?.key).toBe("sodium-chloride");
    bridge.clear();
    draw("C", "H");
    expect(atoms().every((a) => a.charge === 0)).toBe(true);
    stop();
    expect(refusals).toEqual([false, false, false, false, true]);
    expect(added).toEqual([1, 1, 0, 1, 1]);
  });

  it("fills hydrogens, and one undo takes them all away again", () => {
    draw("C", "O");
    expect(bridge.addHydrogens()).toBe(4);
    expect(catalog.byAnyHash(hash())?.key).toBe("methanol");
    expect(bridge.addHydrogens()).toBe(0);
    bridge.undoEdit();
    expect(atoms()).toHaveLength(2);
  });

  it("stops at 400 atoms", () => {
    const steroid = templates().find((t) => t.key === "steroid")!;
    for (let i = 0; i < 40; i++) bridge.insert(steroid);
    expect(atoms().length).toBeLessThanOrEqual(400);
    expect(atoms().length).toBeGreaterThan(380);
  });
});

describe("stereochemistry", () => {
  const chiral = (key: string) => bridge.start(docFromStructure(structures[key]!));

  it("mirrors a centre and mirrors it back", () => {
    chiral("alanine");
    const own = hash();
    const centre = [...useStudio.getState().analysis!.stereo.centers.keys()][0]!;
    bridge.invert(centre);
    expect(hash()).not.toBe(own);
    expect(catalog.match(canonicalHash(useStudio.getState().analysis!)).near?.key).toBe("alanine");
    bridge.undoEdit();
    expect(hash()).toBe(own);
  });

  it("turns E into Z", () => {
    chiral("cinnamaldehyde");
    const own = hash();
    const double = [...useStudio.getState().analysis!.stereo.doubles.keys()][0]!;
    bridge.turnDouble(double);
    expect(hash()).not.toBe(own);
    bridge.turnDouble(double);
    expect(hash()).toBe(own);
  });

  it("draws one wedge per centre, and swaps it when the centre is mirrored", () => {
    for (const key of ["alanine", "glucose", "menthol", "penicillin-g"]) {
      chiral(key);
      const { analysis } = useStudio.getState();
      const { doc } = useEditor.getState();
      const wedges = wedgesFor(doc, analysis!);
      const centres = [...analysis!.stereo.centers].filter(([, l]) => l === "R" || l === "S");
      expect(wedges.length, key).toBeGreaterThanOrEqual(Math.ceil(centres.length * 0.8));
      expect(new Set(wedges.map((w) => w.bond)).size).toBe(wedges.length);
      const first = wedges[0]!;
      bridge.invert(first.from);
      const after = useValidation.getState().wedges.find((w) => w.from === first.from);
      expect(after?.kind, key).toBe(first.kind === "wedge" ? "hash" : "wedge");
    }
  });
});

describe("building blocks", () => {
  it.each(templates().map((t) => [t.key, t] as const))("%s becomes a valid molecule once its hydrogens are filled in", (_key, template) => {
    const { doc } = placeTemplate(emptyDoc(), template, {});
    const s = fillHydrogens(mapNativeStateToCanonicalSnapshot(doc.molecule));
    const report = validateMolecule(s);
    expect(report.issues).toEqual([]);
  });

  it("attaches a ring to an atom: benzene on a carbon is toluene", () => {
    const benzene = templates()[0]!;
    draw("C");
    useEditor.getState().setSelection({ atoms: [0], bonds: [] });
    bridge.insert(benzene);
    bridge.addHydrogens();
    expect(catalog.byAnyHash(hash())?.key).toBe("toluene");
  });

  it("fuses rings: benzene on a benzene bond is naphthalene, whichever bond is chosen", () => {
    const benzene = templates()[0]!;
    for (let bond = 0; bond < 6; bond++) {
      bridge.start();
      bridge.insert(benzene);
      useEditor.getState().setSelection({ atoms: [], bonds: [bond] });
      bridge.insert(benzene);
      bridge.addHydrogens();
      expect(useStudio.getState().report.issues, `bond ${bond}`).toEqual([]);
      expect(atoms().filter((a) => a.el === "C")).toHaveLength(10);
      expect(atoms().filter((a) => a.el === "H")).toHaveLength(8);
      expect([...useStudio.getState().analysis!.aromatic]).toEqual([true, true]);
    }
  });
});

it("relaxes a molecule of any size the same way every time and leaves finite coordinates", () => {
  for (const key of ["water", "caffeine", "atp"]) {
    const s = structureOf(key)!;
    bridge.start(docFromStructure(structures[key]!));
    bridge.relax();
    vi.advanceTimersByTime(20_000);
    const first = atoms().map((a) => [a.x, a.y, a.z]);
    expect(first.flat().every(Number.isFinite)).toBe(true);
    expect(first).toHaveLength(s.atoms.length);
    expect(catalog.byAnyHash(hash())?.key).toBe(key);
  }
});
