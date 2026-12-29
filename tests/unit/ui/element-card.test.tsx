/**
 * Audit round 58: the periodic table's card. In all twelve languages it wrote half-lives as "5.7 kyear" and "652 msec", decay
 * modes in NUBASE's letters ("B-", "2B+"), "CN" over the coordination numbers and "Pauling units (Allen scale)" after a value;
 * an uncertainty of fluorine's mass as "6.000000000000001e-9"; ionic radii and percentages with a decimal point for readers who
 * write a comma. It called "Unknown" what is known not to exist (the electron affinity of nitrogen), showed calculated
 * configurations of the superheavy elements like measured ones, did not say where its values come from, and left the
 * lanthanides and actinides out of their own chart of the period.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ElementDetail } from "@/features/periodic/ElementDetail";
import { decayLabel, decimalsOf } from "@/features/periodic/layout";
import { type Element, ElementSchema } from "@/ipc/api";
import { formatDuration, formatPercent, initI18n, LOCALES } from "@/lib/i18n";
import { useApp } from "@/state/app";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RAW = JSON.parse(readFileSync(join(__dirname, "../../../data/elements.json"), "utf8")) as { elements: unknown[] };
const ELEMENTS = RAW.elements.map((e) => ElementSchema.parse(e));
const element = (symbol: string): Element => ELEMENTS.find((e) => e.symbol === symbol)!;
const CODES = LOCALES.map((l) => l.code);
const COMMA = new Set(["es", "fr", "de", "pt-BR", "ru", "vi", "id"]);
const YEAR = 31556952;

let i18next: Awaited<ReturnType<typeof initI18n>>;
let host: HTMLDivElement;
let root: Root;
beforeAll(async () => {
  i18next = await initI18n();
});
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  await i18next.changeLanguage("en");
});

async function card(symbol: string, lng = "en"): Promise<HTMLElement> {
  await act(async () => { await i18next.changeLanguage(lng); });
  act(() => root.render(
    <ElementDetail element={element(symbol)} onClose={() => {}} tempUnit="K" energyUnit="kJ/mol" onTempUnit={() => {}} onEnergyUnit={() => {}} trendProperty="density" />,
  ));
  return host.querySelector<HTMLElement>("[data-testid=element-detail]")!;
}
/** With plain spaces for the no-break ones that hold a number together. */
const spaced = (text: string) => text.replace(/\s/g, " ");
/** What the card writes in English and in this language differently (French has "minutes" and "Sources" too). */
const english = (lng: string) => {
  const words = (l: string) => [
    ...[5700 * YEAR, 5 * 86400, 5 * 3600, 5 * 60, 5, 0.005].map((s) => formatDuration(s, l).replace(/^[\d.,\s]+/, "")),
    ...["elementStatus.unknown", "elementStatus.predicted", "element.sources", "element.stable", "element.coordinationNumber"].map((key) => i18next.t(key, { lng: l })),
  ];
  const own = words(lng);
  return words("en").filter((word, i) => word !== own[i]);
};
/** The text beside a label. */
const beside = (panel: HTMLElement, key: string) => {
  const label = i18next.t(key);
  return [...panel.querySelectorAll("dt")].find((dt) => dt.textContent === label)!.nextElementSibling!.textContent;
};
/** The rows of a table, by the text of its first heading. */
const rows = (panel: HTMLElement, first: string) =>
  [...panel.querySelectorAll("table")].find((t) => t.querySelector("th")!.textContent === first)!.querySelectorAll("tbody tr");
const cells = (row: globalThis.Element) => [...row.querySelectorAll("td")].map((td) => spaced(td.textContent!));

