/**
 * Audit loop 56: what an exported file can hold. XYZ and PDB have no place for an isotope label, so heavy water saved
 * as either was ordinary water to whatever read it, and the export said nothing. It now says so, in the reader's
 * language, and names the formats that keep the labels.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/ipc/api", () => ({ api: { convert: vi.fn(async () => ({ data: "written\n" })) } }));
vi.mock("@/lib/files", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/files")>()), saveFile: vi.fn(async () => true) }));

import { exportMolecule, NO_ISOTOPE_FORMATS } from "@/features/canvas/io";
import type { Molecule } from "@/ipc/schema";
import { initI18n } from "@/lib/i18n";
import { emptyDoc } from "@/lib/molecule";
import { useApp } from "@/state/app";
import { useEditor } from "@/state/editor";

let i18next: Awaited<ReturnType<typeof initI18n>>;
beforeAll(async () => {
  i18next = await initI18n();
});
beforeEach(async () => {
  await i18next.changeLanguage("en");
  useApp.setState({ toasts: [] });
});

function open(isotopes: (number | null)[]): void {
  const molecule: Molecule = {
    ...emptyDoc().molecule,
    name: "heavy water",
    atoms: [
      { i: 0, el: "O", x: 0, y: 0, z: 0.1173, charge: 0, isotope: isotopes[0] ?? null, hCount: null },
      { i: 1, el: "H", x: 0, y: 0.7572, z: -0.4692, charge: 0, isotope: isotopes[1] ?? null, hCount: null },
      { i: 2, el: "H", x: 0, y: -0.7572, z: -0.4692, charge: 0, isotope: isotopes[2] ?? null, hCount: null },
    ],
    bonds: [{ a: 0, b: 1, order: "single", stereo: "none" }, { a: 0, b: 2, order: "single", stereo: "none" }],
  };
  useEditor.getState().load({ ...emptyDoc(), molecule });
}

const toasts = () => useApp.getState().toasts;

describe("exporting a molecule with isotope labels", () => {
  it.each(["xyz", "pdb"] as const)("says that %s leaves the labels out", async (format) => {
    open([null, 2, 2]);
    await exportMolecule(format);
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatchObject({ tone: "warning", title: `Saved heavy_water.${format}` });
    expect(toasts()[0]!.body).toBe(`${format.toUpperCase()} files cannot hold isotope labels: in this file every atom is its element's most abundant isotope. MOL, SDF, SMILES and InChI keep the labels.`);
  });

  it.each(["mol", "sdf", "smiles", "inchi"] as const)("keeps them in %s, and says nothing more", async (format) => {
    open([null, 2, 2]);
    await exportMolecule(format);
    expect(toasts()).toEqual([expect.objectContaining({ tone: "success" })]);
    expect(toasts()[0]!.body).toBeUndefined();
  });

  it("says nothing more for a molecule without labels", async () => {
    open([null, null, null]);
    await exportMolecule("xyz");
    expect(toasts()).toEqual([expect.objectContaining({ tone: "success" })]);
  });

  it("says it in the reader's language", async () => {
    await i18next.changeLanguage("th");
    open([13, null, null]);
    await exportMolecule("pdb");
    expect(toasts()[0]!.body).toBe("ไฟล์ PDB เก็บการระบุไอโซโทปไม่ได้ ทุกอะตอมในไฟล์นี้จึงเป็นไอโซโทปที่มีมากที่สุดของธาตุนั้น ไฟล์ MOL, SDF, SMILES และ InChI เก็บการระบุไว้ได้");
  });

  it("names exactly the formats without a place for the label", () => {
    expect([...NO_ISOTOPE_FORMATS].sort()).toEqual(["pdb", "xyz"]);
  });
});
