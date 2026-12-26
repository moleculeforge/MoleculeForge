/**
 * Audit loop 57: what the charts draw, against the numbers behind them. A profile in hartree had marks that all read
 * "0"; IR and Raman spectra stopped at 4000 cm⁻¹ and UV-Vis ones at 80 and 1000 nm; a line narrower than the curve's
 * points lost its height; degenerate orbitals were drawn over each other, with the wrong electrons in them; and of a
 * radical only the α orbitals counted.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { frontierLevels } from "@/features/quantum/frontier";
import { aroundLines, curveGrid, EV_CM, type Line, stateLines, unitLorentzian, uvVisCurve, vibrationalRange } from "@/features/quantum/spectra";
import { SpectrumPlot } from "@/features/quantum/SpectrumPlot";
import { DEFAULT_ISO, ISO_RANGE } from "@/features/quantum/surfaces";
import { LineChart, OrbitalLevels, type Series } from "@/features/simulate/charts";
import { IrSpectrum } from "@/features/simulate/IrSpectrum";
import type { QcOrbitals } from "@/ipc/qc";
import { formatNumber, initI18n } from "@/lib/i18n";
import { axisTicks, labelWidth, spreadLabels, tickLabels } from "@/lib/plot";

let i18next: Awaited<ReturnType<typeof initI18n>>;
beforeAll(async () => {
  i18next = await initI18n();
});
beforeEach(async () => {
  await i18next.changeLanguage("en");
});

function drawn(chart: ReactElement): Element {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(chart);
  return host;
}
const number = (el: Element, name: string) => Number(el.getAttribute(name));
/** The labels beside the vertical axis, from the bottom up. */
const marks = (chart: Element, anchor: "end" | "middle") =>
  [...chart.querySelectorAll(`text[text-anchor=${anchor}].font-mono`)].map((el) => ({ text: el.textContent!, x: number(el, "x"), y: number(el, "y") }));

describe("axes", () => {
  it.each([
    [0, 1, 5, [0, 0.2, 0.4, 0.6, 0.8, 1], 1],
    [0, 4000, 7, [0, 1000, 2000, 3000, 4000], 0],
    [-1, 1, 4, [-1, -0.5, 0, 0.5, 1], 1],
    [0, 10, 4, [0, 2.5, 5, 7.5, 10], 1],
    [0.3, 0.9, 5, [0.4, 0.6, 0.8], 1],
  ])("from %d to %d is marked at round values", (min, max, count, values, digits) => {
    expect(axisTicks(min, max, count)).toEqual({ values, digits });
  });

  it("never writes two marks alike, whatever the range, and never one outside it", () => {
    for (const span of [3e-6, 4.7e-5, 0.0012, 0.03, 0.8, 1, 7.3, 99, 1234, 5.5e5]) {
      for (const from of [0, -76.42152, 12.5, -3 * span, -0.4 * span]) {
        const axis = axisTicks(from, from + span);
        const labels = tickLabels(axis, "en");
        expect(axis.values.length, `${from} + ${span}`).toBeGreaterThanOrEqual(2);
        expect(axis.values.length).toBeLessThanOrEqual(7);
        expect(new Set(labels).size, labels.join(" ")).toBe(labels.length);
        for (const [i, v] of axis.values.entries()) {
          expect(v).toBeGreaterThanOrEqual(from - 1e-5 * span);
          expect(v).toBeLessThanOrEqual(from + span + 1e-5 * span);
          expect(Object.is(v, -0)).toBe(false);
          expect(Math.abs(Number(labels[i]!.replaceAll(",", "")) - v)).toBeLessThanOrEqual(1e-6 * Math.max(span, 1e-3));
        }
      }
    }
  });

  it("counts steps in whole numbers", () => {
    expect(axisTicks(0, 3, 5, true)).toEqual({ values: [0, 1, 2, 3], digits: 0 });
    expect(axisTicks(1, 2, 5, true)).toEqual({ values: [1, 2], digits: 0 });
    expect(axisTicks(0, 12, 5, true).values).toEqual([0, 5, 10]);
    expect(axisTicks(0, 130, 5, true).values).toEqual([0, 50, 100]);
  });

  it("writes marks in the reader's language, all with the same decimals", () => {
    expect(tickLabels({ values: [0, 0.5, 1], digits: 1 }, "de")).toEqual(["0,0", "0,5", "1,0"]);
    expect(tickLabels({ values: [-0.00002, 0, 0.00002], digits: 5 }, "en")).toEqual(["-0.00002", "0.00000", "0.00002"]);
  });

  it("moves labels apart just enough to be read, in their order", () => {
    expect(spreadLabels([10, 40, 80], 12, 200)).toEqual([10, 40, 80]);
    expect(spreadLabels([10, 11, 50], 12, 200)).toEqual([10, 22, 50]);
    expect(spreadLabels([190, 195, 199], 12, 200)).toEqual([176, 188, 200]);
    expect(spreadLabels([], 12, 200)).toEqual([]);
  });
});

