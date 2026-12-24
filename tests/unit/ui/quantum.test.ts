import { describe, expect, it } from "vitest";
import { DEFAULT_TASK, decodeVolume, OUTPUT_FILE_EXTENSIONS, QcResultSchema, type QcTask, type QcVolume, taskPayload } from "@/ipc/qc";
import { type Grid, isosurface, measure, potentialColors, sample } from "@/lib/isosurface";
import { scanRange } from "@/features/quantum/scan";
import { moleculeFromXyz } from "@/features/quantum/QuantumView";
import {
  EV_CM,
  irSpectrum,
  linspace,
  modeLines,
  nmrPeaks,
  ramanIntensities,
  relativeEnergies,
  stateLines,
  toCalories,
  uvVisSpectrum,
} from "@/features/quantum/spectra";

/** A grid holding f(x, y, z) on [-L, L]³ with n points per axis (z fastest, as qc.volume sends it). */
function gridOf(f: (x: number, y: number, z: number) => number, n = 41, L = 2): Grid {
  const spacing = (2 * L) / (n - 1);
  const values = new Float32Array(n * n * n);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++)
      for (let k = 0; k < n; k++) values[(i * n + j) * n + k] = f(-L + i * spacing, -L + j * spacing, -L + k * spacing);
  return { values, counts: [n, n, n], origin: [-L, -L, -L], spacing };
}

describe("isosurface", () => {
  it("reproduces a sphere's area and volume", () => {
    const R = 1.3;
    const mesh = isosurface(gridOf((x, y, z) => R - Math.hypot(x, y, z), 61), 1e-9);
    const { area, volume } = measure(mesh);
    expect(area / (4 * Math.PI * R * R)).toBeCloseTo(1, 2);
    expect(volume / ((4 / 3) * Math.PI * R ** 3)).toBeCloseTo(1, 2);
  });

  it("points normals outwards and winds triangles to match", () => {
    const mesh = isosurface(gridOf((x, y, z) => 1 - Math.hypot(x, y, z)), 1e-9);
    expect(mesh.triangles).toBeGreaterThan(100);
    for (let v = 0; v < mesh.positions.length; v += 3) {
      const p = [mesh.positions[v]!, mesh.positions[v + 1]!, mesh.positions[v + 2]!];
      const r = Math.hypot(p[0]!, p[1]!, p[2]!);
      const dot = (p[0]! * mesh.normals[v]! + p[1]! * mesh.normals[v + 1]! + p[2]! * mesh.normals[v + 2]!) / r;
      expect(dot).toBeGreaterThan(0.95);
    }
    expect(measure(mesh).volume).toBeGreaterThan(0); // counter-clockwise from outside
  });

  it("takes the negative lobe with sign −1, and the two lobes of a p orbital are mirror images", () => {
    const pz = gridOf((x, y, z) => z * Math.exp(-Math.hypot(x, y, z)), 41, 4);
    const plus = isosurface(pz, 0.05, 1);
    const minus = isosurface(pz, 0.05, -1);
    expect(plus.triangles).toBeGreaterThan(0);
    expect(measure(plus).volume).toBeCloseTo(measure(minus).volume, 6);
    for (let v = 2; v < plus.positions.length; v += 3) expect(plus.positions[v]!).toBeGreaterThan(0);
    for (let v = 2; v < minus.positions.length; v += 3) expect(minus.positions[v]!).toBeLessThan(0);
  });

  it("is empty when the level is outside the field and refuses a non-positive level", () => {
    expect(isosurface(gridOf(() => 0.1), 0.5).triangles).toBe(0);
    expect(() => isosurface(gridOf(() => 0.1), 0)).toThrow();
  });

  it("stops at the triangle limit", () => {
    const mesh = isosurface(gridOf((x, y, z) => 1 - Math.hypot(x, y, z)), 1e-9, 1, 50);
    expect(mesh.triangles).toBe(50);
    expect(mesh.positions.length).toBe(50 * 9);
  });

  it("interpolates the grid linearly and clamps outside points", () => {
    const grid = gridOf((x, y, z) => 2 * x - y + 0.5 * z + 1, 11, 1);
    const pts = new Float32Array([0.13, -0.27, 0.41, 5, 0, 0]);
    const v = sample(grid, pts);
    expect(v[0]).toBeCloseTo(2 * 0.13 + 0.27 + 0.5 * 0.41 + 1, 5);
    expect(v[1]).toBeCloseTo(2 * 1 + 1, 4); // clamped to x = 1
  });

  it("colours the potential from red (negative) to blue (positive)", () => {
    const c = potentialColors(new Float32Array([-1, 0, 1]), -1, 1);
    expect([...c.slice(0, 3)]).toEqual([1, 0, 0]);
    expect([...c.slice(3, 6)]).toEqual([0, 1, 0]);
    expect([...c.slice(6, 9)]).toEqual([0, 0, 1]);
  });
});

