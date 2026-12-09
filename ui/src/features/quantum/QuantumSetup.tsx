/** Quantum workspace: the calculation set-up (level of theory, job, properties) and the Gaussian route it maps to. */
import { ChevronDown, Download, FileUp, Play, Square } from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Field, ProgressBar, Segmented, Switch, cx, inputClass } from "@/design-system/primitives";
import type { QcBasis, QcCatalog, QcJobType, QcMethod, QcPopulation, QcSettings, QcTask } from "@/ipc/qc";
import { progressText } from "@/lib/progress";
import { useQuantum } from "@/state/quantum";
import { COORDINATE_ATOMS, type ScanType, scanRange } from "./scan";

const JOBS: QcJobType[] = ["energy", "opt", "ts", "irc", "scan"];
const POPULATIONS: QcPopulation[] = ["mulliken", "lowdin", "npa", "chelpg", "mk"];

/** Methods that are not DFT or HF cannot give TD excited states; double hybrids neither. */
export const tdCapable = (m: QcMethod | undefined) => !!m && m.family !== "wavefunction" && m.family !== "double-hybrid";
export const correlated = (m: QcMethod | undefined) => !!m && (m.family === "wavefunction" || m.family === "double-hybrid");

function grouped<T extends { family: string }>(items: readonly T[]): [string, T[]][] {
  const out = new Map<string, T[]>();
  for (const item of items) out.set(item.family, [...(out.get(item.family) ?? []), item]);
  return [...out.entries()];
}

function Section({ title, children, defaultOpen = true, testId }: { title: string; children: ReactNode; defaultOpen?: boolean; testId?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <section className="border-t border-line pt-3" data-testid={testId}>
      <button className="flex w-full items-center justify-between text-start text-xs font-semibold uppercase tracking-wide text-ink-3 hover:text-ink" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {title}
        <ChevronDown className={cx("size-3.5 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div id={id} className="mt-3 space-y-3">
          {children}
        </div>
      )}
    </section>
  );
}