describe("line charts", () => {
  const chart = (points: [number, number][], more: Partial<Parameters<typeof LineChart>[0]> = {}) =>
    drawn(<LineChart series={[{ name: "a", points, tone: "accent" } satisfies Series]} xLabel="Step" yLabel="Energy" {...more} />);

  it("a profile in hartree has marks that differ, clear of the axis' name", () => {
    const svg = chart([[0, -76.421528], [1, -76.421511], [2, -76.421502]]);
    const labels = marks(svg, "end");
    expect(new Set(labels.map((l) => l.text)).size).toBe(labels.length);
    expect(labels.length).toBeGreaterThanOrEqual(3);
    for (const { text, x } of labels) expect(x - labelWidth(text, 10)).toBeGreaterThanOrEqual(19); // the name stands at 12 ± 5
    const path = svg.querySelector("path")!.getAttribute("d")!;
    expect(Number(/^M([\d.]+)/.exec(path)![1])).toBeGreaterThan(labels[0]!.x);
  });

  it("puts each point where the axes say", () => {
    const svg = chart([[0, 0], [2, 10], [4, 5]], { points: true, selected: 1 });
    const across = marks(svg, "middle");
    const up = marks(svg, "end");
    const at = (all: { text: string; x: number; y: number }[], text: string) => all.find((m) => m.text === text)!;
    const [, second] = svg.querySelectorAll("circle");
    expect(number(second!, "cx")).toBeCloseTo(at(across, "2").x, 6);
    expect(number(second!, "cy")).toBeCloseTo(at(up, "10.0").y, 6);
    expect([...svg.querySelectorAll("circle")].map((c) => number(c, "r"))).toEqual([2, 4, 2]);
  });

  it("marks whole steps only, and one point nowhere in particular", () => {
    expect(marks(chart([[0, 1], [1, 2], [2, 3]], { wholeX: true }), "middle").map((m) => m.text)).toEqual(["0", "1", "2"]);
    expect(marks(chart([[3, 1]]), "middle")).toEqual([]);
    expect(drawn(<LineChart series={[]} xLabel="" yLabel="" />).innerHTML).toBe("");
  });
});

