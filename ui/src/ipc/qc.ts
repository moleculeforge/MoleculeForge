/**
 * Typed wrappers for the Quantum workspace (qc.* sidecar methods). The engine follows Gaussian 16's
 * conventions and keywords; see compute/mfcompute/qc/catalog.py and docs/QUANTUM.md.
 */
import { z } from "@/lib/zod";
import { type CallOptions, rpc } from "./client";
import { type Molecule, MoleculeSchema, WarningCodeSchema } from "./schema";

const num = z.number();
const vec3 = z.tuple([num, num, num]);
const matrix3 = z.array(z.array(num));

export const QcMethodSchema = z.object({
  keyword: z.string(),
  family: z.string(),
  validated: z.boolean(),
  hessian: z.boolean(),
  nmr: z.boolean(),
  /** The empirical dispersion corrections that can be added to it. */
  dispersions: z.array(z.enum(["gd3", "gd3bj"])),
  /** The correction that is part of the method, or null. */
  builtinDispersion: z.string().nullable(),
  note: z.string(),
  aliases: z.array(z.string()),
});

export const QcBasisSchema = z.object({
  keyword: z.string(),
  family: z.string(),
  cartesian: z.boolean(),
  /** The effective core potential's PySCF name (def2 bases, LANL2DZ), or null. */
  ecp: z.string().nullable(),
  validated: z.boolean(),
  /** Extra route keywords the basis needs in Gaussian (e.g. "6D 10F"), or "". */
  gaussianExtra: z.string(),
  aliases: z.array(z.string()),
});

export const QcCatalogSchema = z.object({
  methods: z.array(QcMethodSchema),
  bases: z.array(QcBasisSchema),
  solvents: z.array(z.object({ name: z.string(), epsilon: num, gaussian: z.string() })),
  grids: z.array(z.string()),
  available: z.boolean(),
  /** The largest structure a calculation takes (QC_MAX_ATOMS in compute/mfcompute/models.py). */
  maxAtoms: z.number().int().positive(),
});

export type QcMethod = z.infer<typeof QcMethodSchema>;
export type QcBasis = z.infer<typeof QcBasisSchema>;
export type QcCatalog = z.infer<typeof QcCatalogSchema>;

/**
 * The values of each enumerated request member, by member name, as the engine's Literal types list them
 * (compute/mfcompute/models.py; tests/unit/compute/test_qc_limits.py compares the two). The set-up's
 * menus offer them in this order, and a set-up saved by another version keeps only these.
 */
export const QC_CHOICES = {
  reference: ["auto", "restricted", "unrestricted", "restricted-open"],
  grid: ["fine", "ultrafine", "superfine"],
  scf: ["tight", "verytight"],
  dispersion: ["none", "gd3", "gd3bj"],
  solventModel: ["none", "pcm", "cpcm", "smd"],
  type: ["energy", "opt", "ts", "irc", "scan"],
  population: ["mulliken", "lowdin", "npa", "chelpg", "mk"],
  convergence: ["loose", "normal", "tight", "verytight"],
  direction: ["both", "forward", "backward"],
  coordinate: ["distance", "angle", "dihedral", "xyz"],
} as const;
type Choice<K extends keyof typeof QC_CHOICES> = (typeof QC_CHOICES)[K][number];

/** A number member's range; an `integer` member takes whole numbers only. */
export interface QcLimit {
  readonly min: number;
  readonly max: number;
  readonly integer?: boolean;
}

/**
 * The set-up's number members and their ranges, by member name: what the engine accepts
 * (compute/mfcompute/models.py; test_qc_limits.py tries both ends of each) or, where that is wider
 * than makes sense, less. A scan's start and stop are in QC_SCAN_LIMITS.
 */
export const QC_LIMITS = {
  charge: { min: -20, max: 20, integer: true },
  multiplicity: { min: 1, max: 11, integer: true },
  maxMemoryMb: { min: 256, max: 2_000_000, integer: true },
  states: { min: 1, max: 100, integer: true },
  maxSteps: { min: 1, max: 2000, integer: true },
  maxPoints: { min: 1, max: 500, integer: true },
  stepSize: { min: 0.01, max: 1 },
  steps: { min: 1, max: 200, integer: true },
  temperature: { min: 1, max: 10_000 },
  pressure: { min: 0.001, max: 10_000 },
  scale: { min: 0.5, max: 1.5 },
} as const satisfies Record<string, QcLimit>;

