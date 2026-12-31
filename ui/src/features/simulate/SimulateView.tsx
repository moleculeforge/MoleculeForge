/** Simulation engine dashboard (spec 7.8): run real local computations and read every property. */
import * as Tabs from "@radix-ui/react-tabs";
import i18next from "i18next";
import { Activity, Atom, Cpu, Download, FlaskConical, Gauge, Play, Square, Thermometer, Waves } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Formula } from "@/design-system/formula";
import { NumberField } from "@/design-system/number-field";
import { Badge, Button, EmptyState, Field, Panel, PanelHeader, ProgressBar, Segmented, Switch, cx, inputClass } from "@/design-system/primitives";
import { Quantity } from "@/design-system/quantity";
import { api, type LibraryItem } from "@/ipc/api";
import { RpcError } from "@/ipc/client";
import type { PropertyValue, SimulationResult } from "@/ipc/schema";
import { IS_LITE } from "@/lib/edition";
import { errorText } from "@/lib/errors";
import { saveFile } from "@/lib/files";
import { formatNumber, formatPercent } from "@/lib/i18n";
import { formulaOf, sameStructure } from "@/lib/molecule";
import { progressText } from "@/lib/progress";
import { warningLines } from "@/lib/warnings";
import { useApp } from "@/state/app";
import { useEditor } from "@/state/editor";
import { useSimulation } from "@/state/simulation";
import { DesktopOnly } from "../../app/LiteNotice";
import { Viewer3D } from "../canvas/Viewer3D";
import { LineChart, type LevelSet, OrbitalLevels } from "./charts";
import { IrSpectrum } from "./IrSpectrum";
import { exportFileName, resultToCsv, resultToJson } from "./export";
import { type Job, overviewExtras, resultMethodName } from "./labels";
import { HelpButton } from "../manual/HelpButton";

const METHODS = ["auto", "MMFF94", "MMFF94s", "UFF", "GFN-FF", "GFN2-xTB"];
/** What a dynamics run takes here: a temperature in kelvin, and whole steps of 1 fs (the engine allows more of both). */
const MD_LIMITS = {
  temperature: { min: 10, max: 2000 },
  steps: { min: 1000, max: 1_000_000, integer: true },
} as const;
/** MoleculeForge Lite minimises with OpenChemLib's MMFF94/MMFF94s; the rest need the desktop engines. */
const LITE_METHODS = new Set(["auto", "MMFF94", "MMFF94s"]);

const GROUPS: { id: string; icon: ReactNode; keys: string[] }[] = [
  { id: "identity", icon: <Atom className="size-4" />, keys: ["formula", "molecularWeight", "exactMass", "atomCount", "heavyAtomCount", "netCharge", "stereocenters", "rotationalSymmetryNumber"] },
  { id: "energetics", icon: <Gauge className="size-4" />, keys: ["potentialEnergy", "totalEnergy", "dftEnergy", "heatOfFormation", "heatOfFormationKcal", "ionizationPotential"] },
  { id: "electronic", icon: <Activity className="size-4" />, keys: ["homo", "lumo", "homoLumoGap", "dipoleMoment", "dipoleMomentPm7", "polarizability"] },
  { id: "shape", icon: <Square className="size-4" />, keys: ["sasa", "polarSasa", "molecularVolume", "radiusOfGyration", "rotationalConstants", "principalMoments"] },
  { id: "druglike", icon: <FlaskConical className="size-4" />, keys: ["logP", "tpsa", "hBondDonors", "hBondAcceptors", "rotatableBonds", "molarRefractivity", "ringCount", "aromaticRingCount", "fractionCsp3", "qed"] },
  { id: "thermo", icon: <Thermometer className="size-4" />, keys: ["zeroPointEnergy", "enthalpyCorrection", "entropy", "entropyQuasiRRHO", "heatCapacityCp", "gibbsCorrection", "enthalpy", "gibbsFreeEnergy", "imaginaryFrequencyCount"] },
];
const GROUPED = new Set(GROUPS.flatMap((g) => g.keys));