describe("spectra", () => {
  it("shows 0 to 4000 cm⁻¹, and on to the highest band beyond", () => {
    expect(vibrationalRange([], 10)).toEqual([0, 4000]);
    expect(vibrationalRange([1650, 3750], 10)).toEqual([0, 4000]);
    expect(vibrationalRange([4465], 10)).toEqual([0, 5000]); // HF by Hartree–Fock, with its foot
    expect(vibrationalRange([4401], 10)).toEqual([0, 4500]);
  });

  it("a line keeps its height however narrow it is beside the curve's points", () => {
    const centre = 1234.567;
    for (const width of [0.05, 1, 20]) {
      const x = curveGrid(0, 4000, aroundLines([centre], width));
      expect(Math.max(...x.map((v) => unitLorentzian(v, centre, width)))).toBeCloseTo(1, 12);
      expect(x).toEqual([...new Set(x)].sort((a, b) => a - b));
      expect([x[0], x.at(-1)]).toEqual([0, 4000]);
    }
    expect(curveGrid(0, 10, [-5, 5.5, 20], 3)).toEqual([0, 5, 5.5, 10]);
  });

  it("a UV-Vis curve covers every state, far below 80 nm and beyond 1000 nm too", () => {
    const states = stateLines([{ energyEv: 1.0, oscillator: 0.1 }, { energyEv: 25, oscillator: 0.4 }]);
    const nm = uvVisCurve(states, 0.1, "nm");
    expect(nm.x[0]).toBeLessThan(1e7 / (25 * EV_CM));
    expect(nm.x.at(-1)).toBeGreaterThan(1e7 / EV_CM);
    const ev = uvVisCurve(states, 0.1, "ev");
    // The same bands on both axes: each as high as its state alone makes it.
    for (const { x: centre, y: f } of states) {
      const height = (1.3062974e8 * f) / (0.1 * EV_CM);
      for (const { x, y, place } of [{ ...nm, place: 1e7 / centre }, { ...ev, place: centre / EV_CM }]) {
        const nearest = x.reduce((best, v, i) => (Math.abs(v - place) < Math.abs(x[best]! - place) ? i : best), 0);
        expect(y[nearest]! / height).toBeCloseTo(1, 6);
      }
    }
    expect(uvVisCurve(stateLines([{ energyEv: 8, oscillator: 1 }]), 0.4, "nm").x.at(-1)).toBeCloseTo(280, 6);
    expect(uvVisCurve([], 0.4, "nm")).toEqual({ x: [], y: [] });
  });

  const sticks: Line[] = [{ x: 1000, y: 5, index: 3 }, { x: 3000, y: 20, index: 7 }];
  const plot = (more: Partial<Parameters<typeof SpectrumPlot>[0]> = {}) =>
    drawn(<SpectrumPlot x={[0, 1000, 3000, 4000]} y={[0, 50, 100, 0]} sticks={sticks} xLabel="cm⁻¹" yLabel="ε" stickTitle={(l) => `line ${l.index}`} {...more} />);
  const heights = (svg: Element) => [...svg.querySelectorAll("line")].filter((l) => l.querySelector("title")).map((l) => number(l, "y1") - number(l, "y2"));

  it("draws the tallest line as high as the curve, or each to the axis where it has the axis' unit", () => {
    const [low, high] = heights(plot()) as [number, number];
    expect(low / high).toBeCloseTo(5 / 20, 6);
    const [five, twenty] = heights(plot({ sticksOnAxis: true })) as [number, number];
    expect(five / high).toBeCloseTo(5 / 100, 6);
    expect(twenty / high).toBeCloseTo(20 / 100, 6);
    expect([...plot().querySelectorAll("title")].map((el) => el.textContent)).toEqual(["line 3", "line 7"]);
  });

  it("draws wavenumbers falling to the right", () => {
    const x = (svg: Element) => [...svg.querySelectorAll("line")].filter((l) => l.querySelector("title")).map((l) => number(l, "x1"));
    const [a, b] = x(plot()) as [number, number];
    const [c, d] = x(plot({ invertX: true })) as [number, number];
    expect(a).toBeLessThan(b);
    expect(c).toBeGreaterThan(d);
  });

  it("Simulate's IR spectrum leaves out what only moves or turns the molecule, and tells each band", async () => {
    await i18next.changeLanguage("de");
    const svg = drawn(<IrSpectrum frequencies={[-3, 0.4, 7, 1595.1, 3657.05, 4161.2]} intensities={[1, 1, 1, 53.6, 1.7, 0.1]} />);
    expect([...svg.querySelectorAll("title")].map((el) => el.textContent)).toEqual(["1.595,1 cm⁻¹ · 53,60 km/mol", "3.657,1 cm⁻¹ · 1,70 km/mol", "4.161,2 cm⁻¹ · 0,10 km/mol"]);
    const axis = marks(svg, "middle").map((m) => Number(m.text.replace(".", "")));
    expect(Math.max(...axis)).toBeGreaterThanOrEqual(4000);
  });
});