/** A scan's start and stop, by the kind of coordinate scanned (Å for a distance, which must be positive; degrees). */
export const QC_SCAN_LIMITS = {
  distance: { min: 0.01, max: 360 },
  angle: { min: -360, max: 360 },
  dihedral: { min: -360, max: 360 },
} as const satisfies Record<Exclude<Choice<"coordinate">, "xyz">, QcLimit>;

/** Whether `value` is a number `limit` allows. */
export const withinLimit = (limit: QcLimit, value: number): boolean =>
  Number.isFinite(value) && value >= limit.min && value <= limit.max && (!limit.integer || Number.isInteger(value));

/** Requests, mirroring QcSettings / QcTask in compute/mfcompute/models.py. */
export interface QcSettings {
  method: string;
  basis: string;
  charge: number;
  multiplicity: number;
  reference: Choice<"reference">;
  grid: Choice<"grid">;
  scf: Choice<"scf">;
  dispersion: Choice<"dispersion">;
  solventModel: Choice<"solventModel">;
  solvent: string;
  frozenCore: boolean;
  stable: boolean;
  maxMemoryMb: number;
}

export type QcCoordinateType = Choice<"coordinate">;
export interface QcCoordinate {
  type: QcCoordinateType;
  /** 1-based atom numbers, as in Gaussian. */
  atoms: number[];
}

export type QcJobType = Choice<"type">;
export type QcPopulation = Choice<"population">;

export interface QcTask {
  type: QcJobType;
  frequencies: boolean;
  raman: boolean;
  nmr: boolean;
  excitedStates: { states: number; triplets: boolean; tda: boolean } | null;
  population: QcPopulation[];
  polarizability: boolean;
  optimization: { convergence: Choice<"convergence">; maxSteps: number; calcfc: boolean; frozen: QcCoordinate[] };
  irc: { direction: Choice<"direction">; maxPoints: number; stepSize: number };
  scan: { coordinate: QcCoordinate; start: number; stop: number; steps: number } | null;
  thermo: { temperature: number; pressure: number; scale: number };
}

export const DEFAULT_SETTINGS: QcSettings = {
  method: "B3LYP",
  basis: "6-31G(d)",
  charge: 0,
  multiplicity: 1,
  reference: "auto",
  grid: "ultrafine",
  scf: "tight",
  dispersion: "none",
  solventModel: "none",
  solvent: "water",
  frozenCore: true,
  stable: true,
  maxMemoryMb: 4000,
};

export const DEFAULT_TASK: QcTask = {
  type: "energy",
  frequencies: false,
  raman: false,
  nmr: false,
  excitedStates: null,
  population: ["mulliken", "npa"],
  polarizability: false,
  optimization: { convergence: "normal", maxSteps: 100, calcfc: false, frozen: [] },
  irc: { direction: "both", maxPoints: 30, stepSize: 0.1 },
  scan: null,
  thermo: { temperature: 298.15, pressure: 1, scale: 1 },
};

/** What is sent: null members are dropped, a scan only with a scan job. */
export function taskPayload(task: QcTask): Record<string, unknown> {
  const out: Record<string, unknown> = { ...task };
  if (!task.excitedStates) delete out.excitedStates;
  if (task.type !== "scan" || !task.scan) delete out.scan;
  if (!task.frequencies) out.raman = false;
  // A scan or reaction path computes the energy along it and nothing else, so it asks for no property: a Gaussian
  // input written from it would ask Gaussian for them too (IRC with Freq is no job Gaussian runs).
  if (task.type === "irc" || task.type === "scan") {
    Object.assign(out, { frequencies: false, raman: false, nmr: false, polarizability: false, population: [] });
    delete out.excitedStates;
  }
  return out;
}

const Frontier = z.object({
  energies: z.array(num),
  occupations: z.array(num),
  homo: z.number().nullable(),
  lumo: z.number().nullable(),
  gapEv: num.optional(),
});

export const QcOrbitalsSchema = z.union([
  Frontier.extend({ unrestricted: z.literal(false) }),
  z.object({ unrestricted: z.literal(true), alpha: Frontier, beta: Frontier }),
]);
export type QcOrbitals = z.infer<typeof QcOrbitalsSchema>;

/** One geometry step reported while an optimisation, IRC or scan runs (progress event `data.frame`). */
export const QcFrameSchema = z.object({
  kind: z.string(),
  step: num,
  coordinates: z.array(vec3),
  energy: num,
  maxForce: num,
  rmsForce: num,
});
export type QcFrame = z.infer<typeof QcFrameSchema>;