describe("lengths of time", () => {
  it("are given in the unit that suits them", () => {
    const written: [number, string][] = [
      [5700 * YEAR, "5,700 years"], [4.463e9 * YEAR, "4.463 × 10⁹ years"], [1.36e20 * YEAR, "1.36 × 10²⁰ years"], [999_999 * YEAR, "1,000,000 years"],
      [8.0249 * 86400, "8.025 days"], [109.771 * 60, "1.83 hours"], [98 * 60, "1.633 hours"], [59 * 60, "59 minutes"], [2.5, "2.5 seconds"], [0.0165, "16.5 milliseconds"],
      [1.643e-4, "1.643 × 10⁻⁴ seconds"], [2.94e-7, "2.94 × 10⁻⁷ seconds"], [8.19e-17, "8.19 × 10⁻¹⁷ seconds"],
    ];
    for (const [seconds, text] of written) expect(spaced(formatDuration(seconds, "en"))).toBe(text);
    expect(formatDuration(1.248e9 * YEAR, "en")).toMatch(/^1\.248\u00a0×\u00a010⁹/); // a narrow column breaks it before the unit only
  });

  it("carry the language's own words and decimal mark", () => {
    const words: Record<string, string[]> = {
      en: ["5,700 years", "6.007 hours", "1.248 × 10⁹ years"], th: ["5,700 ปี", "6.007 ชั่วโมง", "1.248 × 10⁹ ปี"],
      "zh-Hans": ["5,700年", "6.007小时", "1.248 × 10⁹年"], ja: ["5,700 年", "6.007 時間", "1.248 × 10⁹ 年"], ko: ["5,700년", "6.007시간", "1.248 × 10⁹년"],
      es: ["5700 años", "6,007 horas", "1,248 × 10⁹ años"], fr: ["5 700 ans", "6,007 heures", "1,248 × 10⁹ ans"], de: ["5.700 Jahre", "6,007 Stunden", "1,248 × 10⁹ Jahre"],
      "pt-BR": ["5.700 anos", "6,007 horas", "1,248 × 10⁹ anos"], ru: ["5 700 лет", "6,007 часа", "1,248 × 10⁹ лет"],
      vi: ["5.700 năm", "6,007 giờ", "1,248 × 10⁹ năm"], id: ["5.700 tahun", "6,007 jam", "1,248 × 10⁹ tahun"],
    };
    expect(Object.keys(words).sort()).toEqual([...CODES].sort());
    for (const [lng, texts] of Object.entries(words)) {
      const got = [5700 * YEAR, 6.0072 * 3600, 1.248e9 * YEAR].map((s) => spaced(formatDuration(s, lng)));
      expect([lng, ...got]).toEqual([lng, ...texts]);
    }
  });
});

describe("decay modes", () => {
  it.each([
    ["B-", "β⁻"], ["B+", "EC/β⁺"], ["2B+", "2EC/2β⁺"], ["2B-", "2β⁻"], ["EC", "EC"], ["e+", "e⁺"], ["A", "α"], ["SF", "SF"], ["p", "p"], ["2n", "2n"],
    ["B-n", "β⁻n"], ["B+p", "β⁺p"], ["B+pA", "β⁺pα"], ["B-A", "β⁻α"], ["EC+B+", "EC+β⁺"], ["14C", "¹⁴C"], ["24Ne", "²⁴Ne"], ["34Si", "³⁴Si"],
  ])("%s is written %s", (mode, label) => {
    expect(decayLabel(mode)).toBe(label);
  });

  it("no two in the data look alike, and none keeps NUBASE's letters", () => {
    const modes = [...new Set(ELEMENTS.flatMap((e) => e.isotopes.flatMap((i) => i.decayModes)))];
    expect(modes.length).toBeGreaterThan(30);
    expect(new Set(modes.map(decayLabel)).size).toBe(modes.length);
    for (const mode of modes) expect(decayLabel(mode)).not.toMatch(/[AB]|[+-](?!β)/);
  });
});