/** The energies (eV) and electrons of a set of orbitals, as the diagrams take them. */
const set = (energiesEv: number[], occupations: number[], homo?: number) => ({ energiesEv, occupations, ...(homo !== undefined && { homo }) });

describe("orbital levels", () => {
  const levels = (svg: Element) =>
    [...svg.querySelectorAll("line[data-level]")].map((l) => ({ level: number(l, "data-level"), y: number(l, "y1"), from: number(l, "x1"), to: number(l, "x2"), occupied: l.classList.contains("stroke-accent") }));
  const words = (svg: Element) => [...svg.querySelectorAll("text")].map((el) => el.textContent!);

  it("draws a degenerate set side by side under one label", () => {
    // Benzene: the HOMO and the LUMO are pairs.
    const svg = drawn(<OrbitalLevels levels={set([-12.1, -9.2, -9.199, -0.2, -0.199, 3], [2, 2, 2, 0, 0, 0])} method="B3LYP" />);
    const [, a, b, c, d] = levels(svg);
    expect(a!.y).toBe(b!.y);
    expect(Math.max(a!.from, b!.from)).toBeGreaterThan(Math.min(a!.to, b!.to));
    expect([a, b, c, d].map((l) => l!.occupied).sort()).toEqual([false, false, true, true]);
    expect(words(svg)).toEqual(expect.arrayContaining(["HOMO, −1", "LUMO, +1", "HOMO−2", "LUMO+2", "↑↓", "-9.20 eV"]));
    expect(words(svg).filter((text) => text === "↑↓")).toHaveLength(3);
    expect(svg.querySelector("svg")!.getAttribute("aria-label")).toContain("HOMO, −1 -9.20 eV");
  });

  it("shows both spins of a radical, each with its own frontier and one electron to a level", () => {
    const svg = drawn(<OrbitalLevels levels={set([-15, -15, -9.8, 2], [1, 1, 1, 0], 2)} beta={set([-14, -14, -3.1, 3], [1, 1, 0, 0], 1)} method="UB3LYP" />);
    const text = words(svg);
    expect(text).toEqual(expect.arrayContaining(["α", "β", "-9.80 eV", "-3.10 eV"]));
    expect([text.filter((v) => v === "↑").length, text.filter((v) => v === "↓").length, text.filter((v) => v === "↑↓").length]).toEqual([3, 2, 0]);
    const middle = 240;
    expect(levels(svg).filter((l) => l.from < middle && l.occupied)).toHaveLength(3);
    expect(levels(svg).filter((l) => l.from > middle && l.occupied)).toHaveLength(2);
  });

  it("names a half-filled set by both its sides, and writes a shared electron as a number", () => {
    const half = drawn(<OrbitalLevels levels={set([-20, -9, -8.999, 4], [2, 1, 1, 0], 1)} method="ROHF" />);
    expect(words(half)).toEqual(expect.arrayContaining(["HOMO · LUMO", "↑"]));
    const smeared = drawn(<OrbitalLevels levels={set([-20, -9, -8.6, 4], [2, 1.33, 0.67, 0])} method="GFN2-xTB" />);
    expect(words(smeared)).toEqual(expect.arrayContaining(["1.33", "0.67"]));
  });

  it("keeps the labels of close levels apart, and draws every level at its own height", () => {
    const energies = [-10, -9.95, -9.9, -9.85, -9.8, 4, 4.05, 4.1, 4.15, 9];
    const svg = drawn(<OrbitalLevels levels={set(energies, [2, 2, 2, 2, 2, 0, 0, 0, 0, 0])} method="HF" />);
    const at = [...svg.querySelectorAll("text[text-anchor=end]")].map((el) => number(el, "y")).sort((a, b) => a - b);
    expect(at).toHaveLength(energies.length);
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(12 - 1e-9);
    const heights = levels(svg).sort((a, b) => a.level - b.level).map((l) => l.y);
    expect(heights).toEqual([...heights].sort((a, b) => b - a));
    expect(new Set(heights).size).toBe(energies.length);
  });

  const orbitals = (alpha: [number[], number | null, number | null], beta?: [number[], number | null, number | null]): QcOrbitals => {
    const one = ([energies, homo, lumo]: [number[], number | null, number | null]) => ({ energies, homo, lumo, occupations: energies.map(() => 0), gapEv: null, count: energies.length, first: 0 });
    return (beta ? { unrestricted: true, alpha: one(alpha), beta: one(beta) } : { unrestricted: false, ...one(alpha) }) as unknown as QcOrbitals;
  };

  it("finds the frontier orbitals over both spins", () => {
    // Methyl radical: the electron it loses is an α one, the one it takes goes into a β orbital.
    const radical = frontierLevels(orbitals([[-0.7, -0.36, 0.1], 1, 2], [[-0.68, -0.11, 0.12], 0, 1]));
    expect(radical.homo).toEqual({ energy: -0.36, spin: "α" });
    expect(radical.lumo).toEqual({ energy: -0.11, spin: "β" });
    expect(radical.gapEv).toBeCloseTo(0.25 * 27.21138505, 8);
    // The other way round, as in some transition-metal complexes.
    expect(frontierLevels(orbitals([[-0.5, 0.05], 0, 1], [[-0.2, 0.2], 0, 1]))).toMatchObject({ homo: { spin: "β" }, lumo: { spin: "α" } });
    expect(frontierLevels(orbitals([[-0.5, 0.05], 0, 1]))).toEqual({ homo: { energy: -0.5 }, lumo: { energy: 0.05 }, gapEv: 0.55 * 27.21138505 });
    // A hydrogen atom has no β electron, and helium in a minimal basis no empty orbital.
    expect(frontierLevels(orbitals([[-0.5], 0, null], [[0.1], null, 0]))).toMatchObject({ homo: { spin: "α" }, lumo: { spin: "β" } });
    expect(frontierLevels(orbitals([[-0.9], 0, null]))).toEqual({ homo: { energy: -0.9 } });
  });
});

describe("surfaces", () => {
  it("offers only isovalues whose surface the engine's grid holds whole", () => {
    const engine = readFileSync(join(__dirname, "../../../compute/mfcompute/qc/analysis.py"), "utf8");
    const lowest = JSON.parse(/^LOWEST_ISO = (\{.*\})$/m.exec(engine)![1]!) as Record<"orbital" | "density", number>;
    for (const kind of ["orbital", "density"] as const) {
      expect(ISO_RANGE[kind][0]).toBeGreaterThanOrEqual(lowest[kind]);
      expect(DEFAULT_ISO[kind]).toBeGreaterThan(ISO_RANGE[kind][0]);
      expect(DEFAULT_ISO[kind]).toBeLessThan(ISO_RANGE[kind][1]);
    }
  });
});

describe("numbers on charts", () => {
  it("a value too small for its decimals reads as zero, not with an exponent", () => {
    expect(formatNumber(4.658e-7, "en", 4, true)).toBe("0.0000");
    expect(formatNumber(-1e-9, "en", 2, true)).toBe("0.00");
    expect(formatNumber(4.658e-7, "en")).toBe("4.658E-7");
  });
});