const EspCharges = z.object({ charges: z.array(num), points: num.optional(), rms: num.optional(), rrms: num.optional() });

export const QcResultSchema = z.object({
  level: z.string(),
  /** An imported output's structure with the bonds and charges read off its geometry, where they can be. */
  molecule: MoleculeSchema.optional(),
  symbols: z.array(z.string()),
  charge: num,
  multiplicity: num,
  basisFunctions: num.optional(),
  electrons: num.optional(),
  frozenCoreOrbitals: num.optional(),
  dispersion: z.string().nullable().optional(),
  jobType: z.string().default("imported"),
  /** English sentences (exports, the assistant); the interface shows warningCodes in the reader's language. */
  warnings: z.array(z.string()).default([]),
  warningCodes: z.array(WarningCodeSchema).default([]),
  coordinates: z.array(vec3),
  energy: z.object({
    total: num,
    scf: num.optional(),
    dispersion: num.optional(),
    correlation: num.optional(),
    triples: num.optional(),
    /** English, for exports; the interface names the method's correlation energy itself. */
    correlationLabel: z.string().nullable().optional(),
    correlationMethod: z.string().max(32).optional(),
    correlationScale: num.optional(),
  }),
  scf: z.object({ converged: z.boolean(), cycles: num, s2: num.optional(), s2Exact: num.optional() }).optional(),
  pointGroup: z.string().optional(),
  orbitals: QcOrbitalsSchema.optional(),
  multipoles: z
    .object({
      dipole: vec3,
      dipoleTotal: num,
      quadrupole: matrix3.optional(),
      quadrupoleTraceless: matrix3.optional(),
      density: z.string().optional(),
    })
    .optional(),
  optimization: z
    .object({
      kind: z.string(),
      converged: z.boolean(),
      convergence: z.string().optional(),
      steps: num,
      energies: z.array(num).optional(),
      coordinates: z.array(z.array(vec3)).optional(),
    })
    .optional(),
  irc: z
    .object({
      energies: z.array(num),
      coordinates: z.array(z.array(vec3)),
      reactionCoordinate: z.array(num),
      converged: z.boolean(),
      transitionStateIndex: num,
    })
    .optional(),
  scan: z
    .object({
      coordinate: z.object({ type: z.string(), atoms: z.array(num) }),
      points: z.array(z.object({ value: num, energy: num, converged: z.boolean(), coordinates: z.array(vec3) })),
    })
    .optional(),
  vibrations: z
    .object({
      frequencies: z.array(num),
      imaginary: num,
      reducedMasses: z.array(num).optional(),
      forceConstants: z.array(num).optional(),
      ir: z.array(num).optional(),
      displacements: z.array(z.array(vec3)).optional(),
      lowFrequencies: z.array(num).optional(),
      raman: z.array(num).optional(),
      depolarPlane: z.array(num).optional(),
      depolarUnpolarized: z.array(num).optional(),
    })
    .optional(),
  // Every member is optional: a Gaussian log read back in carries only some of them.
  thermochemistry: z
    .object({
      temperature: num,
      pressure: num,
      frequencyScale: num,
      pointGroup: z.string(),
      symmetryNumber: num,
      zeroPointCorrection: num,
      thermalEnergyCorrection: num,
      thermalEnthalpyCorrection: num,
      thermalGibbsCorrection: num,
      sumZeroPoint: num,
      sumThermalEnergy: num,
      sumEnthalpy: num,
      sumGibbs: num,
      gibbsQuasiRRHO: num,
      /** Parts (total, translational, rotational, vibrational, electronic) in J/(mol K) and kJ/mol, as SI keeps them. */
      entropy: z.record(z.string(), num),
      heatCapacityCv: z.record(z.string(), num),
      thermalEnergy: z.record(z.string(), num),
    })
    .partial()
    .passthrough()
    .optional(),
  nmr: z
    .object({
      atoms: z.array(
        z.object({
          atom: num,
          symbol: z.string(),
          isotropic: num,
          anisotropy: num.optional(),
          eigenvalues: z.array(num).optional(),
          shift: z.number().nullable(),
        }),
      ),
      reference: z.object({ level: z.string(), shielding: z.record(z.string(), num), compounds: z.record(z.string(), z.string()) }).nullable(),
      method: z.string(),
    })
    .optional(),
  excitedStates: z
    .array(
      z.object({
        energyEv: num,
        wavelengthNm: z.number().nullable(),
        oscillator: num,
        multiplicity: z.number().nullable().optional(),
        label: z.string().optional(),
        converged: z.boolean().optional(),
        transitions: z
          .array(z.object({ from: num, to: num, spin: z.string().nullable().optional(), coefficient: num, deexcitation: z.boolean() }))
          .default([]),
      }),
    )
    .optional(),
  excitedStatesMethod: z.string().optional(),
  polarizability: z
    .object({ tensor: matrix3, isotropic: num, anisotropy: num, isotropicA3: num, anisotropyA3: num, method: z.string() })
    .optional(),
  charges: z
    .object({
      mulliken: z.array(num).optional(),
      lowdin: z.array(num).optional(),
      npa: z.array(num).optional(),
      chelpg: EspCharges.optional(),
      mk: EspCharges.optional(),
      hirshfeld: z.array(num).optional(),
      cm5: z.array(num).optional(),
    })
    .optional(),
  bondOrders: z.array(z.tuple([num, num, num])).optional(),
  checkpoint: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  timings: z.record(z.string(), num).optional(),
  log: z.array(z.string()).optional(),
  program: z.string().optional(),
  imported: z.boolean().optional(),
  /** Mass number of each atom computed with an isotope other than its most abundant one (null for the others). */
  isotopes: z.array(z.number().int().min(1).max(350).nullable()).optional(),
});
export type QcResult = z.infer<typeof QcResultSchema>;