describe("quantum requests and results", () => {
  it("drops the members a job does not use", () => {
    const energy = taskPayload({ ...DEFAULT_TASK, raman: true });
    expect(energy).not.toHaveProperty("excitedStates");
    expect(energy).not.toHaveProperty("scan");
    expect(energy.raman).toBe(false); // Raman needs frequencies
    const asked = {
      frequencies: true,
      raman: true,
      nmr: true,
      polarizability: true,
      population: ["npa", "mk"] as QcTask["population"],
      excitedStates: { states: 5, triplets: false, tda: true },
    };
    const scan = taskPayload({
      ...DEFAULT_TASK,
      ...asked,
      type: "scan",
      scan: { coordinate: { type: "distance", atoms: [1, 2] }, start: 0.9, stop: 1.5, steps: 6 },
    });
    expect(scan.scan).toBeTruthy();
    // A scan or reaction path gives the energy along it and nothing else (audit loop 53): no property is asked
    // for, so a Gaussian input written from it asks for none either.
    expect(scan).not.toHaveProperty("excitedStates");
    expect(scan).toMatchObject({ frequencies: false, raman: false, nmr: false, polarizability: false, population: [] });
    expect(taskPayload({ ...DEFAULT_TASK, ...asked, type: "irc" })).toMatchObject({ frequencies: false, nmr: false, population: [] });
    const opt = taskPayload({ ...DEFAULT_TASK, ...asked, type: "opt" });
    expect(opt).toMatchObject({ frequencies: true, raman: true, nmr: true, polarizability: true, population: ["npa", "mk"] });
    expect(opt.excitedStates).toEqual({ states: 5, triplets: false, tda: true });
  });

  it("decodes a volume and rejects one of the wrong size", () => {
    const floats = new Float32Array([0.5, -1.25, 3, 7]);
    const b64 = btoa(String.fromCharCode(...new Uint8Array(floats.buffer)));
    const vol: QcVolume = { kind: "density", index: null, spin: "alpha", origin: [0, 0, 0], counts: [1, 2, 2], spacing: 0.2, values: b64, encoding: "float32-le-base64", range: [-1.25, 7] };
    expect([...decodeVolume(vol)]).toEqual([0.5, -1.25, 3, 7]);
    expect(() => decodeVolume({ ...vol, counts: [2, 2, 2] })).toThrow();
  });

  it("accepts a result read from a Gaussian output file", () => {
    const imported = {
      program: "Gaussian 16", level: "B3LYP/6-31G(d)", symbols: ["O", "H", "H"], imported: true, charge: 0, multiplicity: 1, warnings: [],
      coordinates: [[0, 0, 0.12], [0, 0.76, -0.47], [0, -0.76, -0.47]],
      energy: { total: -76.4089, scf: -76.4089 },
      vibrations: { frequencies: [1713.1, 3727.1, 3849.0], imaginary: 0, ir: [75.6, 1.6, 18.0] },
      thermochemistry: { zeroPointCorrection: 0.02117, temperature: 298.15 },
      charges: { mulliken: [-0.87, 0.43, 0.43], chelpg: { charges: [-0.8, 0.4, 0.4] } },
      multipoles: { dipole: [0, 0, 2.1], dipoleTotal: 2.1 },
      nmr: { atoms: [{ atom: 0, symbol: "O", isotropic: 337.1, shift: null }], reference: null, method: "imported" },
      excitedStates: [{ energyEv: 7.1, wavelengthNm: 174.6, oscillator: 0.06, label: "Singlet-B1" }],
    };
    const parsed = QcResultSchema.parse(imported);
    expect(parsed.jobType).toBe("imported");
    expect(parsed.excitedStates?.[0]?.transitions).toEqual([]);
  });

  it("shows the thermochemistry table in Gaussian's units, and names the correlation energy's method", () => {
    // Audit loop 55: the engine gives the table in J mol⁻¹ K⁻¹ and kJ/mol, and the table printed them under Gaussian's
    // cal and kcal labels. Gaussian 16's own table for the same divinylbenzene frequencies: S 91.781, E 116.727.
    expect(toCalories(384.0117)).toBeCloseTo(91.781, 3);
    expect(toCalories(488.3842)).toBeCloseTo(116.727, 3);
    expect(toCalories(undefined)).toBeUndefined();
    const base = { level: "RMP2-FC/STO-3G", symbols: ["H", "H"], charge: 0, multiplicity: 1, coordinates: [[0, 0, 0], [0, 0, 0.74]] };
    const parsed = QcResultSchema.parse({ ...base, energy: { total: -1.15, scf: -1.12, correlation: -0.03, correlationLabel: "MP2 correlation", correlationMethod: "MP2" } });
    expect(parsed.energy.correlationMethod).toBe("MP2");
    expect(QcResultSchema.parse({ ...base, energy: { total: -1.15, correlationMethod: "MP2", correlationScale: 0.27 } }).energy.correlationScale).toBe(0.27);
    expect(QcResultSchema.safeParse({ ...base, energy: { total: -1.15, correlationMethod: "x".repeat(33) } }).success).toBe(false);
  });

  it("offers the files the engine reads: Gaussian's formatted checkpoints and Psi4's output.dat too", () => {
    // Audit loop 55: the engine read .fchk files, but the dialog offered .log, .out and .txt only.
    expect([...OUTPUT_FILE_EXTENSIONS]).toEqual(expect.arrayContaining(["log", "out", "fchk", "fch", "dat"]));
  });

  it("refuses a result whose checkpoint id could reach outside the cache", () => {
    const base = { level: "HF/STO-3G", symbols: ["H", "H"], charge: 0, multiplicity: 1, jobType: "energy", coordinates: [[0, 0, 0], [0, 0, 0.74]], energy: { total: -1.1 } };
    expect(QcResultSchema.safeParse({ ...base, checkpoint: "0123456789abcdef0123456789abcdef" }).success).toBe(true);
    expect(QcResultSchema.safeParse({ ...base, checkpoint: "../../etc/passwd" }).success).toBe(false);
  });

  it("keeps the isotopes an imported output was computed with in the molecule made from it", () => {
    // Audit loop 52: a Gaussian output of HDO opened as water, and a calculation run on it again weighed it as water.
    const base = {
      level: "HF/STO-3G", symbols: ["O", "H", "H"], charge: 0, multiplicity: 1, imported: true,
      coordinates: [[0, 0, 0.12], [0, 0.76, -0.47], [0, -0.76, -0.47]], energy: { total: -74.96 },
    };
    const parsed = QcResultSchema.parse({ ...base, isotopes: [null, 2, null] });
    expect(parsed.isotopes).toEqual([null, 2, null]);
    const hdo = moleculeFromXyz(parsed.symbols, parsed.coordinates, "hdo", parsed.isotopes);
    expect(hdo.atoms.map((a) => a.isotope)).toEqual([null, 2, null]);
    expect(hdo.bonds).toHaveLength(2);
    expect(moleculeFromXyz(base.symbols, base.coordinates, "water").atoms.map((a) => a.isotope)).toEqual([null, null, null]);
    for (const bad of [[null, 0, null], [null, 351, null], [null, 2.5, null]]) {
      expect(QcResultSchema.safeParse({ ...base, isotopes: bad }).success).toBe(false);
    }
  });
});