describe("atomic masses", () => {
  it.each([[[173.045, 0.01], 3], [[18.998403162, 5e-9], 9], [[1.008, 0.0002], 4], [[207.2, 1.1], 1], [[294], 0], [[12, 1e-7], 7]])("%j have %d decimals", (values, digits) => {
    expect(decimalsOf(...values)).toBe(digits);
  });

  it("show value and uncertainty with the same decimals, in the language's notation", async () => {
    expect(beside(await card("F"), "element.atomicMass")).toBe("18.998403162 ± 0.000000005u");
    expect(beside(await card("F", "de"), "element.atomicMass")).toBe("18,998403162 ± 0,000000005u");
    expect(beside(await card("Tc"), "element.atomicMass")).toBe("[97]u");
  });
});

describe("the card", () => {
  it("shows every element in every language without an English unit, a raw key or a second language's decimal mark", async () => {
    const shown = ["H", "C", "N", "F", "S", "Br", "As", "Fe", "Ta", "U", "Fr", "Og"];
    const complaints = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const lng of CODES) {
      for (const symbol of shown) {
        const panel = (await card(symbol, lng)).cloneNode(true) as HTMLElement;
        for (const el of panel.querySelectorAll("[lang=en]")) el.remove(); // the sources' names
        const text = panel.textContent!;
        expect(text, `${lng} ${symbol}`).not.toMatch(/[kMGTPEZY]year|\byrs?\b|msec|Pauling u|Allen scale|element\.|note\.|undefined|NaN|\de[-+]\d/);
        if (lng !== "en") for (const word of english(lng)) expect(text, `${lng} ${symbol}`).not.toContain(word);
        const numbers = [...panel.querySelectorAll("td, dd span")].map((el) => el.textContent!).filter((s) => /\d/.test(s) && !s.includes("["));
        if (COMMA.has(lng)) expect(numbers.filter((s) => /\d\.\d{1,2}(?!\d)|\d\.\d{4,}/.test(s)), `${lng} ${symbol}`).toEqual([]);
        else expect(numbers.filter((s) => /\d,\d{1,2}(?!\d)|\d,\d{4,}/.test(s)), `${lng} ${symbol}`).toEqual([]);
      }
    }
    expect(complaints).not.toHaveBeenCalled(); // two rows with one key, for tantalum's two nuclei of mass 180
  }, 20_000); // 2.8 s on its own, twice that beside other suites

  it("explains a value that does not exist instead of calling it unknown", async () => {
    let panel = await card("N");
    expect(beside(panel, "element.electronAffinity")).toBe("—*");
    expect(panel.textContent).toContain("* Electron affinity: The atom does not bind an extra electron: its negative ion is not stable.");
    panel = await card("N", "ja");
    expect(beside(panel, "element.electronAffinity")).toBe("—*");
    expect(panel.textContent).toContain(i18next.t("elements:note.any.electronAffinity"));
    panel = await card("C");
    expect(beside(panel, "element.meltingPoint")).toBe("—*");
    expect(panel.textContent).toContain("* Melting point: Graphite does not melt at 101.325 kPa");
    panel = await card("As");
    expect(beside(panel, "element.heatOfVaporization")).toBe("32.4*kJ/mol");
    expect(panel.textContent).toContain("Heat of sublimation of grey arsenic.");
    // Nobody has measured nor explained einsteinium's boiling point: that one is unknown.
    expect(beside(await card("Es"), "element.boilingPoint")).toBe("Unknown");
    expect(beside(await card("Fe"), "element.meltingPoint")).toBe("1,811.15K");
  });

  it("marks what was calculated", async () => {
    let panel = await card("Rf");
    expect(beside(panel, "element.configuration")).toBe("[Rn] 5f14 6d2 7s2Predicted");
    const energies = i18next.t("element.ionizationEnergies");
    expect([...panel.querySelectorAll("p")].map((p) => p.textContent)).toContain(`${energies} Predicted`);
    panel = await card("Fr");
    expect(beside(panel, "element.crystalStructure")).toMatch(/Predicted$/);
    panel = await card("Fe");
    expect(panel.textContent).not.toContain("Predicted");
  });

  it("lists isotopes with the language's percentages, half-lives and the isomer found in nature", async () => {
    const tantalum = [...rows(await card("Ta"), "A")].map(cells);
    expect(tantalum[0]![0]).toBe("180mTa");
    expect(tantalum[0]!.slice(2)).toEqual(["0.012%", "Stable", "—"]);
    expect(tantalum[1]!.slice(2, 4)).toEqual(["99.988%", "Stable"]);
    const potassium = [...rows(await card("K", "de"), "A")].map(cells);
    expect(potassium[1]).toEqual(["40K", "39,96400", "0,0117 %", "1,248 × 10⁹ Jahre", "β⁻, EC/β⁺"]);
    expect(CODES.map((lng) => spaced(formatPercent(0.9893, lng, 2)))).toEqual(CODES.map((lng) => ({ de: "98,93 %", es: "98,93 %", fr: "98,93 %", ru: "98,93 %" })[lng as string] ?? (COMMA.has(lng) ? "98,93%" : "98.93%")));
  });

  it("writes ionic radii and their headings in the reader's language", async () => {
    const panel = await card("Fe", "de");
    expect(panel.textContent).toContain("Koordinationszahl");
    const radii = [...rows(panel, i18next.t("element.ionCharge"))].map(cells);
    expect(radii.some((r) => r[2] === "64,5 pm")).toBe(true);
    expect(radii.every((r) => !r.join().includes("."))).toBe(true);
  });

  it("writes negative oxidation states and charges with a minus sign", async () => {
    let panel = await card("Cl");
    expect(beside(panel, "element.oxidationStates")).toMatch(/^−1, \+1/);
    expect(cells([...rows(panel, i18next.t("element.ionCharge"))][0]!)[0]).toBe("−1");
    panel = await card("C");
    expect(beside(panel, "element.oxidationStates")).toBe("−4, +2, +4");
  });

  it("draws every element in its own chart of the period", async () => {
    useApp.setState({ elements: ELEMENTS });
    const drawn = async (symbol: string) => {
      const chart = (await card(symbol)).querySelector("figure")!;
      return { symbols: [...chart.querySelectorAll("g text")].map((label) => label.textContent), marked: chart.querySelector("g text.fill-accent")?.textContent };
    };
    const uranium = await drawn("U");
    expect(uranium.marked).toBe("U");
    expect(uranium.symbols).toEqual("Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr".split(" "));
    expect((await drawn("Ce")).symbols).toEqual("La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu".split(" "));
    const osmium = await drawn("Os");
    expect(osmium.marked).toBe("Os");
    expect(osmium.symbols).toEqual("Cs Ba La Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn".split(" "));
    for (const { symbol, period } of ELEMENTS) if (period > 1) expect((await drawn(symbol)).marked, symbol).toBe(symbol);
  });

  it("says where its values come from", async () => {
    const sources = (await card("Fe")).querySelector<HTMLElement>("[data-testid=element-sources]")!;
    const listed = new Map([...sources.querySelectorAll("dd")].map((dd) => [dd.textContent!, dd.previousElementSibling!.textContent!]));
    expect(listed.get("IUPAC/CIAAW 2024")).toBe("Atomic mass");
    expect(listed.get("Ning & Lu 2022; Yan, Lu, Zhang & Ning 2023")).toBe("Electron affinity");
    expect(listed.get("Mann, Meek & Allen 2000")).toMatch(/Allen/);
    expect(listed.get("CRC Handbook of Chemistry and Physics (via mendeleev)")).toMatch(/^Electronegativity.*, Density, Melting point, Boiling point/);
    // Every value on the card has its source here, and says in words of its own language what it is the source of.
    expect([...(await card("Fe", "ja")).querySelectorAll("[data-testid=element-sources] dt")].map((dt) => dt.textContent)[0]).toBe(i18next.t("element.atomicMass"));
    for (const e of ELEMENTS) {
      const values = Object.values(e).filter((v): v is { value: number; source: string | null } => typeof v === "object" && v !== null && "source" in v && "value" in v && typeof v.value === "number");
      expect(values.every((v) => v.source), e.symbol).toBe(true);
    }
  });
});