function PropertyCard({ name, pv }: { name: string; pv: PropertyValue }) {
  const { t, i18n } = useTranslation();
  const value = pv.value;
  let body: ReactNode;
  if (name === "formula" && typeof value === "string") {
    body = <Formula value={value} className="text-lg font-medium text-ink" />;
  } else if (Array.isArray(value) && value.every((v) => typeof v === "number")) {
    body = (
      <span className="font-mono text-sm text-ink">
        {(value as number[]).map((v) => formatNumber(v, i18n.language, 3, true)).join(" · ")} <span className="text-2xs text-ink-3">{pv.unit}</span>
      </span>
    );
  } else {
    body = <Quantity value={value} unit={pv.unit} method={pv.method} uncertainty={pv.uncertainty ?? null} emphasis />;
  }
  return (
    <div className="rounded bg-surface-2/60 p-3 hairline" data-testid={`prop-${name}`}>
      <p className="text-2xs text-ink-3">{t(`prop.${name}`, { defaultValue: name })}</p>
      <div className="mt-1">{body}</div>
      <p className="mt-1 line-clamp-2 text-2xs leading-4 text-ink-3">{pv.method}</p>
    </div>
  );
}

function RuleCard({ title, pv }: { title: string; pv?: PropertyValue }) {
  const { t } = useTranslation();
  if (!pv || typeof pv.value !== "object" || pv.value === null) return null;
  const data = pv.value as { checks: Record<string, boolean>; passes: boolean; violations?: number };
  return (
    <div className="rounded bg-surface-2/60 p-3 hairline" data-testid={`rule-${title}`}>
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-ink">{t(`results.rule.${title}`)}</p>
        <Badge tone={data.passes ? "success" : "danger"}>{data.passes ? t("results.passes") : t("results.fails")}</Badge>
      </div>
      <ul className="mt-2 space-y-1">
        {Object.entries(data.checks).map(([check, ok]) => (
          <li key={check} className="flex items-center justify-between text-xs">
            <span className="font-mono text-ink-2">{check}</span>
            <span className={ok ? "text-success" : "text-danger"}>{ok ? "✓" : "✗"}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-2xs text-ink-3">{pv.method}</p>
    </div>
  );
}

export function SimulateView() {
  const { t, i18n } = useTranslation();
  const doc = useEditor((s) => s.doc);
  const capabilities = useApp((s) => s.capabilities);
  const pushToast = useApp((s) => s.pushToast);
  const [job, setJob] = useState<Job>("properties");
  const [level, setLevel] = useState<"fast" | "standard" | "thorough">("standard");
  const [withMd, setWithMd] = useState(false);
  const [method, setMethod] = useState("auto");
  const [temperature, setTemperature] = useState(300);
  const [steps, setSteps] = useState(10000);
  const [receptorId, setReceptorId] = useState<string>("");
  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const running = useSimulation((s) => s.running);
  const preview = useSimulation((s) => s.preview);
  const stored = useSimulation((s) => s.result);
  const storedFor = useSimulation((s) => s.resultMolecule);
  const storedJob = useSimulation((s) => s.resultJob);
  const [mode, setMode] = useState<number | null>(null);

  useEffect(() => {
    api.libraryList({ limit: 400 }).then(
      (r) => setLibrary(r.items),
      // The receptors to dock into come from the library: if it cannot be listed, say so (read when it fails).
      (err: unknown) => useApp.getState().pushToast({ tone: "danger", title: i18next.t("library.loadFailed"), body: errorText(err) }),
    );
  }, []);

  const molecule = doc.molecule;
  // A result describes the structure it was computed for, and is shown only while that structure is open (an
  // edit, an undo or another molecule opened since has its own results to compute).
  const result = stored && storedFor && sameStructure(storedFor, molecule) ? stored : null;
  const ranJob = result ? storedJob : null;
  const shown = preview ?? result?.geometry ?? molecule;

  const run = async () => {
    if (molecule.atoms.length === 0 || useSimulation.getState().running) return;
    const ctl = new AbortController();
    const input = molecule;
    const store = useSimulation.getState();
    store.start(input, ctl, { job, level: IS_LITE ? "fast" : level });
    setMode(null);
    const onProgress = store.progress;
    try {
      let res: SimulationResult;
      if (job === "properties") res = await api.properties(input, IS_LITE ? "fast" : level, IS_LITE ? false : withMd, { signal: ctl.signal, onProgress });
      else if (job === "minimize") res = await api.minimize(input, method, { signal: ctl.signal, onProgress });
      else if (job === "md") res = await api.md(input, { temperatureK: temperature, steps, reportEvery: Math.max(10, Math.round(steps / 200)) }, { signal: ctl.signal, onProgress });
      else {
        const receptor = await api.libraryLoad(receptorId);
        res = await api.dock(receptor.molecule, input, 8, { signal: ctl.signal, onProgress });
      }
      useSimulation.getState().finish(res);
    } catch (err) {
      useSimulation.getState().finish(null);
      if (!(err instanceof RpcError && err.cancelled)) {
        pushToast({ tone: "danger", title: t("simulate.failed"), body: errorText(err) });
      }
    }
  };

  const exportResult = async (format: "json" | "csv") => {
    if (!result) return;
    try {
      const data = format === "json" ? resultToJson(result) : resultToCsv(result);
      const name = exportFileName(molecule.name, result.method, format);
      if (await saveFile(name, data, [{ name: format.toUpperCase(), extensions: [format] }])) pushToast({ tone: "success", title: t("simulate.exported", { name }) });
    } catch (err) {
      pushToast({ tone: "danger", title: t("io.exportFailed"), body: errorText(err) });
    }
  };

  const vibration = useMemo(() => {
    const modes = result?.data?.normalModes as { displacements: number[][][] } | undefined;
    return mode !== null && modes ? modes.displacements[mode] ?? null : null;
  }, [mode, result]);

  if (molecule.atoms.length === 0) {
    return (
      <div className="h-full">
        <EmptyState icon={<FlaskConical className="size-5" />} title={t("simulate.emptyTitle")} body={t("simulate.emptyBody")} action={<Button variant="primary" onClick={() => useApp.getState().setView("build")}>{t("simulate.goBuild")}</Button>} />
      </div>
    );
  }

  const props = result?.properties ?? {};
  const freq = props.vibrationalFrequencies?.value as number[] | undefined;
  const ir = props.irIntensities?.value as number[] | undefined;
  const orbitals = (result?.data?.orbitalsDft ?? result?.data?.orbitals) as (LevelSet & { beta?: LevelSet; method: string }) | undefined;
  const md = (result?.data?.timeSeries ?? (result?.data?.md as { timeSeries?: unknown } | undefined)?.timeSeries) as
    | { timePs: number[]; temperature: number[]; potential: number[]; kinetic: number[] }
    | undefined;
  const modes = result?.data?.modes as { mode: number; affinity: number; rmsdLowerBound: number; rmsdUpperBound: number }[] | undefined;
  const charges = props.gasteigerCharges?.value as (number | null)[] | undefined;
  const xtbCharges = props.partialChargesXtb?.value as number[] | undefined;
  const dftCharges = props.partialChargesMulliken?.value as number[] | undefined;
  const pka = props.pKaEstimates?.value as { group: string; groupId?: string; kind: string; pKa: number; uncertainty?: number; atoms: number[] }[] | undefined;
  const desktopOnlyJob = IS_LITE && (job === "md" || job === "dock");
  const n = (v: number, digits: number) => formatNumber(v, i18n.language, digits, true);
  const charge = (q: number | null | undefined) => (q === null || q === undefined ? "—" : n(q, 3));

  return (
    <div className="flex h-full min-h-0 max-md:flex-col max-md:overflow-y-auto">
      <aside className="flex w-[320px] shrink-0 flex-col gap-4 overflow-y-auto border-e border-line bg-surface-1 p-4 max-md:w-full max-md:overflow-visible max-md:border-b max-md:border-e-0 max-md:p-3">
        <div>
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-lg font-semibold text-ink">{t("simulate.title")}</h1>
            <HelpButton anchor="simulate" />
          </div>
          <p className="mt-0.5 text-xs text-ink-3">
            {molecule.name || t("inspector.untitled")} · <Formula value={molecule.formula || formulaOf(molecule)} />
          </p>
        </div>
        <Segmented
          label={t("simulate.job")}
          value={job}
          onChange={setJob}
          options={[
            { value: "properties", label: t("simulate.jobProperties") },
            { value: "minimize", label: t("simulate.jobMinimize") },
            { value: "md", label: t("simulate.jobMd") },
            { value: "dock", label: t("simulate.jobDock") },
          ]}
        />
        {job === "properties" && IS_LITE && <DesktopOnly feature="quantum" />}
        {job === "properties" && !IS_LITE && (
          <div className="space-y-3">
            <Field label={t("simulate.level")} htmlFor="level" hint={t(`simulate.levelHint.${level}`)}>
              <Segmented label={t("simulate.level")} value={level} onChange={setLevel} options={[
                { value: "fast", label: t("simulate.levelFast") },
                { value: "standard", label: t("simulate.levelStandard") },
                { value: "thorough", label: t("simulate.levelThorough") },
              ]} />
            </Field>
            <Switch id="with-md" label={t("simulate.includeMd")} checked={withMd} onChange={setWithMd} />
          </div>
        )}
        {job === "minimize" && (
          <Field label={t("simulate.method")} htmlFor="method">
            <select id="method" className={inputClass} value={method} onChange={(e) => setMethod(e.target.value)}>
              {METHODS.map((m) => (
                <option key={m} value={m} disabled={IS_LITE && !LITE_METHODS.has(m)}>
                  {m === "auto" ? t("simulate.auto") : IS_LITE && !LITE_METHODS.has(m) ? t("lite.methodDesktop", { method: m }) : m}
                </option>
              ))}
            </select>
          </Field>
        )}
        {desktopOnlyJob && <DesktopOnly feature={job === "md" ? "md" : "dock"} />}
        {job === "md" && !IS_LITE && (
          <div className="space-y-3">
            <Field label={t("simulate.temperature")} htmlFor="md-t" hint="K">
              <NumberField id="md-t" limit={MD_LIMITS.temperature} value={temperature} onChange={setTemperature} />
            </Field>
            <Field label={t("simulate.steps")} htmlFor="md-steps" hint={t("simulate.stepsHint", { ps: formatNumber(steps / 1000, i18n.language, 3) })}>
              <NumberField id="md-steps" limit={MD_LIMITS.steps} step={1000} value={steps} onChange={setSteps} />
            </Field>
          </div>
        )}
        {job === "dock" && !IS_LITE && (
          <Field label={t("simulate.receptor")} htmlFor="receptor" hint={t("simulate.receptorHint")}>
            <select id="receptor" className={inputClass} value={receptorId} onChange={(e) => setReceptorId(e.target.value)}>
              <option value="">{t("simulate.chooseReceptor")}</option>
              {library.map((item) => (
                <option key={item.id} value={item.id}>{item.name} ({item.formula})</option>
              ))}
            </select>
          </Field>
        )}
        {running ? (
          <div className="space-y-2" data-testid="sim-progress">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-ink">{t(`simulate.stage.${running.stage}`, { defaultValue: running.stage })}</span>
              <span className="font-mono text-ink-3">{formatPercent(running.percent / 100, i18n.language)}</span>
            </div>
            <ProgressBar value={running.percent} label={t("simulate.progress")} />
            <p className="truncate text-2xs text-ink-3" data-testid="sim-progress-detail">{progressText(running)}</p>
            <Button variant="secondary" icon={<Square className="size-3.5" />} onClick={() => useSimulation.getState().cancel()} className="w-full">
              {t("action.cancel")}
            </Button>
          </div>
        ) : desktopOnlyJob ? null : (
          <Button variant="primary" size="lg" icon={<Play className="size-4" />} onClick={() => void run()} disabled={job === "dock" && !receptorId} data-testid="run-simulation">
            {t("simulate.run")}
          </Button>
        )}
        <div className="mt-auto space-y-1 rounded bg-surface-2/70 p-3 text-2xs text-ink-3 hairline">
          <p className="flex items-center gap-1.5 font-medium text-ink-2"><Cpu className="size-3.5" />{t("simulate.hardware")}</p>
          {IS_LITE ? (
            <p>{capabilities?.cpu.logicalCores ? t("lite.hardware", { cores: capabilities.cpu.logicalCores }) : t("lite.hardwareUnknown")}</p>
          ) : (
            <>
              <p>
                {capabilities
                  ? capabilities.cpu.physicalCores
                    ? t("simulate.cpu", { cores: capabilities.cpu.physicalCores, threads: capabilities.selected.threads })
                    : t("simulate.threads", { threads: capabilities.selected.threads })
                  : "…"}
              </p>
              <p>{capabilities ? t("simulate.gpu", { platform: capabilities.selected.openmmPlatform ?? "CPU", llm: capabilities.selected.llmOffload.toUpperCase() }) : ""}</p>
            </>
          )}
          <p>{IS_LITE ? t("lite.offline") : t("simulate.offline")}</p>
        </div>
      </aside>

      <div className="min-w-0 flex-1 overflow-y-auto max-md:flex-none max-md:overflow-visible">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 p-5 max-md:gap-3 max-md:p-3 xl:grid-cols-[minmax(0,1fr)_420px]">
          <div className="space-y-4">
            {!result && !running && (
              <Panel className="p-8">
                <EmptyState icon={<Waves className="size-5" />} title={t("simulate.readyTitle")} body={t("simulate.readyBody")} />
              </Panel>
            )}
            {result && (
              <>
                <Panel>
                  <PanelHeader
                    title={t("simulate.resultTitle", { method: resultMethodName(ranJob, result, t) })}
                    subtitle={`${result.engine}${result.forceField ? ` · ${result.forceField}` : ""}${result.hamiltonian ? ` · ${result.hamiltonian}` : ""} · ${n(result.durationMs / 1000, 1)} s`}
                    actions={
                      <>
                        <Badge tone={result.converged ? "success" : "warning"}>{result.converged ? t("simulate.converged") : t("simulate.notConverged")}</Badge>
                        <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />} onClick={() => void exportResult("csv")}>CSV</Button>
                        <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />} onClick={() => void exportResult("json")}>JSON</Button>
                      </>
                    }
                  />
                  {result.warnings.length > 0 && (
                    <ul className="space-y-1 border-b border-line px-4 py-3" data-testid="simulation-warnings">
                      {warningLines("simWarning", result).map((w, i) => (
                        <li key={i} className="text-xs text-warning">{w}</li>
                      ))}
                    </ul>
                  )}
                  <Tabs.Root defaultValue="overview" className="p-4">
                    <Tabs.List className="mb-4 flex flex-wrap gap-1" aria-label={t("results.sections")}>
                      {["overview", "spectra", "charges", "dynamics", "docking"].map((tab) => (
                        <Tabs.Trigger key={tab} value={tab} className="rounded px-3 py-1.5 text-xs font-medium text-ink-3 hover:bg-surface-3 data-[state=active]:bg-surface-3 data-[state=active]:text-ink">
                          {t(`results.tab.${tab}`)}
                        </Tabs.Trigger>
                      ))}
                    </Tabs.List>
                    <Tabs.Content value="overview" className="space-y-5">
                      {GROUPS.map((group) => {
                        const entries = group.keys.filter((k) => props[k]);
                        if (entries.length === 0) return null;
                        return (
                          <section key={group.id}>
                            <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{group.icon}{t(`results.group.${group.id}`)}</h3>
                            <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2">
                              {entries.map((k) => <PropertyCard key={k} name={k} pv={props[k]!} />)}
                            </div>
                          </section>
                        );
                      })}
                      {(props.lipinski || props.veber) && (
                        <section>
                          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{t("results.group.rules")}</h3>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <RuleCard title="lipinski" pv={props.lipinski} />
                            <RuleCard title="veber" pv={props.veber} />
                          </div>
                        </section>
                      )}
                      {pka && pka.length > 0 && (
                        <section>
                          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{t("results.pka")}</h3>
                          <table className="w-full text-xs">
                            <tbody>
                              {pka.map((p, i) => (
                                <tr key={i} className="border-t border-line">
                                  <td className="py-1.5 text-ink">{p.groupId ? t(`pka.${p.groupId}`, { defaultValue: p.group }) : p.group}</td>
                                  <td className="py-1.5 text-ink-3">{t(`pka.kind.${p.kind}`)}</td>
                                  <td className="py-1.5 text-end font-mono text-ink">{n(p.pKa, 2)} ± {n(p.uncertainty ?? 1.5, 1)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          <p className="mt-1 text-2xs text-ink-3">{props.pKaEstimates?.method}</p>
                        </section>
                      )}
                      {Object.keys(props).filter((k) => k.startsWith("md.")).length > 0 && (
                        <section>
                          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{t("results.group.md")}</h3>
                          <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2">
                            {Object.keys(props).filter((k) => k.startsWith("md.")).map((k) => <PropertyCard key={k} name={k.slice(3)} pv={props[k]!} />)}
                          </div>
                        </section>
                      )}
                      {overviewExtras(props, ranJob, GROUPED).length > 0 && (
                        <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2">
                          {overviewExtras(props, ranJob, GROUPED).map((k) => <PropertyCard key={k} name={k} pv={props[k]!} />)}
                        </div>
                      )}
                    </Tabs.Content>
                    <Tabs.Content value="spectra" className="space-y-5">
                      {freq ? (
                        <section>
                          {/* With isotope labels the frequencies are recomputed without intensities (simWarning.isotopeIntensities):
                              the modes are still listed and animated, without a spectrum. */}
                          {ir ? (
                            <>
                              <h3 className="mb-2 text-xs font-semibold text-ink">{t("results.irSpectrum")}</h3>
                              <IrSpectrum frequencies={freq} intensities={ir} selected={mode} onPick={(i) => setMode(mode === i ? null : i)} />
                              <p className="mt-1 text-2xs text-ink-3">{props.vibrationalFrequencies?.method} · {t("results.broadening")}</p>
                            </>
                          ) : (
                            <>
                              <h3 className="mb-2 text-xs font-semibold text-ink">{t("prop.vibrationalFrequencies")}</h3>
                              <p className="text-2xs text-ink-3">{props.vibrationalFrequencies?.method}</p>
                            </>
                          )}
                          <div className="mt-3 max-h-56 overflow-auto rounded hairline">
                            <table className="w-full text-xs">
                              <thead className="sticky top-0 bg-surface-2 text-ink-3">
                                <tr>
                                  <th className="px-3 py-1.5 text-start font-medium">#</th>
                                  <th className="px-3 py-1.5 text-end font-medium">cm⁻¹</th>
                                  {ir && <th className="px-3 py-1.5 text-end font-medium">km/mol</th>}
                                  <th className="px-3 py-1.5" />
                                </tr>
                              </thead>
                              <tbody>
                                {/* The modes; the six (or five) that move or turn the whole molecule come out near zero. */}
                                {freq.map((f, i) => Math.abs(f) > 10 && (
                                  <tr key={i} className={cx("border-t border-line", mode === i && "bg-accent-soft")}>
                                    <td className="px-3 py-1 font-mono text-ink-3">{i + 1}</td>
                                    <td className={cx("px-3 py-1 text-end font-mono", f < 0 ? "text-danger" : "text-ink")}>{f < 0 ? `${n(-f, 1)}i` : n(f, 1)}</td>
                                    {ir && <td className="px-3 py-1 text-end font-mono text-ink-2">{n(ir[i] ?? 0, 2)}</td>}
                                    <td className="px-3 py-1 text-end">
                                      <Button size="sm" variant={mode === i ? "primary" : "ghost"} onClick={() => setMode(mode === i ? null : i)}>
                                        {mode === i ? t("results.stop") : t("results.animate")}
                                      </Button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </section>
                      ) : IS_LITE ? (
                        <DesktopOnly feature="quantum" />
                      ) : (
                        <p className="text-sm text-ink-3">{t("results.noSpectra")}</p>
                      )}
                      {orbitals && <OrbitalLevels levels={orbitals} beta={orbitals.beta} method={orbitals.method} />}
                    </Tabs.Content>
                    <Tabs.Content value="charges">
                      {charges || xtbCharges || dftCharges ? (
                        <div className="max-h-[480px] overflow-auto rounded hairline">
                          <table className="w-full text-xs">
                            <thead className="sticky top-0 bg-surface-2 text-ink-3">
                              <tr>
                                <th className="px-3 py-1.5 text-start font-medium">{t("results.atom")}</th>
                                {charges && <th className="px-3 py-1.5 text-end font-medium">{t("results.chargeGasteiger")}</th>}
                                {xtbCharges && <th className="px-3 py-1.5 text-end font-medium">{t("results.chargeXtb")}</th>}
                                {dftCharges && <th className="px-3 py-1.5 text-end font-medium">{t("results.chargeMulliken")}</th>}
                              </tr>
                            </thead>
                            <tbody>
                              {result.geometry.atoms.map((a, i) => (
                                <tr key={i} className="border-t border-line">
                                  <td className="px-3 py-1 font-mono text-ink">{a.el}{i + 1}</td>
                                  {charges && <td className="px-3 py-1 text-end font-mono text-ink-2">{charge(charges[i])}</td>}
                                  {xtbCharges && <td className="px-3 py-1 text-end font-mono text-ink-2">{charge(xtbCharges[i])}</td>}
                                  {dftCharges && <td className="px-3 py-1 text-end font-mono text-ink-2">{charge(dftCharges[i])}</td>}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <p className="text-sm text-ink-3">{t("results.noCharges")}</p>
                      )}
                    </Tabs.Content>
                    <Tabs.Content value="dynamics">
                      {md ? (
                        <div className="space-y-4">
                          <LineChart xLabel={t("results.timePs")} yLabel="K" series={[{ name: "T", tone: "accent", points: md.timePs.map((x, i) => [x, md.temperature[i]!]) }]} />
                          <LineChart xLabel={t("results.timePs")} yLabel="kcal/mol" series={[
                            { name: "Epot", tone: "info", points: md.timePs.map((x, i) => [x, md.potential[i]!]) },
                            { name: "Ekin", tone: "success", points: md.timePs.map((x, i) => [x, md.kinetic[i]!]) },
                          ]} />
                        </div>
                      ) : IS_LITE ? (
                        <DesktopOnly feature="md" />
                      ) : (
                        <p className="text-sm text-ink-3">{t("results.noDynamics")}</p>
                      )}
                    </Tabs.Content>
                    <Tabs.Content value="docking">
                      {modes ? (
                        <table className="w-full text-xs">
                          <thead className="text-ink-3">
                            <tr>
                              <th className="py-1.5 text-start font-medium">{t("results.pose")}</th>
                              <th className="py-1.5 text-end font-medium">{t("results.affinity")}</th>
                              <th className="py-1.5 text-end font-medium">RMSD l.b.</th>
                              <th className="py-1.5 text-end font-medium">RMSD u.b.</th>
                            </tr>
                          </thead>
                          <tbody>
                            {modes.map((md2) => (
                              <tr key={md2.mode} className="border-t border-line">
                                <td className="py-1.5 font-mono text-ink">{md2.mode}</td>
                                <td className="py-1.5 text-end font-mono text-ink">{n(md2.affinity, 2)} kcal/mol</td>
                                <td className="py-1.5 text-end font-mono text-ink-2">{n(md2.rmsdLowerBound, 2)} Å</td>
                                <td className="py-1.5 text-end font-mono text-ink-2">{n(md2.rmsdUpperBound, 2)} Å</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : IS_LITE ? (
                        <DesktopOnly feature="dock" />
                      ) : (
                        <p className="text-sm text-ink-3">{t("results.noDocking")}</p>
                      )}
                    </Tabs.Content>
                  </Tabs.Root>
                </Panel>
              </>
            )}
          </div>
          <div className="space-y-4 xl:sticky xl:top-5 xl:self-start">
            <Panel className="overflow-hidden">
              <PanelHeader title={running ? t("simulate.live") : t("simulate.structure")} subtitle={mode !== null && freq?.[mode] !== undefined ? t("results.animatingMode", { freq: formatNumber(freq[mode], i18n.language, 1, true) }) : undefined} />
              <Viewer3D className="h-[380px] max-md:h-[300px]" molecule={shown} vibration={vibration} testId="sim-viewer" fitKey={`${shown.id}:${shown.atoms.length}`} />
            </Panel>
          </div>
        </div>
      </div>
    </div>
  );
}