export const QcVolumeSchema = z.object({
  kind: z.enum(["orbital", "density", "potential"]),
  index: z.number().nullable(),
  spin: z.enum(["alpha", "beta"]),
  origin: vec3,
  counts: z.tuple([z.number().int().positive(), z.number().int().positive(), z.number().int().positive()]),
  spacing: z.number().positive(),
  values: z.string(),
  encoding: z.literal("float32-le-base64"),
  range: z.tuple([num, num]),
});
export type QcVolume = z.infer<typeof QcVolumeSchema>;

/** Decode a volume's values (z fastest: value[(i * ny + j) * nz + k]). Throws if the size is wrong. */
export function decodeVolume(volume: QcVolume): Float32Array {
  const binary = atob(volume.values);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const [nx, ny, nz] = volume.counts;
  if (bytes.length !== nx * ny * nz * 4) throw new Error(`volume has ${bytes.length} bytes, expected ${nx * ny * nz * 4}`);
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(nx * ny * nz);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/**
 * The files qc.importOutput is offered: outputs of Gaussian and the other programs cclib reads (Psi4 writes
 * output.dat), and Gaussian's formatted checkpoints, whose level and energies the engine reads too.
 */
export const OUTPUT_FILE_EXTENSIONS = ["log", "out", "txt", "dat", "fchk", "fch"] as const;

export const qcApi = {
  catalog: () => rpc().call("qc.catalog", {}, QcCatalogSchema),
  run: (molecule: Molecule, settings: QcSettings, task: QcTask, options: CallOptions & { threads?: number } = {}) =>
    rpc().call(
      "qc.run",
      { molecule, settings, task: taskPayload(task), keepWavefunction: true, ...(options.threads ? { threads: options.threads } : {}) },
      QcResultSchema,
      options,
    ),
  volume: (
    checkpoint: string,
    kind: "orbital" | "density" | "potential",
    options: CallOptions & { orbital?: number; spin?: "alpha" | "beta"; spacing?: number } = {},
  ) =>
    rpc().call(
      "qc.volume",
      { checkpoint, kind, spin: options.spin ?? "alpha", spacing: options.spacing ?? 0.2, ...(options.orbital !== undefined ? { orbital: options.orbital } : {}) },
      QcVolumeSchema,
      options,
    ),
  exportInput: (molecule: Molecule, settings: QcSettings, task: QcTask, extra: { title?: string; processors?: number; memoryMb?: number } = {}) =>
    rpc().call(
      "qc.exportInput",
      { molecule, settings, task: taskPayload(task), ...extra },
      z.object({ text: z.string(), route: z.string() }),
      { timeoutMs: 15_000 },
    ),
  importOutput: (text: string, name: string, options: CallOptions = {}) =>
    rpc().call("qc.importOutput", { text, name }, QcResultSchema, options),
};