const integrate = (x: number[], y: number[]) => x.slice(1).reduce((sum, xi, i) => sum + 0.5 * (y[i]! + y[i + 1]!) * (xi - x[i]!), 0);

describe("spectra", () => {
  it("keeps an IR band's area equal to its intensity (as decadic ε)", () => {
    const lines = modeLines([-120, 1712.3], [9, 75.9]);
    expect(lines.map((l) => l.index)).toEqual([1]); // an imaginary mode is not a band
    const grid = linspace(0, 6000, 60001);
    const area = integrate(grid, irSpectrum(lines, grid, 10));
    expect(area / ((100 / Math.LN10) * 75.9)).toBeCloseTo(1, 2);
  });

  it("scales frequencies when asked", () => {
    expect(modeLines([1000], [1], 0.96)[0]!.x).toBeCloseTo(960, 9);
  });

  it("gives UV-Vis bands that integrate back to the oscillator strength", () => {
    const lines = stateLines([{ energyEv: 4.5, oscillator: 0.31 }, { energyEv: 6.2, oscillator: 0 }]);
    expect(lines[0]!.x).toBeCloseTo(4.5 * EV_CM, 6);
    const grid = linspace(10000, 80000, 70001);
    const area = integrate(grid, uvVisSpectrum(lines, grid, 0.4));
    expect((4.319e-9 * area) / 0.31).toBeCloseTo(1, 2); // f = 4.319e-9 ∫ε dν̃
  });

  it("turns Raman activities into intensities for a laser line", () => {
    const lines = ramanIntensities([{ x: 1000, y: 2, index: 0 }, { x: 3000, y: 2, index: 1 }, { x: 20000, y: 5, index: 2 }], 532, 298.15);
    const nu0 = 1e7 / 532;
    const expected = (x: number) => ((nu0 - x) ** 4 * 2) / (x * (1 - Math.exp((-1.438777 * x) / 298.15)));
    expect(lines[0]!.y / lines[1]!.y).toBeCloseTo(expected(1000) / expected(3000), 6);
    expect(lines[2]!.y).toBe(0); // beyond the laser frequency
  });

  it("groups equivalent nuclei into NMR peaks, downfield first", () => {
    const atoms = [
      { atom: 0, symbol: "C", shift: 30 },
      { atom: 1, symbol: "H", shift: 1.01 },
      { atom: 2, symbol: "H", shift: 1.05 },
      { atom: 3, symbol: "H", shift: 0.99 },
      { atom: 4, symbol: "H", shift: 3.6 },
      { atom: 5, symbol: "O", shift: null },
    ];
    const peaks = nmrPeaks(atoms, "H", 0.05);
    expect(peaks.map((p) => p.atoms.sort())).toEqual([[4], [1, 2, 3]]);
    expect(peaks[1]!.shift).toBeCloseTo((1.01 + 1.05 + 0.99) / 3, 9);
    expect(nmrPeaks(atoms, "O", 1)).toEqual([]);
  });

  it("puts profiles relative to their lowest point", () => {
    expect(relativeEnergies([-1.0, -1.001, -0.999], 627.509474).map((v) => Number(v.toFixed(4)))).toEqual([0.6275, 0, 1.255]);
    expect(relativeEnergies([], 1)).toEqual([]);
  });
});

describe("scan set-up", () => {
  it("starts a distance scan at the present bond length and stretches it by 1 Å", () => {
    expect(scanRange("distance", 1.0964321)).toEqual({ start: 1.096, stop: 2.096, steps: 10 });
    expect(scanRange("distance", null)).toEqual({ start: 1, stop: 2, steps: 10 });
  });

  it("opens an angle by 30° unless that would pass linear", () => {
    expect(scanRange("angle", 104.47)).toEqual({ start: 104.5, stop: 134.5, steps: 10 });
    expect(scanRange("angle", 170.04)).toEqual({ start: 170, stop: 140, steps: 10 });
  });

  it("turns a dihedral through a full circle within the ±360° the engine accepts", () => {
    for (const now of [-179.9, -60, 0, 60, 179.9]) {
      const { start, stop, steps } = scanRange("dihedral", now);
      expect(Math.abs(stop - start)).toBeCloseTo(360, 6);
      expect(Math.max(Math.abs(start), Math.abs(stop))).toBeLessThanOrEqual(360);
      expect(steps).toBe(12);
    }
  });
});