function NumberInput({ id, value, onChange, min, max, step = 1, testId }: { id: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; testId?: string }) {
  // Edit as text so that an intermediate "-" or "0." is not lost; commit numbers only.
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      id={id}
      type="number"
      inputMode="decimal"
      className={inputClass}
      value={text}
      min={min}
      max={max}
      step={step}
      data-testid={testId}
      onChange={(e) => {
        setText(e.target.value);
        const v = Number(e.target.value);
        if (e.target.value.trim() !== "" && Number.isFinite(v) && (min === undefined || v >= min) && (max === undefined || v <= max)) onChange(v);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

export interface SetupProps {
  catalog: QcCatalog;
  electrons: number | null;
  atomCount: number;
  selectedAtoms: number[];
  /** The present value of a distance, angle or dihedral between atoms (0-based), in Å or degrees; null if unknown. */
  measure?: (atoms: number[]) => number | null;
  route: { text: string | null; error: string | null };
  canRun: boolean;
  blocker: string | null;
  onRun: () => void;
  onCancel: () => void;
  onExport: () => void;
  onImport: () => void;
}

export function QuantumSetup({ catalog, electrons, atomCount, selectedAtoms, measure, route, canRun, blocker, onRun, onCancel, onExport, onImport }: SetupProps) {
  const { t } = useTranslation();
  const settings = useQuantum((s) => s.settings);
  const task = useQuantum((s) => s.task);
  const running = useQuantum((s) => s.running);
  const setSettings = useQuantum((s) => s.setSettings);
  const setTask = useQuantum((s) => s.setTask);
  const method = catalog.methods.find((m) => m.keyword === settings.method);
  const basis = catalog.bases.find((b) => b.keyword === settings.basis);
  const methodGroups = useMemo(() => grouped(catalog.methods), [catalog]);
  const basisGroups = useMemo(() => grouped(catalog.bases), [catalog]);
  const isOpt = task.type === "opt" || task.type === "ts";

  // Keep the set-up consistent with what the chosen method can do.
  useEffect(() => {
    if (!method) return;
    const patch: Partial<QcTask> = {};
    if (!method.nmr && task.nmr) patch.nmr = false;
    if (!tdCapable(method) && task.excitedStates) patch.excitedStates = null;
    if (Object.keys(patch).length) setTask(patch);
    if ((!method.d3 || method.builtinDispersion) && settings.dispersion !== "none") setSettings({ dispersion: "none" });
  }, [method, task.nmr, task.excitedStates, settings.dispersion, setTask, setSettings]);

  const count = electrons === null ? null : electrons - settings.charge;
  const spinName = t(`quantum.spinName.${settings.multiplicity}`, { defaultValue: String(settings.multiplicity) });
  const parityError =
    count === null
      ? null
      : count < 1
        ? t("quantum.noElectrons", { charge: settings.charge })
        : count % 2 !== (settings.multiplicity - 1) % 2
          ? t("quantum.parity", { electrons: count, multiplicity: settings.multiplicity })
          : settings.multiplicity - 1 > count
            ? t("quantum.tooManyUnpaired", { electrons: count })
            : null;

  const scan = task.scan;
  const scanNeeds = scan ? COORDINATE_ATOMS[scan.coordinate.type as ScanType] : 2;
  /** A scan of the given atoms (0-based), starting from their present geometry. */
  const scanOf = (type: ScanType, atoms: number[]) => ({ coordinate: { type, atoms: atoms.map((i) => i + 1) }, ...scanRange(type, measure?.(atoms) ?? null) });
  const applySelectionToScan = () => {
    const type: ScanType = selectedAtoms.length === 3 ? "angle" : selectedAtoms.length === 4 ? "dihedral" : "distance";
    setTask({ scan: scanOf(type, selectedAtoms.slice(0, COORDINATE_ATOMS[type])) });
  };

  return (
    <div className="flex flex-col gap-4" data-testid="quantum-setup">
      <Segmented
        label={t("quantum.job")}
        value={task.type}
        onChange={(type) => {
          // A new scan takes the picked atoms if they make a coordinate, else the first two atoms.
          const picked = selectedAtoms.length >= 2 && selectedAtoms.length <= 4;
          const fresh = picked ? scanOf(selectedAtoms.length === 3 ? "angle" : selectedAtoms.length === 4 ? "dihedral" : "distance", selectedAtoms) : scanOf("distance", [0, 1]);
          setTask({ type, ...(type === "scan" && !task.scan ? { scan: fresh } : {}), ...(type === "irc" || type === "scan" ? { frequencies: false, raman: false } : {}) });
        }}
        size="sm"
        options={JOBS.map((j) => ({ value: j, label: t(`quantum.jobType.${j}`), title: t(`quantum.jobHint.${j}`), disabled: j === "scan" && atomCount < 2 }))}
      />
      <p className="-mt-2 text-2xs leading-4 text-ink-3">{t(`quantum.jobHint.${task.type}`)}</p>

      <Field label={t("quantum.method")} htmlFor="qc-method" hint={method ? <MethodHint method={method} /> : null}>
        <select id="qc-method" className={inputClass} value={settings.method} onChange={(e) => setSettings({ method: e.target.value })} data-testid="qc-method">
          {methodGroups.map(([family, methods]) => (
            <optgroup key={family} label={t(`quantum.family.${family}`)}>
              {methods.map((m) => (
                <option key={m.keyword} value={m.keyword}>
                  {m.validated ? `${m.keyword} ✓` : m.keyword}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </Field>

      <Field label={t("quantum.basis")} htmlFor="qc-basis" hint={basis ? <BasisHint basis={basis} /> : null}>
        <select id="qc-basis" className={inputClass} value={settings.basis} onChange={(e) => setSettings({ basis: e.target.value })} data-testid="qc-basis">
          {basisGroups.map(([family, bases]) => (
            <optgroup key={family} label={t(`quantum.basisFamily.${family}`)}>
              {bases.map((b) => (
                <option key={b.keyword} value={b.keyword}>
                  {b.validated ? `${b.keyword} ✓` : b.keyword}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </Field>
      <p className="-mt-2 text-2xs leading-4 text-ink-3">{t("quantum.validatedMark")}</p>

      <div className="grid grid-cols-2 gap-3">
        <Field label={t("quantum.charge")} htmlFor="qc-charge">
          <NumberInput id="qc-charge" value={settings.charge} min={-20} max={20} onChange={(charge) => setSettings({ charge })} testId="qc-charge" />
        </Field>
        <Field label={t("quantum.multiplicity")} htmlFor="qc-mult">
          <NumberInput id="qc-mult" value={settings.multiplicity} min={1} max={11} onChange={(multiplicity) => setSettings({ multiplicity })} testId="qc-multiplicity" />
        </Field>
      </div>
      <p className={cx("-mt-2 text-2xs leading-4", parityError ? "text-danger" : "text-ink-3")} data-testid="qc-electrons">
        {parityError ?? (count !== null ? t("quantum.electrons", { count, spin: spinName }) : "")}
      </p>

      <Section title={t("quantum.properties")} testId="qc-properties">
        <Switch id="qc-freq" label={t("quantum.frequencies")} checked={task.frequencies} onChange={(frequencies) => setTask({ frequencies, raman: frequencies && task.raman })} />
        {task.frequencies && <Switch id="qc-raman" label={t("quantum.raman")} checked={task.raman} onChange={(raman) => setTask({ raman })} />}
        <Switch id="qc-nmr" label={method?.nmr ? t("quantum.nmr") : t("quantum.nmrUnavailable")} checked={task.nmr} onChange={(nmr) => method?.nmr && setTask({ nmr })} />
        <Switch
          id="qc-td"
          label={tdCapable(method) ? t("quantum.excited") : t("quantum.excitedUnavailable")}
          checked={task.excitedStates !== null}
          onChange={(on) => tdCapable(method) && setTask({ excitedStates: on ? { states: 10, triplets: false, tda: false } : null })}
        />
        {task.excitedStates && (
          <div className="grid grid-cols-2 gap-3 ps-3">
            <Field label={t("quantum.states")} htmlFor="qc-states">
              <NumberInput id="qc-states" value={task.excitedStates.states} min={1} max={100} onChange={(states) => setTask({ excitedStates: { ...task.excitedStates!, states } })} />
            </Field>
            <div className="flex flex-col justify-end gap-2">
              <Switch id="qc-tda" label={t("quantum.tda")} checked={task.excitedStates.tda} onChange={(tda) => setTask({ excitedStates: { ...task.excitedStates!, tda } })} />
              <Switch id="qc-triplets" label={t("quantum.triplets")} checked={task.excitedStates.triplets} onChange={(triplets) => setTask({ excitedStates: { ...task.excitedStates!, triplets } })} />
            </div>
          </div>
        )}
        <Switch id="qc-polar" label={t("quantum.polarizability")} checked={task.polarizability} onChange={(polarizability) => setTask({ polarizability })} />
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-ink-2">{t("quantum.population")}</legend>
          <div className="flex flex-wrap gap-1.5">
            {POPULATIONS.map((p) => {
              const on = task.population.includes(p);
              return (
                <button
                  key={p}
                  aria-pressed={on}
                  onClick={() => setTask({ population: on ? task.population.filter((x) => x !== p) : [...task.population, p] })}
                  className={cx("rounded-full px-2.5 py-1 text-2xs font-medium hairline", on ? "bg-accent-soft text-accent" : "text-ink-3 hover:text-ink")}
                  data-testid={`qc-pop-${p}`}
                >
                  {t(`quantum.chargeScheme.${p}`)}
                </button>
              );
            })}
          </div>
        </fieldset>
      </Section>

      {isOpt && (
        <Section title={t("quantum.optimisation")}>
          <Field label={t("quantum.convergence")} htmlFor="qc-conv">
            <select id="qc-conv" className={inputClass} value={task.optimization.convergence} onChange={(e) => setTask({ optimization: { ...task.optimization, convergence: e.target.value as QcTask["optimization"]["convergence"] } })}>
              {(["loose", "normal", "tight", "verytight"] as const).map((c) => (
                <option key={c} value={c}>
                  {t(`quantum.convergenceLevel.${c}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("quantum.maxSteps")} htmlFor="qc-maxsteps">
            <NumberInput id="qc-maxsteps" value={task.optimization.maxSteps} min={1} max={2000} onChange={(maxSteps) => setTask({ optimization: { ...task.optimization, maxSteps } })} />
          </Field>
          <Switch id="qc-calcfc" label={task.type === "ts" ? t("quantum.calcfcTs") : t("quantum.calcfc")} checked={task.type === "ts" || task.optimization.calcfc} onChange={(calcfc) => setTask({ optimization: { ...task.optimization, calcfc } })} />
        </Section>
      )}

      {task.type === "irc" && (
        <Section title={t("quantum.irc")}>
          <Field label={t("quantum.direction")} htmlFor="qc-irc-dir">
            <select id="qc-irc-dir" className={inputClass} value={task.irc.direction} onChange={(e) => setTask({ irc: { ...task.irc, direction: e.target.value as QcTask["irc"]["direction"] } })}>
              {(["both", "forward", "backward"] as const).map((d) => (
                <option key={d} value={d}>
                  {t(`quantum.directionName.${d}`)}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("quantum.ircPoints")} htmlFor="qc-irc-points">
              <NumberInput id="qc-irc-points" value={task.irc.maxPoints} min={1} max={500} onChange={(maxPoints) => setTask({ irc: { ...task.irc, maxPoints } })} />
            </Field>
            <Field label={t("quantum.ircStep")} htmlFor="qc-irc-step">
              <NumberInput id="qc-irc-step" value={task.irc.stepSize} min={0.01} max={1} step={0.01} onChange={(stepSize) => setTask({ irc: { ...task.irc, stepSize } })} />
            </Field>
          </div>
          <p className="text-2xs leading-4 text-ink-3">{t("quantum.ircHint")}</p>
        </Section>
      )}

      {task.type === "scan" && scan && (
        <Section title={t("quantum.scan")} testId="qc-scan">
          <Field label={t("quantum.coordinate")} htmlFor="qc-scan-type">
            <select
              id="qc-scan-type"
              className={inputClass}
              value={scan.coordinate.type}
              onChange={(e) => {
                const type = e.target.value as ScanType;
                // Keep the atoms already chosen and add the next unused ones; the new coordinate starts where it is now.
                const atoms = scan.coordinate.atoms.slice(0, COORDINATE_ATOMS[type]).map((a) => a - 1);
                for (let a = 0; atoms.length < COORDINATE_ATOMS[type] && a < atomCount; a++) if (!atoms.includes(a)) atoms.push(a);
                setTask({ scan: scanOf(type, atoms) });
              }}
            >
              {(["distance", "angle", "dihedral"] as const).map((c) => (
                <option key={c} value={c} disabled={atomCount < COORDINATE_ATOMS[c]}>
                  {t(`quantum.coordinateType.${c}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("quantum.atoms", { count: scanNeeds })} htmlFor="qc-scan-atoms" hint={t("quantum.atomsHint")}>
            <div className="flex gap-2">
              <input
                id="qc-scan-atoms"
                className={cx(inputClass, "font-mono")}
                defaultValue={scan.coordinate.atoms.join(" ")}
                key={scan.coordinate.atoms.join(" ")}
                onBlur={(e) => {
                  const atoms = e.target.value.split(/[\s,]+/).filter(Boolean).map(Number);
                  if (atoms.length === scanNeeds && atoms.every((a) => Number.isInteger(a) && a >= 1 && a <= atomCount) && new Set(atoms).size === atoms.length) {
                    if (atoms.join(" ") !== scan.coordinate.atoms.join(" ")) setTask({ scan: scanOf(scan.coordinate.type as ScanType, atoms.map((a) => a - 1)) });
                  } else {
                    e.target.value = scan.coordinate.atoms.join(" ");
                  }
                }}
                data-testid="qc-scan-atoms"
              />
              <Button size="sm" variant="secondary" disabled={selectedAtoms.length < 2 || selectedAtoms.length > 4} onClick={applySelectionToScan}>
                {t("quantum.useSelection")}
              </Button>
            </div>
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label={t("quantum.from")} htmlFor="qc-scan-start">
              <NumberInput id="qc-scan-start" value={scan.start} step={scan.coordinate.type === "distance" ? 0.05 : 5} min={-360} max={360} onChange={(start) => setTask({ scan: { ...scan, start } })} />
            </Field>
            <Field label={t("quantum.to")} htmlFor="qc-scan-stop">
              <NumberInput id="qc-scan-stop" value={scan.stop} step={scan.coordinate.type === "distance" ? 0.05 : 5} min={-360} max={360} onChange={(stop) => setTask({ scan: { ...scan, stop } })} />
            </Field>
            <Field label={t("quantum.steps")} htmlFor="qc-scan-steps">
              <NumberInput id="qc-scan-steps" value={scan.steps} min={1} max={200} onChange={(steps) => setTask({ scan: { ...scan, steps } })} />
            </Field>
          </div>
          <p className="text-2xs text-ink-3">{scan.coordinate.type === "distance" ? t("quantum.unitAngstrom") : t("quantum.unitDegree")}</p>
        </Section>
      )}

      <Section title={t("quantum.environment")} defaultOpen={settings.solventModel !== "none" || settings.dispersion !== "none"}>
        <Field label={t("quantum.solvation")} htmlFor="qc-solvent-model">
          <select id="qc-solvent-model" className={inputClass} value={settings.solventModel} onChange={(e) => setSettings({ solventModel: e.target.value as QcSettings["solventModel"] })}>
            {(["none", "pcm", "cpcm", "smd"] as const).map((s) => (
              <option key={s} value={s}>
                {t(`quantum.solventModel.${s}`)}
              </option>
            ))}
          </select>
        </Field>
        {settings.solventModel !== "none" && (
          <Field label={t("quantum.solvent")} htmlFor="qc-solvent">
            <select id="qc-solvent" className={inputClass} value={settings.solvent} onChange={(e) => setSettings({ solvent: e.target.value })}>
              {catalog.solvents.map((s) => (
                <option key={s.name} value={s.name}>
                  {`${s.name} (ε = ${s.epsilon})`}
                </option>
              ))}
            </select>
          </Field>
        )}
        {method?.builtinDispersion ? (
          <p className="text-2xs text-ink-3">{t("quantum.dispersionBuiltin")}</p>
        ) : method?.d3 ? (
          <Field label={t("quantum.dispersion")} htmlFor="qc-disp">
            <select id="qc-disp" className={inputClass} value={settings.dispersion} onChange={(e) => setSettings({ dispersion: e.target.value as QcSettings["dispersion"] })}>
              {(["none", "gd3", "gd3bj"] as const).map((d) => (
                <option key={d} value={d}>
                  {t(`quantum.dispersionName.${d}`)}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
      </Section>

      {task.frequencies && (
        <Section title={t("quantum.thermo")} defaultOpen={false}>
          <div className="grid grid-cols-3 gap-2">
            <Field label={t("quantum.temperature")} htmlFor="qc-temp">
              <NumberInput id="qc-temp" value={task.thermo.temperature} min={1} max={10000} step={0.01} onChange={(temperature) => setTask({ thermo: { ...task.thermo, temperature } })} />
            </Field>
            <Field label={t("quantum.pressure")} htmlFor="qc-press">
              <NumberInput id="qc-press" value={task.thermo.pressure} min={0.001} max={10000} step={0.1} onChange={(pressure) => setTask({ thermo: { ...task.thermo, pressure } })} />
            </Field>
            <Field label={t("quantum.scale")} htmlFor="qc-scale">
              <NumberInput id="qc-scale" value={task.thermo.scale} min={0.5} max={1.5} step={0.001} onChange={(scale) => setTask({ thermo: { ...task.thermo, scale } })} />
            </Field>
          </div>
          <p className="text-2xs leading-4 text-ink-3">{t("quantum.scaleHint")}</p>
        </Section>
      )}

      <Section title={t("quantum.advanced")} defaultOpen={false} testId="qc-advanced">
        <Field label={t("quantum.reference")} htmlFor="qc-ref">
          <select id="qc-ref" className={inputClass} value={settings.reference} onChange={(e) => setSettings({ reference: e.target.value as QcSettings["reference"] })}>
            {(["auto", "restricted", "unrestricted", "restricted-open"] as const).map((r) => (
              <option key={r} value={r}>
                {t(`quantum.referenceName.${r}`)}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("quantum.grid")} htmlFor="qc-grid">
            <select id="qc-grid" className={inputClass} value={settings.grid} onChange={(e) => setSettings({ grid: e.target.value as QcSettings["grid"] })}>
              {(["fine", "ultrafine", "superfine"] as const).map((g) => (
                <option key={g} value={g}>
                  {t(`quantum.gridName.${g}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("quantum.scf")} htmlFor="qc-scf">
            <select id="qc-scf" className={inputClass} value={settings.scf} onChange={(e) => setSettings({ scf: e.target.value as QcSettings["scf"] })}>
              {(["tight", "verytight"] as const).map((g) => (
                <option key={g} value={g}>
                  {t(`quantum.scfName.${g}`)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {correlated(method) && <Switch id="qc-fc" label={t("quantum.frozenCore")} checked={settings.frozenCore} onChange={(frozenCore) => setSettings({ frozenCore })} />}
        <Switch id="qc-stable" label={t("quantum.stability")} checked={settings.stable} onChange={(stable) => setSettings({ stable })} />
        <Field label={t("quantum.memory")} htmlFor="qc-mem">
          <NumberInput id="qc-mem" value={settings.maxMemoryMb} min={256} max={2_000_000} step={256} onChange={(maxMemoryMb) => setSettings({ maxMemoryMb })} />
        </Field>
      </Section>

      <section className="border-t border-line pt-3">
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-3">{t("quantum.route")}</p>
        <pre className="whitespace-pre-wrap break-all rounded bg-surface-2 p-2.5 font-mono text-2xs leading-4 text-ink hairline" data-testid="qc-route">
          {route.error ? <span className="text-danger">{route.error}</span> : route.text ?? "…"}
        </pre>
        <p className="mt-1 text-2xs leading-4 text-ink-3">{t("quantum.routeHint")}</p>
        <div className="mt-2 flex gap-2">
          <Button size="sm" variant="secondary" icon={<Download className="size-3.5" />} onClick={onExport} disabled={!route.text || !!route.error} data-testid="qc-export">
            {t("quantum.exportGjf")}
          </Button>
          <Button size="sm" variant="ghost" icon={<FileUp className="size-3.5" />} onClick={onImport} data-testid="qc-import">
            {t("quantum.importLog")}
          </Button>
        </div>
      </section>

      <div className="sticky bottom-0 -mx-4 border-t border-line bg-surface-1 px-4 pb-1 pt-3 max-md:static">
        {running ? (
          <div className="space-y-2" data-testid="qc-running">
            <ProgressBar value={running.percent} label={t("quantum.progress")} />
            <p className="truncate text-2xs text-ink-3" data-testid="qc-progress-detail">{progressText(running) || t("quantum.working")}</p>
            <Button variant="secondary" icon={<Square className="size-3.5" />} onClick={onCancel} className="w-full" data-testid="qc-cancel">
              {t("quantum.cancel")}
            </Button>
          </div>
        ) : (
          <>
            {(blocker || parityError) && <p className="mb-2 text-2xs leading-4 text-danger" data-testid="qc-blocker">{blocker ?? parityError}</p>}
            <Button variant="primary" size="lg" icon={<Play className="size-4" />} onClick={onRun} disabled={!canRun || !!parityError} className="w-full" data-testid="qc-run">
              {t("quantum.run")}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function MethodHint({ method }: { method: QcMethod }) {
  const { t } = useTranslation();
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span>{t(`quantum.family.${method.family}`)}</span>
      {method.validated && <Badge tone="success">{t("quantum.validated")}</Badge>}
      {method.note && <span className="w-full">{t(`quantum.note.${method.keyword}`, { defaultValue: method.note })}</span>}
    </span>
  );
}

function BasisHint({ basis }: { basis: QcBasis }) {
  const { t } = useTranslation();
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span>{basis.cartesian ? t("quantum.cartesian") : t("quantum.spherical")}</span>
      {basis.ecp && <span>· {t("quantum.ecp")}</span>}
      {basis.validated && <Badge tone="success">{t("quantum.validated")}</Badge>}
    </span>
  );
}
