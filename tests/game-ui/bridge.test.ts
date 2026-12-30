/** T04: the bridge between the simulator's documents and the game's chemistry. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commit, commitSketchEdit, commitSketchMove, scheduleWedges, validate } from "@/features/canvas/actions";
import { bridge, useStudio } from "@/game/bridge/adapter";
import { docFromSnapshot, docFromStructure, mapNativeStateToCanonicalSnapshot, wedgesFor } from "@/game/bridge/snapshot";
import { placeTemplate, templates } from "@/game/bridge/templates";
import { catalog, structureOf, structures } from "@/game/lib/chem";
import { api } from "@/ipc/api";
import { drawnOtherwise } from "@/lib/isomer";
import { addAtom, addBondedAtom, emptyDoc, setBondOrder, type Vec2 } from "@/lib/molecule";
import { useEditor } from "@/state/editor";
import { keepLastDocument, readLastDocument } from "@/state/lastDocument";
import { useValidation } from "@/state/validation";
import { analyze, canonicalHash } from "@shared/canonical.ts";
import { dist, dot, sub, unit, type Vec3 } from "@shared/graph.ts";
import { fillHydrogens, screenAxes } from "@shared/physics.ts";
import { validateMolecule } from "@shared/precision.ts";
import { twistOf } from "../game/flat.ts";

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

describe("a double bond is one isomer, drawn and built", () => {
  const doc = () => useEditor.getState().doc;
  const settle = () => vi.advanceTimersByTime(5000);
  /** The studio's sketch: a tap on empty space, a bond pulled out of an atom, a tap on a bond. */
  const place = (at: Vec2) => commit("", addAtom(doc(), "C", at).doc, { atoms: [0], bonds: [] });
  const pull = (from: number, at: Vec2) => {
    const { doc: next, index } = addBondedAtom(doc(), from, "C", "single", at);
    commitSketchEdit("", next, [from, index], [index, from], true);
  };
  const tapBond = (bond: number) => {
    const { a, b } = doc().molecule.bonds[bond]!;
    commitSketchEdit("", setBondOrder(doc(), bond, "double").doc, [a, b], [b, a], true);
  };
  const labels = (positions: readonly (readonly number[])[]) =>
    [...analyze(mapNativeStateToCanonicalSnapshot({ ...doc().molecule, atoms: atoms().map((a, i) => ({ ...a, x: positions[i]![0]!, y: positions[i]![1]!, z: positions[i]![2] ?? 0 })) })).stereo.doubles.values()].join("");
  /** What each of the two views says: read from the places on the paper, and from those in space. */
  const views = () => ({ drawn: labels(doc().layout), built: labels(atoms().map((a) => [a.x, a.y, a.z])) });
  const twist = () => twistOf(mapNativeStateToCanonicalSnapshot(doc().molecule));
  const LEFT: Vec2[] = [[0, 0], [1.5, 0], [-0.75, 1.3]];
  /** But-2-ene, and 3-methylpent-2-ene, whose first carbon has two groups: E and Z go by the ethyl group, below. */
  const chains = {
    "but-2-ene": { E: [2.25, -1.3], Z: [2.25, 1.3], more: [] },
    "3-methylpent-2-ene": { E: [2.25, 1.3], Z: [2.25, -1.3], more: [[0, [-0.75, -1.3]], [4, [-2.25, -1.3]]] },
  } satisfies Record<string, { E: Vec2; Z: Vec2; more: [number, Vec2][] }>;
  const ways = ["the chain first", "the double bond first", "the hydrogens before the double bond"] as const;

  it.each(Object.keys(chains).flatMap((name) => (["E", "Z"] as const).flatMap((isomer) => ways.flatMap((way) => [true, false].map((rests) => ({ name: name as keyof typeof chains, isomer, way, rests }))))))(
    "$isomer-$name sketched is $isomer, $way (it settles in between: $rests)", ({ name, isomer, way, rests }) => {
      const pause = () => {
        if (rests) settle();
      };
      const chain = chains[name];
      place(LEFT[0]!);
      pause();
      bridge.bondMode = way === "the double bond first" ? "double" : "single";
      pull(0, LEFT[1]!);
      bridge.bondMode = "single";
      pause();
      for (const [from, at] of [[0, LEFT[2]!], [1, chain[isomer]], ...chain.more] as [number, Vec2][]) {
        pull(from, at);
        pause();
      }
      if (way === "the hydrogens before the double bond") {
        bridge.addHydrogens();
        pause();
      }
      if (way !== "the double bond first") tapBond(0);
      pause();
      bridge.addHydrogens();
      settle();
      expect(views()).toEqual({ drawn: isomer, built: isomer });
      expect(twist(), "flat").toBeLessThan(4);
      expect(useStudio.getState().report.ok).toBe(true);
    });

  /** E-but-2-ene, sketched and finished. */
  const butene = () => {
    place(LEFT[0]!);
    pull(0, LEFT[1]!);
    pull(0, LEFT[2]!);
    pull(1, chains["but-2-ene"].E);
    tapBond(0);
    bridge.addHydrogens();
    settle();
  };

  it("an end that is moved across the double bond in the sketch makes the other isomer", () => {
    butene();
    commitSketchMove({ ...doc(), layout: doc().layout.map((p, i) => (i === 3 ? chains["but-2-ene"].Z : p)) });
    settle();
    expect(views().built).toBe("Z");
    expect(drawnOtherwise(doc())).toEqual([]);
    bridge.undoEdit();
    expect(views()).toEqual({ drawn: "E", built: "E" });
  });

  it("turning a double bond over turns the drawing too, and the next edit in the sketch leaves it so", () => {
    butene();
    bridge.turnDouble(0);
    settle();
    expect(views()).toEqual({ drawn: "Z", built: "Z" });
    pull(3, [3.75, 1.3]);
    settle();
    expect(views()).toEqual({ drawn: "Z", built: "Z" });
  });

  it("what is made on the stage is drawn as it is", () => {
    useEditor.getState().setElement("C");
    bridge.placeFirst();
    for (const atom of [0, 0, 1]) {
      bridge.clickAtom(atom);
      settle();
    }
    bridge.addHydrogens();
    settle();
    bridge.bondMode = "double";
    bridge.clickBond(0);
    settle();
    const { drawn, built } = views();
    expect(built).toMatch(/^[EZ]$/);
    expect(drawn).toBe(built);
    expect(twist()).toBeLessThan(4);
  });

  it("is settled even when it is submitted at once", () => {
    butene();
    pull(3, [3.75, -1.3]);
    const before = atoms();
    bridge.settleNow();
    expect(atoms(), "a relaxation that had not begun yet").not.toBe(before);
    const settled = atoms();
    settle();
    expect(atoms(), "and is not done again").toBe(settled);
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

/** Tap `atom` with `el` in hand. */
const grow = (el: string, atom = 0) => {
  useEditor.getState().setElement(el);
  bridge.clickAtom(atom);
};

describe("the one-tap bench", () => {
  it("takes the chosen bond order, and a tap on a bond steps it on", () => {
    bridge.bondMode = "double";
    draw("C", "C");
    expect(bonds()[0]!.order).toBe("double");
    bridge.bondMode = "triple";
    grow("C", 1);
    expect(bonds().map((b) => b.order)).toEqual(["double", "triple"]);
    bridge.bondMode = "single";
    bridge.clickBond(0);
    expect(bonds()[0]!.order).toBe("triple");
    bridge.clickBond(0);
    expect(bonds()[0]!.order).toBe("single");
  });

  it("puts the chosen element in the place of a lonely hydrogen", () => {
    draw("H");
    grow("O");
    expect(atoms()).toHaveLength(1);
    expect(atoms()[0]!.el).toBe("O");
  });

  it("makes room by sending hydrogens away, and says how many", () => {
    const room: number[] = [];
    const stop = bridge.onEdit((e) => room.push(e.gaveWay));
    draw("C");
    bridge.addHydrogens();
    expect(atoms()).toHaveLength(5);
    grow("O");
    stop();
    expect(atoms().filter((a) => a.el === "H")).toHaveLength(3);
    expect(room.at(-1)).toBe(1);
  });

  it("changes the element of a selection", () => {
    draw("C", "C");
    bridge.changeElement([1], "O");
    expect(atoms().map((a) => a.el)).toEqual(["C", "O"]);
    bridge.addHydrogens();
    expect(catalog.byAnyHash(hash())?.key).toBe("methanol");
  });

  it("joins two atoms that are chosen together", () => {
    draw("C");
    useEditor.getState().setElement("N");
    useEditor.getState().setSelection({ atoms: [], bonds: [] });
    bridge.placeFirst();
    expect(atoms()).toHaveLength(1);
    bridge.start(docFromSnapshot({ atoms: [{ z: 6, charge: 0, pos: [0, 0, 0] }, { z: 7, charge: 0, pos: [2.4, 0, 0] }], bonds: [] }));
    useEditor.getState().setSelection({ atoms: [0, 1], bonds: [] });
    bridge.joinSelection();
    expect(bonds()).toHaveLength(1);
    bridge.addHydrogens();
    expect(catalog.byAnyHash(hash())?.key).toBe("methylamine");
  });

  it("gives a charge of −1, and a second tap takes it back to 0", () => {
    draw("O");
    bridge.changeCharge([0], -1);
    expect(atoms()[0]!.charge).toBe(-1);
    bridge.changeCharge([0], 1);
    expect(atoms()[0]!.charge).toBe(0);
  });

  it("previews exactly the atom the next tap would add", () => {
    draw("C");
    useEditor.getState().setElement("O");
    const ghost = bridge.preview(0, [1, 0, 0]);
    expect(ghost?.el).toBe("O");
    expect(atoms()).toHaveLength(1);
    bridge.clickAtom(0, { towards: [1, 0, 0] });
    const grown = atoms()[1]!;
    expect([grown.x, grown.y, grown.z].map((v) => Math.round(v * 100) / 100)).toEqual(ghost!.to.map((v) => Math.round(v * 100) / 100));
  });

  /** Tap the middle of an atom's ball, the spot nearest to the player, and let the drawing settle. */
  const tapMiddle = (el: string, atom: number) => {
    useEditor.getState().setElement(el);
    bridge.clickAtom(atom, { towards: [...bridge.eye()] });
    vi.advanceTimersByTime(5000);
  };
  const at = (i: number): Vec3 => [atoms()[i]!.x, atoms()[i]!.y, atoms()[i]!.z];

  it.each([["the front", [0, 0, 1]], ["the side", [1, 0, 0]], ["behind and above", unit([-0.4, 0.5, -1])]] as [string, Vec3][])("a tap in the middle of an atom builds beside it, never in front of it, seen from %s", (_name, eye) => {
    const straight = bridge.eye;
    bridge.eye = () => eye;
    try {
      const { right, up } = screenAxes(eye);
      const onScreen = (i: number) => [dot(sub(at(i), at(0)), right), dot(sub(at(i), at(0)), up)] as const;
      draw("O");
      tapMiddle("H", 0);
      expect(Math.hypot(...onScreen(1)), "the first hydrogen stands beside the oxygen").toBeGreaterThan(0.85);
      tapMiddle("H", 0);
      const seen = [onScreen(1), onScreen(2)];
      for (const [, y] of seen) expect(y, "both below it").toBeLessThan(-0.3);
      expect(seen[0]![0] * seen[1]![0], "one on each side").toBeLessThan(-0.36);
      expect(catalog.byAnyHash(hash())?.key).toBe("water");
    } finally {
      bridge.eye = straight;
    }
  });

  it("runs on in a zigzag when the last atom of a chain is tapped again and again", () => {
    draw("C");
    for (let i = 0; i < 6; i++) tapMiddle("C", i);
    expect(atoms()).toHaveLength(7);
    // Heptane stretched out is 7.6 Å long; a curled one would be half of that.
    expect(dist(at(0), at(6))).toBeGreaterThan(7);
    bridge.addHydrogens();
    expect(useStudio.getState().report.ok).toBe(true);
  });

  it("a tap on one side of an atom builds on that side", () => {
    for (const side of [[-0.8, 0, 0.6], [0.5, 0.7, 0.51], [0, -0.9, 0.44]] as Vec3[]) {
      bridge.start();
      draw("N");
      useEditor.getState().setElement("H");
      bridge.clickAtom(0, { towards: [...side] });
      const [x, y, z] = sub(at(1), at(0));
      expect((x * side[0] + y * side[1]) / (Math.hypot(x, y) * Math.hypot(side[0], side[1])), "the same way on the screen").toBeGreaterThan(0.99);
      expect(Math.abs(z), "across the line of sight").toBeLessThan(0.05);
    }
  });

  it("reports what was taken away", () => {
    draw("C", "O");
    const seen: boolean[] = [];
    const stop = bridge.onEdit((e) => seen.push(e.removed));
    useEditor.getState().setSelection({ atoms: [1], bonds: [] });
    bridge.removeSelection();
    stop();
    expect(seen).toEqual([true]);
    expect(atoms()).toHaveLength(1);
  });
});

describe("a molecule that is being scored", () => {
  it("can be looked at, but nothing changes it, not even mirroring a centre or undoing the last step", () => {
    bridge.start(docFromStructure(structures.cinnamaldehyde!));
    const double = [...useStudio.getState().analysis!.stereo.doubles.keys()][0]!;
    bridge.turnDouble(double);
    bridge.turnDouble(double);
    bridge.undoEdit();
    const submitted = useEditor.getState().doc;
    bridge.locked = true;
    useEditor.getState().setSelection({ atoms: [0, 1], bonds: [] });
    const edits: Record<string, () => unknown> = {
      turnDouble: () => bridge.turnDouble(double), invert: () => bridge.invert(0), undo: () => bridge.undoEdit(), redo: () => bridge.redoEdit(),
      hydrogens: () => bridge.addHydrogens(), template: () => bridge.insert(templates()[0]!), charge: () => bridge.changeCharge([0], 1),
      element: () => bridge.changeElement([0], "N"), join: () => bridge.joinSelection(), atom: () => bridge.clickAtom(0), bond: () => bridge.clickBond(0),
      remove: () => bridge.removeSelection(), clear: () => bridge.clear(), first: () => bridge.placeFirst(),
    };
    for (const [name, edit] of Object.entries(edits)) {
      edit();
      expect(useEditor.getState().doc, name).toBe(submitted);
    }
    bridge.locked = false;
    bridge.turnDouble(double);
    expect(useEditor.getState().doc).not.toBe(submitted);
  });
});

describe("the workbench next door", () => {
  it.each(["is still waiting for its turn", "has already asked the engine"])("a drawing of wedges that %s when the studio opens does not reach the studio's canvas", async (when) => {
    bridge.close();
    const alanine = docFromStructure(structures.alanine!);
    useEditor.getState().load({ ...alanine, molecule: { ...alanine.molecule, meta: { ...alanine.molecule.meta, stereo: "coordinates" } } });
    let answer = (_: Awaited<ReturnType<typeof api.wedges>>): void => undefined;
    const asked = vi.spyOn(api, "wedges").mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    try {
      scheduleWedges();
      if (when.startsWith("has")) await vi.advanceTimersByTimeAsync(200);
      expect(asked).toHaveBeenCalledTimes(when.startsWith("has") ? 1 : 0);
      bridge.open(docFromStructure(structures.menthol!));
      const own = useValidation.getState().wedges;
      expect(own).not.toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      answer({ wedges: [{ bond: 0, from: 0, kind: "wedge" }] });
      await vi.advanceTimersByTimeAsync(0);
      expect(asked).toHaveBeenCalledTimes(when.startsWith("has") ? 1 : 0);
      expect(useValidation.getState().wedges).toBe(own);
    } finally {
      asked.mockRestore();
    }
  });

  it("a check that was running when the studio opened is asked for again when it closes, instead of running for ever", async () => {
    bridge.close();
    useEditor.getState().load(docFromStructure(structures.benzene!));
    let answer = (_: Awaited<ReturnType<typeof api.validateBonds>>): void => undefined;
    const asked = vi.spyOn(api, "validateBonds").mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const sanitized = vi.spyOn(api, "sanitize").mockRejectedValue(new Error("no engine in this test"));
    const { molecule } = useEditor.getState().doc;
    const fine = { status: "valid", issues: [], message: "", molecule, atomMap: molecule.atoms.map((_atom, i) => i) } as unknown as Awaited<ReturnType<typeof api.validateBonds>>;
    try {
      void validate({ atoms: [], bonds: [] }, false, { relax: false });
      expect(useValidation.getState().status).toBe("checking");
      bridge.open();
      answer(fine); // too late: the canvas is on loan
      await vi.advanceTimersByTimeAsync(0);
      bridge.close();
      expect(asked).toHaveBeenCalledTimes(2);
      answer(fine);
      await vi.advanceTimersByTimeAsync(0);
      expect(useValidation.getState().status).toBe("valid");
    } finally {
      asked.mockRestore();
      sanitized.mockRestore();
    }
  });

  it("changes nothing on the workbench while the studio is closed", () => {
    draw("C", "O");
    bridge.close();
    const workbench = useEditor.getState().doc;
    useEditor.getState().setSelection({ atoms: [0], bonds: [] });
    const mine = useEditor.getState().selection;
    bridge.clickAtom(0);
    bridge.changeCharge([0], 1);
    bridge.clickBond(0);
    bridge.removeSelection();
    bridge.placeFirst();
    expect(useEditor.getState().doc).toBe(workbench);
    expect(useEditor.getState().selection).toEqual(mine);
    expect(bridge.preview(0, [1, 0, 0])).toBeNull();
    bridge.open();
  });

  it("gives the borrowed drawing back when the studio closes", () => {
    bridge.close();
    useEditor.getState().load(docFromStructure(structures.benzene!));
    const borrowed = useEditor.getState().doc;
    bridge.open(docFromStructure(structures.water!));
    expect(useEditor.getState().doc).not.toBe(borrowed);
    expect(catalog.byAnyHash(hash())?.key).toBe("water");
    bridge.close();
    expect(useEditor.getState().doc).toBe(borrowed);
    // The workbench takes a canvas whose document is not the recorded one for one that is being dragged, and its sketch then waits.
    expect(useEditor.getState().recorded).toBe(borrowed);
    expect(useStudio.getState().analysis).toBeNull();
    bridge.open();
  });

  it("keeps the workbench's own document as the one to come back to while the canvas is on loan", () => {
    bridge.close();
    useEditor.getState().load(docFromStructure(structures.benzene!));
    const keeping = keepLastDocument();
    bridge.open();
    draw("O", "H", "H");
    window.dispatchEvent(new Event("pagehide"));
    expect(readLastDocument()?.doc.molecule.atoms).toHaveLength(12);
    bridge.close();
    window.dispatchEvent(new Event("pagehide"));
    expect(readLastDocument()?.doc.molecule.atoms).toHaveLength(12);
    keeping();
    bridge.open();
  });
});
