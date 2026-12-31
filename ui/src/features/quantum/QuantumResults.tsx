/** Quantum workspace results: what a Gaussian output holds, as tables, spectra, profiles and surfaces. */
import * as Tabs from "@radix-ui/react-tabs";
import { Copy, Eye, EyeOff, Loader2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { NumberField } from "@/design-system/number-field";
import { Badge, Button, Field, Segmented, Switch, cx } from "@/design-system/primitives";
import type { QcResult } from "@/ipc/qc";
import { errorText } from "@/lib/errors";
import { formatNumber, formatNumberList, formatPlain } from "@/lib/i18n";
import { useApp } from "@/state/app";
import { useQuantum } from "@/state/quantum";
import type { ViewerSurface } from "../canvas/Viewer3D";
import { LineChart } from "../simulate/charts";
import { frontierLevels, type FrontierLevel } from "./frontier";
import {
  aroundLines,
  broaden,
  curveGrid,
  ENERGY_UNITS,
  EV_CM,
  HARTREE_EV,
  HARTREE_KCAL,
  irSpectrum,
  modeLines,
  nmrDefaults,
  nmrPeaks,
  ramanIntensities,
  relativeEnergies,
  stateLines,
  toCalories,
  unitLorentzian,
  uvVisCurve,
  vibrationalRange,
  type Line,
} from "./spectra";
import { SpectrumPlot } from "./SpectrumPlot";
import { buildSurfaces, DEFAULT_ISO, ISO_RANGE, type SurfaceKind } from "./surfaces";

/** What the spectrum controls take: a frequency scale factor, line widths in cm⁻¹ (HWHM) and eV (σ), a laser in nm. */
const SPECTRUM_LIMITS = {
  scale: { min: 0.5, max: 1.5 },
  lineWidth: { min: 1, max: 100 },
  laser: { min: 200, max: 2000 },
  bandWidth: { min: 0.05, max: 2 },
} as const;

export interface ResultsProps {
  result: QcResult;
  onSurfaces: (surfaces: ViewerSurface[]) => void;
  onAnimate: (displacements: number[][] | null) => void;
  /** Show a geometry from an optimisation, IRC or scan (null: the final one). */
  onGeometry: (coordinates: number[][] | null) => void;
}

const TABS = ["summary", "orbitals", "vibrations", "uvvis", "nmr", "charges", "thermo", "profile", "log"] as const;
type Tab = (typeof TABS)[number];

function Row({ label, children, testId }: { label: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <tr className="border-t border-line" data-testid={testId}>
      <th scope="row" className="py-1.5 pe-3 text-start align-top text-xs font-normal text-ink-3">
        {label}
      </th>
      <td className="py-1.5 text-end font-mono text-xs text-ink">{children}</td>
    </tr>
  );
}

function Table({ head, children, className }: { head: ReactNode[]; children: ReactNode; className?: string }) {
  return (
    <div className={cx("max-h-[420px] overflow-auto rounded hairline", className)}>
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-surface-2 text-ink-3">
          <tr>
            {head.map((h, i) => (
              <th key={i} className={cx("px-3 py-1.5 font-medium", i === 0 ? "text-start" : "text-end")}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function QuantumResults({ result, onSurfaces, onAnimate, onGeometry }: ResultsProps) {
  const { t } = useTranslation();
  const available = useMemo(() => {
    const has: Record<Tab, boolean> = {
      summary: true,
      orbitals: !!result.orbitals,
      vibrations: !!result.vibrations?.frequencies.length, // an atom has none
      uvvis: !!result.excitedStates?.length,
      nmr: !!result.nmr,
      charges: !!result.charges && Object.keys(result.charges).length > 0,
      thermo: !!result.thermochemistry,
      profile: !!(result.optimization?.energies?.length || result.irc || result.scan),
      log: !!result.log?.length,
    };
    return TABS.filter((tab) => has[tab]);
  }, [result]);
  const [tab, setTab] = useState<Tab>("summary");
  useEffect(() => {
    if (!available.includes(tab)) setTab("summary");
  }, [available, tab]);
  // Leaving a tab stops what it put in the viewer.
  useEffect(() => {
    if (tab !== "vibrations") onAnimate(null);
    if (tab !== "profile") onGeometry(null);
    if (tab !== "orbitals") onSurfaces([]);
  }, [tab, onAnimate, onGeometry, onSurfaces]);

  return (
    <Tabs.Root value={tab} onValueChange={(v) => setTab(v as Tab)} className="p-4">
      <Tabs.List className="mb-4 flex flex-wrap gap-1" aria-label={t("quantum.result.sections")}>
        {available.map((id) => (
          <Tabs.Trigger
            key={id}
            value={id}
            className="rounded px-3 py-1.5 text-xs font-medium text-ink-3 hover:bg-surface-3 data-[state=active]:bg-surface-3 data-[state=active]:text-ink"
            data-testid={`qc-tab-${id}`}
          >
            {t(`quantum.tab.${id}`)}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <Tabs.Content value="summary">
        <Summary result={result} />
      </Tabs.Content>
      {result.orbitals && (
        <Tabs.Content value="orbitals">
          <Orbitals result={result} onSurfaces={onSurfaces} />
        </Tabs.Content>
      )}
      {result.vibrations && (
        <Tabs.Content value="vibrations">
          <Vibrations result={result} onAnimate={onAnimate} />
        </Tabs.Content>
      )}
      {result.excitedStates && (
        <Tabs.Content value="uvvis">
          <ExcitedStates result={result} />
        </Tabs.Content>
      )}
      {result.nmr && (
        <Tabs.Content value="nmr">
          <Nmr result={result} />
        </Tabs.Content>
      )}
      {result.charges && (
        <Tabs.Content value="charges">
          <Charges result={result} />
        </Tabs.Content>
      )}
      {result.thermochemistry && (
        <Tabs.Content value="thermo">
          <Thermo result={result} />
        </Tabs.Content>
      )}
      <Tabs.Content value="profile">
        <Profile result={result} onGeometry={onGeometry} />
      </Tabs.Content>
      <Tabs.Content value="log">
        <Log lines={result.log ?? []} />
      </Tabs.Content>
    </Tabs.Root>
  );
}

/* ------------------------------------------------------------------------------ summary */

function useEnergyUnit() {
  const [unit, setUnit] = useState<(typeof ENERGY_UNITS)[number]["id"]>("hartree");
  return { unit: ENERGY_UNITS.find((u) => u.id === unit)!, setUnit };
}

/**
 * The correlation energy's row label in the reader's language: the method it is of ("0,27 × MP2" for a double hybrid,
 * with the language's decimal mark). The engine's English sentence (correlationLabel) is kept for exports only.
 */
export function correlationLabel(e: QcResult["energy"], t: TFunction, language: string): string {
  if (!e.correlationMethod) return t("quantum.result.correlation");
  const method = e.correlationScale !== undefined ? `${formatNumber(e.correlationScale, language, 2, true)} × ${e.correlationMethod}` : e.correlationMethod;
  return t("quantum.result.correlationOf", { method });
}

function Summary({ result }: { result: QcResult }) {
  const { t, i18n } = useTranslation();
  const n = (v: number, digits: number) => formatNumber(v, i18n.language, digits, true);
  const frontier = result.orbitals ? frontierLevels(result.orbitals) : null;
  const level = (l: FrontierLevel) => `${n(l.energy * HARTREE_EV, 3)} eV${l.spin ? ` (${l.spin})` : ""}`;
  // S(S + 1) of the multiplicity 2S + 1: a pure spin state's ⟨S²⟩.
  const pure = result.scf?.s2Exact ?? (result.multiplicity ** 2 - 1) / 4;
  const e = result.energy;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{t("quantum.result.calculation")}</h3>
        <table className="w-full">
          <tbody>
            <Row label={t("quantum.result.level")}>{result.level}</Row>
            <Row label={t("quantum.result.jobType")}>{t(`quantum.jobType.${result.jobType}`, { defaultValue: result.jobType })}</Row>
            <Row label={t("quantum.result.chargeSpin")}>{`${result.charge} / ${result.multiplicity}`}</Row>
            {result.pointGroup && <Row label={t("quantum.result.pointGroup")}>{result.pointGroup}</Row>}
            {result.basisFunctions !== undefined && <Row label={t("quantum.result.basisFunctions")}>{result.basisFunctions}</Row>}
            {result.electrons !== undefined && <Row label={t("quantum.result.electrons")}>{result.electrons}</Row>}
            {!!result.frozenCoreOrbitals && <Row label={t("quantum.result.frozenCore")}>{result.frozenCoreOrbitals}</Row>}
            {result.dispersion && <Row label={t("quantum.result.dispersion")}>{result.dispersion}</Row>}
            {result.scf && (
              <Row label={t("quantum.result.scf")}>
                <Badge tone={result.scf.converged ? "success" : "danger"}>{result.scf.converged ? t("quantum.result.converged") : t("quantum.result.notConverged")}</Badge>{" "}
                {t("quantum.result.cycles", { count: result.scf.cycles })}
              </Row>
            )}
            {result.scf?.s2 !== undefined && (
              <Row label={t("quantum.result.s2")}>{`${n(result.scf.s2, 4)} (${n(pure, 4)})`}</Row>
            )}
            {result.program && <Row label={t("quantum.result.program")}>{result.program}</Row>}
          </tbody>
        </table>
      </section>
      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{t("quantum.result.energies")}</h3>
        <table className="w-full">
          <tbody>
            <Row label={t("quantum.result.total")} testId="qc-total-energy">
              {`${n(e.total, 8)} Eh`}
            </Row>
            {e.scf !== undefined && e.scf !== e.total && <Row label={t("quantum.result.scfEnergy")}>{`${n(e.scf, 8)} Eh`}</Row>}
            {!!e.dispersion && <Row label={t("quantum.result.dispersionEnergy")}>{`${n(e.dispersion, 8)} Eh`}</Row>}
            {!!e.correlation && <Row label={correlationLabel(e, t, i18n.language)}>{`${n(e.correlation, 8)} Eh`}</Row>}
            {!!e.triples && <Row label={t("quantum.result.triples")}>{`${n(e.triples, 8)} Eh`}</Row>}
            {frontier?.homo && (
              <Row label={t("quantum.result.homo")} testId="qc-homo">
                {level(frontier.homo)}
              </Row>
            )}
            {frontier?.lumo && (
              <Row label={t("quantum.result.lumo")} testId="qc-lumo">
                {level(frontier.lumo)}
              </Row>
            )}
            {frontier?.gapEv !== undefined && (
              <Row label={t("quantum.result.gap")} testId="qc-gap">
                {`${n(frontier.gapEv, 3)} eV`}
              </Row>
            )}
            {result.multipoles && (
              <Row label={t("quantum.result.dipole")}>{`${n(result.multipoles.dipoleTotal, 4)} D (${formatNumberList(result.multipoles.dipole.map((v) => n(v, 4)), i18n.language)})`}</Row>
            )}
            {result.polarizability && (
              <Row label={t("quantum.result.polarizability")}>{`${n(result.polarizability.isotropic, 3)} a.u. · ${n(result.polarizability.isotropicA3, 3)} Å³`}</Row>
            )}
          </tbody>
        </table>
      </section>
      {result.timings && Object.keys(result.timings).length > 0 && (
        <section className="lg:col-span-2">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{t("quantum.result.timings")}</h3>
          <p className="font-mono text-2xs text-ink-3">
            {Object.entries(result.timings)
              .map(([k, v]) => `${t(`quantum.timing.${k}`, { defaultValue: k })} ${n(v, 1)} s`)
              .join(" · ")}
          </p>
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------ orbitals */

const ORBITAL_COLORS = { positive: "#2f6fdf", negative: "#d9483b" };

function Orbitals({ result, onSurfaces }: { result: QcResult; onSurfaces: (s: ViewerSurface[]) => void }) {
  const { t, i18n } = useTranslation();
  const pushToast = useApp((s) => s.pushToast);
  const orb = result.orbitals!;
  const [spin, setSpin] = useState<"alpha" | "beta">("alpha");
  const set = orb.unrestricted ? orb[spin] : orb;
  const homo = set.homo ?? -1;
  const [selected, setSelected] = useState<number>(Math.max(0, homo));
  const [kind, setKind] = useState<SurfaceKind>("orbital");
  const [iso, setIso] = useState<number>(DEFAULT_ISO.orbital);
  const [opacity, setOpacity] = useState(0.8);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [range, setRange] = useState<[number, number] | null>(null);
  const job = useRef<AbortController | null>(null);

  const label = (i: number) => (i === homo ? "HOMO" : i === homo + 1 ? "LUMO" : i < homo ? `HOMO−${homo - i}` : `LUMO+${i - homo - 1}`);
  const listed = set.energies.map((e, i) => ({ e, i, occ: set.occupations[i] ?? 0 })).filter((o) => o.i >= homo - 8 && o.i <= homo + 9);

  useEffect(() => {
    if (!shown || !result.checkpoint) {
      onSurfaces([]);
      setBusy(false);
      return;
    }
    job.current?.abort();
    const ctl = new AbortController();
    job.current = ctl;
    setBusy(true);
    buildSurfaces({ checkpoint: result.checkpoint, kind, orbital: selected, spin, iso, opacity, colors: ORBITAL_COLORS }, { signal: ctl.signal })
      .then((out) => {
        if (ctl.signal.aborted) return;
        onSurfaces(out.surfaces);
        setRange(out.range ?? null);
      })
      .catch((err) => {
        if (!ctl.signal.aborted) {
          pushToast({ tone: "danger", title: t("quantum.surfaceFailed"), body: errorText(err) });
          setShown(false);
        }
      })
      .finally(() => !ctl.signal.aborted && setBusy(false));
    return () => ctl.abort();
  }, [shown, kind, selected, spin, iso, opacity, result.checkpoint, onSurfaces, pushToast, t]);

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
      <div>
        {orb.unrestricted && (
          <div className="mb-3">
            <Segmented label={t("quantum.spin")} value={spin} onChange={setSpin} size="sm" options={[{ value: "alpha", label: "α" }, { value: "beta", label: "β" }]} />
          </div>
        )}
        <Table head={["#", t("quantum.result.orbital"), "Eh", "eV", t("quantum.result.occupation")]}>
          {listed
            .slice()
            .reverse()
            .map((o) => (
              <tr
                key={o.i}
                onClick={() => {
                  setSelected(o.i);
                  setKind("orbital");
                  setIso(DEFAULT_ISO.orbital);
                }}
                className={cx("cursor-pointer border-t border-line hover:bg-surface-2", selected === o.i && kind === "orbital" && "bg-accent-soft")}
                data-testid={`qc-orbital-${o.i}`}
              >
                <td className="px-3 py-1 font-mono text-ink-3">{o.i + 1}</td>
                <td className={cx("px-3 py-1 text-end", (o.i === homo || o.i === homo + 1) && "font-semibold text-ink")}>{label(o.i)}</td>
                <td className="px-3 py-1 text-end font-mono text-ink">{formatNumber(o.e, i18n.language, 5, true)}</td>
                <td className="px-3 py-1 text-end font-mono text-ink-2">{formatNumber(o.e * HARTREE_EV, i18n.language, 3, true)}</td>
                <td className="px-3 py-1 text-end font-mono text-ink-2">{formatNumber(o.occ, i18n.language, 1)}</td>
              </tr>
            ))}
        </Table>
        {set.gapEv !== undefined && <p className="mt-2 text-2xs text-ink-3">{t("quantum.result.gapLine", { gap: formatNumber(set.gapEv, i18n.language, 3, true) })}</p>}
      </div>
      <aside className="space-y-3" data-testid="qc-surface-controls">
        {!result.checkpoint ? (
          <p className="text-2xs leading-4 text-ink-3">{result.imported ? t("quantum.noSurfacesImported") : t("quantum.noSurfaces")}</p>
        ) : (
          <>
            <Segmented
              label={t("quantum.surface")}
              value={kind}
              size="sm"
              onChange={(k) => {
                setKind(k);
                setIso(k === "orbital" ? DEFAULT_ISO.orbital : DEFAULT_ISO.density);
              }}
              options={(["orbital", "density", "potential"] as const).map((k) => ({ value: k, label: t(`quantum.surfaceKind.${k}`) }))}
            />
            <p className="text-2xs leading-4 text-ink-3">{kind === "orbital" ? t("quantum.surfaceOrbital", { name: label(selected), number: selected + 1 }) : t(`quantum.surfaceHint.${kind}`)}</p>
            <Field label={t("quantum.isovalue")} htmlFor="qc-iso">
              <input
                id="qc-iso"
                type="range"
                min={Math.log10(ISO_RANGE[kind === "orbital" ? "orbital" : "density"][0])}
                max={Math.log10(ISO_RANGE[kind === "orbital" ? "orbital" : "density"][1])}
                step={0.01}
                value={Math.log10(iso)}
                onChange={(e) => setIso(Number((10 ** Number(e.target.value)).toPrecision(2)))}
                className="w-full accent-[hsl(var(--accent))]"
              />
            </Field>
            <p className="-mt-2 font-mono text-2xs text-ink-3">{formatPlain(iso, i18n.language)}</p>
            <Field label={t("quantum.opacity")} htmlFor="qc-opacity">
              <input id="qc-opacity" type="range" min={0.2} max={1} step={0.05} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} className="w-full accent-[hsl(var(--accent))]" />
            </Field>
            <Button
              variant={shown ? "secondary" : "primary"}
              size="sm"
              className="w-full"
              icon={busy ? <Loader2 className="size-3.5 animate-spin" /> : shown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              onClick={() => setShown(!shown)}
              data-testid="qc-surface-toggle"
            >
              {shown ? t("quantum.hideSurface") : t("quantum.showSurface")}
            </Button>
            {kind === "potential" && range && shown && (
              <div>
                <div className="h-2 rounded-full" style={{ background: "linear-gradient(to right, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff)" }} />
                <div className="mt-1 flex justify-between font-mono text-2xs text-ink-3">
                  <span>{formatNumber(range[0], i18n.language, 4)}</span>
                  <span>0</span>
                  <span>{formatNumber(range[1], i18n.language, 4)}</span>
                </div>
                <p className="mt-1 text-2xs text-ink-3">{t("quantum.potentialUnit")}</p>
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------------------------ vibrations */

function Vibrations({ result, onAnimate }: { result: QcResult; onAnimate: (d: number[][] | null) => void }) {
  const { t, i18n } = useTranslation();
  const vib = result.vibrations!;
  const [mode, setMode] = useState<number | null>(null);
  const [scale, setScale] = useState(1);
  const [hwhm, setHwhm] = useState(10);
  const [raman, setRaman] = useState<"activity" | "intensity">("activity");
  const [laser, setLaser] = useState(532);
  const n = (v: number, d: number) => formatNumber(v, i18n.language, d, true);

  useEffect(() => {
    onAnimate(mode !== null && vib.displacements ? vib.displacements[mode] ?? null : null);
  }, [mode, vib.displacements, onAnimate]);

  const irLines = useMemo(() => modeLines(vib.frequencies, vib.ir, scale), [vib, scale]);
  const ramanLines = useMemo(() => {
    const lines = modeLines(vib.frequencies, vib.raman, scale);
    return raman === "intensity" ? ramanIntensities(lines, laser, result.thermochemistry?.temperature ?? 298.15) : lines;
  }, [vib, scale, raman, laser, result.thermochemistry?.temperature]);
  // Both spectra run over the same wavenumbers: far enough for every real mode, and through each one's centre.
  const grid = useMemo(() => {
    const bands = vib.frequencies.map((f) => f * scale).filter((f) => f > 0);
    const [from, to] = vibrationalRange(bands, hwhm);
    return curveGrid(from, to, aroundLines(bands, hwhm));
  }, [vib.frequencies, scale, hwhm]);
  const ir = useMemo(() => irSpectrum(irLines, grid, hwhm), [irLines, grid, hwhm]);
  const ramanCurve = useMemo(() => broaden(ramanLines, grid, (x, x0) => unitLorentzian(x, x0, hwhm)), [ramanLines, grid, hwhm]);

  return (
    <div className="space-y-5">
      {vib.imaginary > 0 && (
        <p className="rounded bg-warning-soft px-3 py-2 text-xs text-warning" data-testid="qc-imaginary">
          {result.jobType === "ts" && vib.imaginary === 1 ? t("quantum.oneImaginary") : t("quantum.imaginary", { count: vib.imaginary })}
        </p>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t("quantum.scale")} htmlFor="qc-vib-scale">
          <NumberField id="qc-vib-scale" step={0.001} limit={SPECTRUM_LIMITS.scale} className="w-28" value={scale} onChange={setScale} />
        </Field>
        <Field label={t("quantum.lineWidth")} htmlFor="qc-vib-width">
          <NumberField id="qc-vib-width" step={1} limit={SPECTRUM_LIMITS.lineWidth} className="w-28" value={hwhm} onChange={setHwhm} />
        </Field>
      </div>
      {vib.ir && (
        <section>
          <h3 className="mb-2 text-xs font-semibold text-ink">{t("quantum.irSpectrum")}</h3>
          <SpectrumPlot
            x={grid}
            y={ir}
            sticks={irLines}
            xLabel={t("quantum.wavenumber")}
            yLabel={t("quantum.epsilon")}
            invertX
            selected={mode}
            onPick={(i) => setMode(mode === i ? null : i)}
            stickTitle={(l) => `${n(l.x, 1)} cm⁻¹ · ${n(l.y, 2)} km/mol`}
            testId="qc-ir"
          />
        </section>
      )}
      {vib.raman && (
        <section>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-ink">{t("quantum.ramanSpectrum")}</h3>
            <div className="flex items-center gap-2">
              <Segmented label={t("quantum.ramanQuantity")} value={raman} onChange={setRaman} size="sm" options={[{ value: "activity", label: t("quantum.ramanActivity") }, { value: "intensity", label: t("quantum.ramanIntensity") }]} />
              {raman === "intensity" && (
                <NumberField aria-label={t("quantum.laser")} limit={SPECTRUM_LIMITS.laser} className="h-7 w-24" value={laser} onChange={setLaser} />
              )}
            </div>
          </div>
          <SpectrumPlot
            x={grid}
            y={ramanCurve}
            sticks={ramanLines}
            sticksOnAxis
            stickTitle={(l) => `${n(l.x, 1)} cm⁻¹ · ${raman === "activity" ? `${n(l.y, 2)} Å⁴/amu` : n(l.y, 1)}`}
            xLabel={t("quantum.ramanShift")}
            yLabel={raman === "activity" ? t("quantum.ramanActivityUnit") : t("quantum.ramanIntensityUnit")}
            invertX
            selected={mode}
            onPick={(i) => setMode(mode === i ? null : i)}
            testId="qc-raman"
          />
        </section>
      )}
      <Table
        head={[
          "#",
          "cm⁻¹",
          vib.ir ? "IR km/mol" : null,
          vib.raman ? "Raman Å⁴/amu" : null,
          vib.depolarPlane ? t("quantum.depolarisation") : null,
          vib.reducedMasses ? t("quantum.reducedMass") : null,
          vib.forceConstants ? t("quantum.forceConstant") : null,
          "",
        ].filter((h) => h !== null)}
      >
        {vib.frequencies.map((f, i) => (
          <tr key={i} className={cx("border-t border-line", mode === i && "bg-accent-soft")} data-testid={`qc-mode-${i}`}>
            <td className="px-3 py-1 font-mono text-ink-3">{i + 1}</td>
            <td className={cx("px-3 py-1 text-end font-mono", f < 0 ? "text-danger" : "text-ink")}>{f < 0 ? `${n(-f * scale, 2)}i` : n(f * scale, 2)}</td>
            {vib.ir && <td className="px-3 py-1 text-end font-mono text-ink-2">{n(vib.ir[i] ?? 0, 4)}</td>}
            {vib.raman && <td className="px-3 py-1 text-end font-mono text-ink-2">{n(vib.raman[i] ?? 0, 4)}</td>}
            {vib.depolarPlane && <td className="px-3 py-1 text-end font-mono text-ink-2">{n(vib.depolarPlane[i] ?? 0, 4)}</td>}
            {vib.reducedMasses && <td className="px-3 py-1 text-end font-mono text-ink-2">{n(vib.reducedMasses[i] ?? 0, 4)}</td>}
            {vib.forceConstants && <td className="px-3 py-1 text-end font-mono text-ink-2">{n(vib.forceConstants[i] ?? 0, 4)}</td>}
            <td className="px-3 py-1 text-end">
              {vib.displacements && (
                <Button size="sm" variant={mode === i ? "primary" : "ghost"} onClick={() => setMode(mode === i ? null : i)}>
                  {mode === i ? t("results.stop") : t("results.animate")}
                </Button>
              )}
            </td>
          </tr>
        ))}
      </Table>
      {vib.lowFrequencies && vib.lowFrequencies.length > 0 && (
        <p className="text-2xs leading-4 text-ink-3">{t("quantum.lowFrequencies", { values: formatNumberList(vib.lowFrequencies.map((v) => n(v, 2)), i18n.language) })}</p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------ excited states */

function ExcitedStates({ result }: { result: QcResult }) {
  const { t, i18n } = useTranslation();
  const states = result.excitedStates!;
  const [sigma, setSigma] = useState(0.4);
  const [axis, setAxis] = useState<"nm" | "ev">("nm");
  const n = (v: number, d: number) => formatNumber(v, i18n.language, d, true);
  const lines = useMemo(() => stateLines(states), [states]);
  const curve = useMemo(() => uvVisCurve(lines, sigma, axis), [lines, sigma, axis]);
  const sticks: Line[] = lines.map((l) => ({ ...l, x: axis === "nm" ? 1e7 / l.x : l.x / EV_CM }));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t("quantum.bandWidth")} htmlFor="qc-uv-sigma">
          <NumberField id="qc-uv-sigma" step={0.05} limit={SPECTRUM_LIMITS.bandWidth} className="w-28" value={sigma} onChange={setSigma} />
        </Field>
        <Segmented
          label={t("quantum.energyUnit")}
          value={axis}
          onChange={setAxis}
          size="sm"
          options={[
            { value: "nm", label: "nm" },
            { value: "ev", label: "eV" },
          ]}
        />
        <p className="pb-2 text-2xs text-ink-3">{result.excitedStatesMethod}</p>
      </div>
      <SpectrumPlot
        x={curve.x}
        y={curve.y}
        sticks={sticks}
        xLabel={axis === "nm" ? t("quantum.wavelength") : "E (eV)"}
        yLabel={t("quantum.epsilon")}
        testId="qc-uvvis"
        stickTitle={(l) => `${axis === "nm" ? `${n(l.x, 1)} nm` : `${n(l.x, 3)} eV`} · f = ${n(l.y, 4)}`}
      />
      <Table head={["#", "eV", "nm", "f", t("quantum.result.multiplicity"), t("quantum.transitions")]}>
        {states.map((s, i) => (
          <tr key={i} className="border-t border-line align-top">
            <td className="px-3 py-1 font-mono text-ink-3">{i + 1}</td>
            <td className="px-3 py-1 text-end font-mono text-ink">{n(s.energyEv, 4)}</td>
            <td className="px-3 py-1 text-end font-mono text-ink">{s.wavelengthNm ? n(s.wavelengthNm, 2) : "—"}</td>
            <td className="px-3 py-1 text-end font-mono text-ink-2">{n(s.oscillator, 4)}</td>
            <td className="px-3 py-1 text-end text-ink-2">{s.label || (s.multiplicity ? t(`quantum.spinName.${s.multiplicity}`) : "—")}</td>
            <td className="px-3 py-1 text-end font-mono text-2xs text-ink-3">
              {s.transitions
                .slice()
                .sort((a, b) => Math.abs(b.coefficient) - Math.abs(a.coefficient))
                .slice(0, 4)
                .map((tr) => `${tr.from}${tr.spin ?? ""}${tr.deexcitation ? "<-" : "->"}${tr.to}${tr.spin ?? ""} ${n(tr.coefficient, 5)}`)
                .join("\n")}
            </td>
          </tr>
        ))}
      </Table>
      <p className="text-2xs leading-4 text-ink-3">{t("quantum.uvHint", { evcm: Math.round(EV_CM) })}</p>
    </div>
  );
}

/* ------------------------------------------------------------------------------ NMR */

function Nmr({ result }: { result: QcResult }) {
  const { t, i18n } = useTranslation();
  const nmr = result.nmr!;
  const elements = useMemo(() => [...new Set(nmr.atoms.filter((a) => a.shift !== null).map((a) => a.symbol))], [nmr]);
  const [element, setElement] = useState(elements.includes("H") ? "H" : elements[0] ?? "");
  const [group, setGroup] = useState(true);
  const defaults = nmrDefaults(element);
  const peaks = useMemo(() => nmrPeaks(nmr.atoms, element, group ? defaults.tolerance : 0), [nmr, element, group, defaults.tolerance]);
  const curve = useMemo(() => {
    if (peaks.length === 0) return null;
    const shifts = peaks.map((p) => p.shift);
    const pad = Math.max(1, (Math.max(...shifts) - Math.min(...shifts)) * 0.15);
    const x = curveGrid(Math.min(...shifts) - pad, Math.max(...shifts) + pad, aroundLines(shifts, defaults.hwhm));
    const lines = peaks.map((p, index) => ({ x: p.shift, y: p.atoms.length, index }));
    return { x, y: broaden(lines, x, (v, v0) => unitLorentzian(v, v0, defaults.hwhm)), lines };
  }, [peaks, defaults.hwhm]);
  const n = (v: number, d: number) => formatNumber(v, i18n.language, d, true);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        {elements.length > 0 && <Segmented label={t("quantum.nucleus")} value={element} onChange={setElement} size="sm" options={elements.map((el) => ({ value: el, label: el }))} />}
        <div className="w-60">
          <Switch id="qc-nmr-group" label={t("quantum.groupEquivalent")} checked={group} onChange={setGroup} />
        </div>
      </div>
      {nmr.reference ? (
        <p className="text-2xs leading-4 text-ink-3">
          {t("quantum.nmrReference", {
            level: nmr.reference.level,
            compounds: Object.entries(nmr.reference.compounds)
              .map(([el, c]) => `${el}: ${c}`)
              .join(" · "),
          })}
        </p>
      ) : (
        <p className="text-2xs leading-4 text-ink-3">{t("quantum.nmrNoReference")}</p>
      )}
      {curve && <SpectrumPlot x={curve.x} y={curve.y} sticks={curve.lines} sticksOnAxis xLabel={t("quantum.shiftPpm")} yLabel={t("quantum.relative")} invertX testId="qc-nmr-spectrum" stickTitle={(l) => `${n(l.x, 2)} ppm · ${l.y}`} />}
      {peaks.length > 0 && (
        <Table head={[t("quantum.shiftPpm"), t("quantum.nuclei"), t("quantum.atomNumbers")]}>
          {peaks.map((p, i) => (
            <tr key={i} className="border-t border-line">
              <td className="px-3 py-1 font-mono text-ink">{n(p.shift, 2)}</td>
              <td className="px-3 py-1 text-end font-mono text-ink-2">{p.atoms.length}</td>
              <td className="px-3 py-1 text-end font-mono text-ink-3">{p.atoms.map((a) => a + 1).join(", ")}</td>
            </tr>
          ))}
        </Table>
      )}
      <Table head={[t("quantum.atom"), t("quantum.isotropic"), t("quantum.anisotropy"), t("quantum.shiftPpm")]}>
        {nmr.atoms.map((a) => (
          <tr key={a.atom} className="border-t border-line">
            <td className="px-3 py-1 font-mono text-ink">{`${a.symbol}${a.atom + 1}`}</td>
            <td className="px-3 py-1 text-end font-mono text-ink">{n(a.isotropic, 4)}</td>
            <td className="px-3 py-1 text-end font-mono text-ink-2">{a.anisotropy !== undefined ? n(a.anisotropy, 4) : "—"}</td>
            <td className="px-3 py-1 text-end font-mono text-ink-2">{a.shift !== null ? n(a.shift, 2) : "—"}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

/* ------------------------------------------------------------------------------ charges */

function Charges({ result }: { result: QcResult }) {
  const { t, i18n } = useTranslation();
  const ch = result.charges!;
  const columns: [string, readonly number[]][] = [];
  if (ch.mulliken) columns.push([t("quantum.chargeScheme.mulliken"), ch.mulliken]);
  if (ch.lowdin) columns.push([t("quantum.chargeScheme.lowdin"), ch.lowdin]);
  if (ch.npa) columns.push([t("quantum.chargeScheme.npa"), ch.npa]);
  if (ch.chelpg) columns.push([t("quantum.chargeScheme.chelpg"), ch.chelpg.charges]);
  if (ch.mk) columns.push([t("quantum.chargeScheme.mk"), ch.mk.charges]);
  if (ch.hirshfeld) columns.push([t("quantum.chargeScheme.hirshfeld"), ch.hirshfeld]);
  if (ch.cm5) columns.push([t("quantum.chargeScheme.cm5"), ch.cm5]);
  const n = (v: number, d: number) => formatNumber(v, i18n.language, d, true);
  const fits = [ch.chelpg && ["chelpg", ch.chelpg] as const, ch.mk && ["mk", ch.mk] as const].filter(Boolean) as (readonly ["chelpg" | "mk", NonNullable<typeof ch.chelpg>])[];
  return (
    <div className="space-y-5">
      <Table head={[t("quantum.atom"), ...columns.map(([name]) => name)]}>
        {result.symbols.map((s, i) => (
          <tr key={i} className="border-t border-line">
            <td className="px-3 py-1 font-mono text-ink">{`${s}${i + 1}`}</td>
            {columns.map(([name, values]) => (
              <td key={name} className={cx("px-3 py-1 text-end font-mono", (values[i] ?? 0) < 0 ? "text-info" : "text-ink")}>
                {n(values[i] ?? 0, 4)}
              </td>
            ))}
          </tr>
        ))}
        <tr className="border-t border-line-strong">
          <td className="px-3 py-1 text-ink-3">{t("quantum.sum")}</td>
          {columns.map(([name, values]) => (
            <td key={name} className="px-3 py-1 text-end font-mono text-ink-3">
              {n(values.reduce((a, b) => a + b, 0), 4)}
            </td>
          ))}
        </tr>
      </Table>
      {fits.map(([key, fit]) =>
        fit.points !== undefined ? (
          <p key={key} className="text-2xs text-ink-3">
            {t("quantum.espFit", { scheme: t(`quantum.chargeScheme.${key}`), points: fit.points, rms: n(fit.rms ?? 0, 5), rrms: n(fit.rrms ?? 0, 4) })}
          </p>
        ) : null,
      )}
      {result.bondOrders && result.bondOrders.length > 0 && (
        <section>
          <h3 className="mb-2 text-xs font-semibold text-ink">{t("quantum.bondOrders")}</h3>
          <Table head={[t("quantum.bond"), t("quantum.order")]}>
            {result.bondOrders.map(([a, b, o]) => (
              <tr key={`${a}-${b}`} className="border-t border-line">
                <td className="px-3 py-1 font-mono text-ink">{`${result.symbols[a]}${a + 1}–${result.symbols[b]}${b + 1}`}</td>
                <td className="px-3 py-1 text-end font-mono text-ink">{n(o, 3)}</td>
              </tr>
            ))}
          </Table>
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------ thermochemistry */

function Thermo({ result }: { result: QcResult }) {
  const { t, i18n } = useTranslation();
  const th = result.thermochemistry!;
  const n = (v: number | undefined, d: number) => (v === undefined ? "—" : formatNumber(v, i18n.language, d, true));
  const kcal = (v: number | undefined) => (v === undefined ? "" : ` (${formatNumber(v * HARTREE_KCAL, i18n.language, 2, true)} kcal/mol)`);
  const entries: [string, number | undefined, boolean][] = [
    ["zeroPoint", th.zeroPointCorrection, true],
    ["thermalEnergyCorr", th.thermalEnergyCorrection, true],
    ["enthalpyCorr", th.thermalEnthalpyCorrection, true],
    ["gibbsCorr", th.thermalGibbsCorrection, true],
    ["sumZeroPoint", th.sumZeroPoint, false],
    ["sumThermal", th.sumThermalEnergy, false],
    ["sumEnthalpy", th.sumEnthalpy, false],
    ["sumGibbs", th.sumGibbs, false],
    ["gibbsQuasi", th.gibbsQuasiRRHO, false],
  ];
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section>
        <p className="mb-2 text-2xs text-ink-3">
          {t("quantum.thermoConditions", { temperature: n(th.temperature, 2), pressure: n(th.pressure, 5), scale: n(th.frequencyScale ?? 1, 4) })}
          {th.pointGroup ? ` · ${t("quantum.thermoSymmetry", { group: th.pointGroup, sigma: th.symmetryNumber ?? 1 })}` : ""}
        </p>
        <table className="w-full">
          <tbody>
            {entries
              .filter(([, v]) => v !== undefined)
              .map(([key, v, corr]) => (
                <Row key={key} label={t(`quantum.thermoRow.${key}`)}>
                  {`${n(v, 6)} Eh${corr ? kcal(v) : ""}`}
                </Row>
              ))}
          </tbody>
        </table>
      </section>
      {th.entropy && (
        <section>
          <Table head={["", t("quantum.thermoE"), t("quantum.thermoCv"), t("quantum.thermoS")]}>
            {(["total", "translational", "rotational", "vibrational", "electronic"] as const).map((k) => (
              // The engine gives the parts in kJ/mol and J/(mol K); the table shows them as Gaussian prints them.
              <tr key={k} className="border-t border-line" data-testid={`qc-thermo-${k}`}>
                <td className="px-3 py-1 text-ink-2">{t(`quantum.thermoPart.${k}`)}</td>
                <td className="px-3 py-1 text-end font-mono text-ink">{n(toCalories(th.thermalEnergy?.[k]), 3)}</td>
                <td className="px-3 py-1 text-end font-mono text-ink">{n(toCalories(th.heatCapacityCv?.[k]), 3)}</td>
                <td className="px-3 py-1 text-end font-mono text-ink">{n(toCalories(th.entropy?.[k]), 3)}</td>
              </tr>
            ))}
          </Table>
          <p className="mt-1 text-2xs text-ink-3">{t("quantum.thermoUnits")}</p>
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------ profiles */

function Profile({ result, onGeometry }: { result: QcResult; onGeometry: (c: number[][] | null) => void }) {
  const { t, i18n } = useTranslation();
  const { unit, setUnit } = useEnergyUnit();
  const [point, setPoint] = useState<number | null>(null);
  const data = useMemo(() => {
    if (result.scan) {
      const pts = result.scan.points;
      const rel = relativeEnergies(pts.map((p) => p.energy), unit.factor);
      const kind = result.scan.coordinate.type;
      return {
        xLabel: `${t(`quantum.coordinateType.${kind}`)} ${result.scan.coordinate.atoms.join("-")} (${kind === "distance" ? "Å" : "°"})`,
        points: pts.map((p, i) => [p.value, rel[i]!] as [number, number]),
        geometries: pts.map((p) => p.coordinates),
      };
    }
    if (result.irc) {
      const rel = relativeEnergies(result.irc.energies, unit.factor);
      return { xLabel: t("quantum.reactionCoordinate"), points: result.irc.reactionCoordinate.map((s, i) => [s, rel[i]!] as [number, number]), geometries: result.irc.coordinates };
    }
    const opt = result.optimization;
    if (opt?.energies) {
      const rel = relativeEnergies(opt.energies, unit.factor);
      return { xLabel: t("quantum.step"), points: rel.map((v, i) => [i + 1, v] as [number, number]), geometries: opt.coordinates ?? [] };
    }
    return null;
  }, [result, unit, t]);
  useEffect(() => {
    onGeometry(point !== null && data ? data.geometries[point] ?? null : null);
  }, [point, data, onGeometry]);
  if (!data) return null;
  // The point whose structure the result itself holds: the transition state of an IRC, else the last one.
  const resting = result.irc ? result.irc.transitionStateIndex : data.points.length - 1;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented label={t("quantum.energyUnit")} value={unit.id} onChange={setUnit} size="sm" options={ENERGY_UNITS.map((u) => ({ value: u.id, label: u.label }))} />
        {result.optimization && (
          <Badge tone={result.optimization.converged ? "success" : "warning"}>{result.optimization.converged ? t("quantum.result.converged") : t("quantum.result.notConverged")}</Badge>
        )}
      </div>
      <LineChart series={[{ name: "E", points: data.points, tone: "accent" }]} points selected={point ?? resting} wholeX={!result.scan && !result.irc} xLabel={data.xLabel} yLabel={t("quantum.relativeEnergy", { unit: unit.label })} />
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={0}
          max={Math.max(0, data.points.length - 1)}
          value={point ?? resting}
          onChange={(e) => setPoint(Number(e.target.value))}
          className="flex-1 accent-[hsl(var(--accent))]"
          aria-label={t("quantum.showPoint")}
          data-testid="qc-profile-slider"
        />
        <span className="w-48 text-end font-mono text-2xs text-ink-3">
          {(() => {
            const p = data.points[point ?? resting];
            return p ? `${formatNumber(p[0], i18n.language, 3)} · ${formatNumber(p[1], i18n.language, unit.digits, true)} ${unit.label}` : "";
          })()}
        </span>
        {point !== null && (
          <Button size="sm" variant="ghost" onClick={() => setPoint(null)}>
            {result.irc ? t("quantum.showTransitionState") : t("quantum.showFinal")}
          </Button>
        )}
      </div>
      <p className="text-2xs leading-4 text-ink-3">{t("quantum.profileHint")}</p>
    </div>
  );
}

/* ------------------------------------------------------------------------------ log */

export function Log({ lines, live = false }: { lines: readonly string[]; live?: boolean }) {
  const { t } = useTranslation();
  const pushToast = useApp((s) => s.pushToast);
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (live && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines, live]);
  return (
    <div className="space-y-2">
      <div className="flex justify-end">
        <Button
          size="sm"
          variant="ghost"
          icon={<Copy className="size-3.5" />}
          onClick={() => {
            // No clipboard (an insecure page, an older web view) or no permission: say so, rather than nothing.
            const copied = navigator.clipboard?.writeText(lines.join("\n")) ?? Promise.reject(new Error("no clipboard"));
            void copied.then(
              () => pushToast({ tone: "success", title: t("quantum.logCopied") }),
              () => pushToast({ tone: "danger", title: t("quantum.logCopyFailed") }),
            );
          }}
        >
          {t("quantum.copyLog")}
        </Button>
      </div>
      <pre ref={box} className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded bg-surface-2 p-3 font-mono text-2xs leading-4 text-ink-2 hairline" data-testid={live ? "qc-live-log" : "qc-log"}>
        {lines.join("\n")}
      </pre>
    </div>
  );
}

export function useLiveLog() {
  return useQuantum((s) => s.log);
}
