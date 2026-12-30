import { describe, expect, it } from "vitest";
import { RpcError } from "@/ipc/client";

// How both engines report a failure (compute/mfcompute/qc/engine.py failure() and the other raise
// sites, the Lite engine's RpcFailure): an English message, and in the data the error's code with
// the parameters its message uses.
const failed = (message: string, data?: unknown) => new RpcError(-32001, message, data);

async function setup() {
  const { initI18n, LOCALES } = await import("@/lib/i18n");
  const i18n = await initI18n();
  const { errorText, formatName } = await import("@/lib/errors");
  return { i18n, LOCALES, errorText, formatName };
}

describe("engine errors", () => {
  it("are shown in the reader's language, with local number formats and plurals", async () => {
    const { i18n, errorText } = await setup();
    // Atom numbers are labels, never grouped; the distance is rounded the reader's way.
    const overlap = failed("atoms 3 and 1234 are only 0.1234 Å apart", {
      code: "QC_ATOMS_OVERLAP", engine: "pyscf", category: "input", first: 3, second: 1234, distance: 0.1234,
    });
    for (const [lng, text] of [
      ["en", "Atoms 3 and 1234 are only 0.12 Å apart."],
      ["fr", "Les atomes 3 et 1234 ne sont qu'à 0,12 Å l'un de l'autre."],
      ["ru", "Атомы 3 и 1234 находятся всего в 0,12 Å друг от друга."],
      ["ja", "原子3と原子1234の距離が0.12 Åしかありません。"],
      ["th", "อะตอม 3 และ 1234 อยู่ห่างกันเพียง 0.12 Å"],
    ] as const) {
      await i18n.changeLanguage(lng);
      expect([lng, errorText(overlap)]).toEqual([lng, text]);
    }

    const electrons = (n: number) =>
      errorText(failed("charge -1 and multiplicity 2 do not fit this molecule", { code: "QC_CHARGE_MULTIPLICITY", charge: -1, multiplicity: 2, electrons: n }));
    await i18n.changeLanguage("en");
    expect([electrons(1), electrons(9)]).toEqual([
      "Charge -1 and multiplicity 2 do not fit this molecule (1 electron).",
      "Charge -1 and multiplicity 2 do not fit this molecule (9 electrons).",
    ]);
    await i18n.changeLanguage("ru");
    expect([21, 3, 9].map((n) => electrons(n).slice(electrons(n).indexOf("(")))).toEqual(["(21 электрон).", "(3 электрона).", "(9 электронов)."]);

    const tooMany = failed("The file has more than 10,000 molecules; split it into smaller files", { code: "TOO_MANY_RECORDS", format: "json", limit: 10_000 });
    await i18n.changeLanguage("fr");
    expect(errorText(tooMany)).toBe("Le fichier contient plus de 10 000 molécules. Divisez-le en fichiers plus petits.");
    await i18n.changeLanguage("de");
    expect(errorText(tooMany)).toBe("Die Datei enthält mehr als 10.000 Moleküle. Teilen Sie sie in kleinere Dateien auf.");
    await i18n.changeLanguage("en");
  });

  it("name file formats the way people write them", async () => {
    const { i18n, errorText, formatName } = await setup();
    expect(["smiles", "INCHI", "Json", "molfile", "sdf", "mol2", "pdb"].map(formatName)).toEqual(["SMILES", "InChI", "JSON", "Molfile", "SDF", "MOL2", "PDB"]);
    await i18n.changeLanguage("en");
    expect(errorText(failed("Unsupported input format inchi", { code: "UNSUPPORTED_FORMAT", format: "inchi" }))).toBe("The InChI format is not supported.");
    await i18n.changeLanguage("de");
    expect(errorText(failed("Could not parse smiles", { code: "PARSE_FAILED", format: "smiles" }))).toBe("Aus den SMILES-Daten konnte kein Molekül gelesen werden.");
    await i18n.changeLanguage("en");
  });

  it("keep the web edition's desktop-only notices", async () => {
    const { i18n, errorText } = await setup();
    await i18n.changeLanguage("en");
    expect(errorText(failed("Opening INCHI files needs the MoleculeForge desktop app", { code: "DESKTOP_ONLY", feature: "formats", format: "inchi" }))).toBe(
      "Opening InChI files needs the MoleculeForge desktop app. The trial opens SDF, MOL and SMILES.",
    );
    expect(errorText(failed("Teleporting runs in the MoleculeForge desktop app", { code: "DESKTOP_ONLY", feature: "teleport" }))).toBe(
      "This needs the MoleculeForge desktop app.",
    );
    await i18n.changeLanguage("fr");
    expect(errorText(failed("Molecular dynamics runs in the MoleculeForge desktop app", { code: "DESKTOP_ONLY", engine: "openmm", feature: "md" }))).toBe(
      "La dynamique moléculaire s'exécute dans l'application de bureau MoleculeForge.",
    );
    await i18n.changeLanguage("en");
  });

  it("give a message only the error's own parameters, and show their text as it is", async () => {
    const { i18n, errorText } = await setup();
    await i18n.changeLanguage("fr");
    // Text from a file goes into the message literally: no placeholders, nesting or markup is expanded.
    const detail = "atoms.0.element: {position} $t(error.code.QC_TIMEOUT) {{position}} <b>Field required</b>";
    const data = {
      code: "IMPORT_INVALID_MOLECULE",
      position: 2,
      detail,
      // Names i18next reads as options are not passed on, so an engine cannot change the language,
      // namespace, plural or fallback of its own message...
      lng: "ja", lngs: ["ja"], fallbackLng: "ja", ns: "issues", defaultValue: "injected", context: "male", count: 5, ordinal: true,
      returnObjects: true, returnDetails: true, joinArrays: "+", keySeparator: ">", nsSeparator: "|", postProcess: "sprintf",
      interpolation: { escapeValue: true, prefix: "<" }, replace: { position: 9 }, skipInterpolation: true,
      // ...and neither are names no message uses, nor values that are not text or numbers.
      "bad-name": "x", _private: "x", nested: { position: 9 },
    };
    expect(errorText(failed(`Molecule 2 in the file is not valid: ${detail}`, data))).toBe(`La molécule 2 du fichier n'est pas valide : ${detail}`);
    // An own "__proto__" key (as JSON.parse makes one) is just another name no message uses.
    const parsed = JSON.parse('{"code": "IMPORT_INVALID_MOLECULE", "position": 4, "detail": "bad", "__proto__": {"position": 9}, "constructor": "x"}') as unknown;
    expect(errorText(failed("Molecule 4 in the file is not valid: bad", parsed))).toBe("La molécule 4 du fichier n'est pas valide : bad");
    expect(({} as Record<string, unknown>).position).toBeUndefined();
    await i18n.changeLanguage("en");
  });

  it("say in the reader's language that the engine failed, with its English after it, when there is no message to make", async () => {
    const { i18n, errorText } = await setup();
    await i18n.changeLanguage("de");
    const english = "atoms 1 and 2 are only 0.05 Å apart";
    const shown = `Die Rechen-Engine hat einen Fehler gemeldet (${english})`;
    for (const data of [
      // a parameter the message needs is missing, or is not a finite number or text
      { code: "QC_ATOMS_OVERLAP", first: 1, second: 2 },
      { code: "QC_ATOMS_OVERLAP", first: 1, second: 2, distance: Number.NaN },
      { code: "QC_ATOMS_OVERLAP", first: 1, second: 2, distance: Number.POSITIVE_INFINITY },
      { code: "QC_ATOMS_OVERLAP", first: 1, second: 2, distance: [0.05] },
      { code: "QC_ATOMS_OVERLAP", first: 1, second: 2, distance: { value: 0.05 } },
      { code: "QC_ATOMS_OVERLAP", first: 1, second: 2, distance: true },
      // a code from a newer engine, or something that is not a code
      { code: "QC_FROM_A_NEWER_ENGINE", first: 1 },
      { code: "qc_atoms_overlap", first: 1, second: 2, distance: 0.05 },
      { code: "error.code.QC_TIMEOUT" },
      { code: `QC_${"A".repeat(62)}` },
      { code: 42 },
      { code: null },
      {},
      // data that is not an object
      ["QC_TIMEOUT"],
      "QC_TIMEOUT",
      null,
      undefined,
    ]) {
      expect([data, errorText(failed(english, data))]).toEqual([data, shown]);
    }
    // Anything that is not the engine's error is an unexpected one, with its own text after it.
    expect(errorText(new Error("disk full"))).toBe("Ein unerwarteter Fehler ist aufgetreten (disk full)");
    expect(errorText("plain text")).toBe("Ein unerwarteter Fehler ist aufgetreten (plain text)");
    await i18n.changeLanguage("en");
  });

  it("have a message that formats in every language", async () => {
    const { i18n, LOCALES, errorText } = await setup();
    const english = (i18n.getResourceBundle("en", "common") as { error: { code: Record<string, string> } }).error.code;
    const codes = Object.entries(english);
    expect(codes.length).toBeGreaterThan(60);
    const fallback = "the engine's English";
    for (const { code: lng } of LOCALES) {
      await i18n.changeLanguage(lng);
      for (const [code, template] of codes) {
        // Each parameter as its English message formats it: a number where it is typed, otherwise text.
        const data: Record<string, unknown> = { code };
        for (const [, name, type] of template.matchAll(/\{(\w+)(?:,\s*(\w+))?/g)) data[name as string] = type ? 7 : "x";
        const text = errorText(failed(fallback, data));
        expect([lng, code, text === fallback || /[{}]/.test(text)]).toEqual([lng, code, false]);
      }
    }
    await i18n.changeLanguage("en");
  });
});
