/**
 * Quantum workspace: Gaussian-class calculations (HF, DFT, MP2, CCSD(T); optimisations, transition
 * states, IRC, scans; frequencies, NMR, excited states, charges, surfaces) on the molecule being
 * built, following Gaussian 16's conventions so that numbers can be compared with Gaussian's.
 */
import { Atom, Check, FlaskConical, Import, Sigma } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Formula } from "@/design-system/formula";
import { Badge, Button, EmptyState, Panel, PanelHeader, Segmented } from "@/design-system/primitives";
import { RpcError } from "@/ipc/client";
import { OUTPUT_FILE_EXTENSIONS, QcFrameSchema, qcApi, type QcResult } from "@/ipc/qc";
import type { Molecule } from "@/ipc/schema";
import { IS_LITE } from "@/lib/edition";
import { errorText } from "@/lib/errors";
import { fileStem, openTextFile, saveFile } from "@/lib/files";
import { formatNumber } from "@/lib/i18n";
import { angle, covalentRadius, dihedral, distance, emptyMolecule, formulaOf, geometryOffered, newId, withCoordinates } from "@/lib/molecule";
import { advance, progressText } from "@/lib/progress";
import { warningLines } from "@/lib/warnings";
import { useApp } from "@/state/app";
import { useEditor } from "@/state/editor";
import { useQuantum } from "@/state/quantum";
import { useValidation } from "@/state/validation";
import { DesktopOnly } from "../../app/LiteNotice";
import { addHydrogens, loadMolecule } from "../canvas/io";
import { type RenderStyle, Viewer3D, type ViewerSurface } from "../canvas/Viewer3D";
import { Log, QuantumResults } from "./QuantumResults";
import { QuantumSetup } from "./QuantumSetup";
import { forgetGrids } from "./surfaces";
import { HelpButton } from "../manual/HelpButton";

/** A molecule from bare symbols and coordinates, for an imported output whose bonds and charges the engine cannot read off
 *  them: single bonds from covalent radii, and the isotope labels of atoms the output weighted with another isotope's mass,
 *  so a calculation run on it again does too. */
export function moleculeFromXyz(
  symbols: readonly string[],
  coordinates: readonly number[][],
  name: string,
  isotopes?: readonly (number | null)[],
): Molecule {
  const m = emptyMolecule();
  m.name = name;
  m.atoms = symbols.map((el, i) => ({
    i,
    el,
    x: coordinates[i]![0]!,
    y: coordinates[i]![1]!,
    z: coordinates[i]![2]!,
    charge: 0,
    isotope: isotopes?.[i] ?? null,
    hCount: 0,
  }));
  for (let a = 0; a < m.atoms.length; a++) {
    for (let b = a + 1; b < m.atoms.length; b++) {
      const A = m.atoms[a]!;
      const B = m.atoms[b]!;
      const d = Math.hypot(A.x - B.x, A.y - B.y, A.z - B.z);
      if (d > 0.4 && d < 1.2 * (covalentRadius(A.el) + covalentRadius(B.el))) m.bonds.push({ a, b, order: "single", stereo: "none" });
    }
  }
  m.formula = formulaOf(m);
  return m;
}

/** True when atoms carry no usable 3D coordinates (all at one point, as a fresh 2D sketch). */
export function lacks3D(m: Molecule): boolean {
  if (m.atoms.length < 2) return false;
  const first = m.atoms[0]!;
  return m.atoms.every((a) => Math.abs(a.x - first.x) < 1e-6 && Math.abs(a.y - first.y) < 1e-6 && Math.abs(a.z - first.z) < 1e-6);
}

export function QuantumView() {
  const { t, i18n } = useTranslation();
  const doc = useEditor((s) => s.doc);
  const implicitH = useValidation((s) => s.implicitH);
  const unpaired = useValidation((s) => s.unpaired);
  const elements = useApp((s) => s.elements);
  const pushToast = useApp((s) => s.pushToast);
  const sidecar = useApp((s) => s.sidecar);
  const { catalog, settings, task, running, runningMolecule, result, resultMolecule, frames, log } = useQuantum();
  const [route, setRoute] = useState<{ text: string | null; error: string | null }>({ text: null, error: null });
  const [surfaces, setSurfaces] = useState<ViewerSurface[]>([]);
  const [vibration, setVibration] = useState<number[][] | null>(null);
  const [geometry, setGeometry] = useState<number[][] | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [style, setStyle] = useState<RenderStyle>("ball-and-stick");
  const [preparing, setPreparing] = useState(false);
  const molecule = doc.molecule;

  useEffect(() => {
    if (catalog || IS_LITE || sidecar !== "ready") return;
    qcApi
      .catalog()
      .then((c) => useQuantum.getState().setCatalog(c))
      .catch((err) => pushToast({ tone: "danger", title: t("quantum.catalogFailed"), body: errorText(err) }));
  }, [catalog, sidecar, pushToast, t]);

  useEffect(() => useQuantum.getState().follow(molecule, unpaired), [molecule, unpaired]);

  const electrons = useMemo(() => {
    if (elements.length === 0 || molecule.atoms.length === 0) return null;
    const z = new Map(elements.map((e) => [e.symbol, e.Z]));
    let sum = 0;
    for (const a of molecule.atoms) {
      const n = z.get(a.el);
      if (n === undefined) return null;
      sum += n;
    }
    return sum;
  }, [elements, molecule.atoms]);
  const missingH = implicitH.length === molecule.atoms.length ? implicitH.reduce((s, h) => s + (h ?? 0), 0) : 0;
  const no3D = lacks3D(molecule);
  const tooLarge = catalog !== null && molecule.atoms.length > catalog.maxAtoms;
  const blocker =
    molecule.atoms.length === 0
      ? t("quantum.noMolecule")
      : tooLarge
        ? t("error.code.QC_TOO_MANY_ATOMS", { limit: catalog.maxAtoms, atomCount: molecule.atoms.length })
        : no3D
          ? t("quantum.no3D")
          : null;

  // The Gaussian route line for this set-up, refreshed shortly after each change; an answer that arrives
  // after a newer change is for a set-up no longer shown.
  useEffect(() => {
    if (!catalog?.available || molecule.atoms.length === 0) return;
    let live = true;
    const timer = window.setTimeout(() => {
      qcApi
        .exportInput(molecule, settings, task)
        .then((r) => live && setRoute({ text: r.route, error: null }))
        .catch((err) => live && setRoute({ text: null, error: errorText(err) }));
    }, 300);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [catalog, molecule, settings, task]);

  // Picked atoms belong to one structure; a new result or an edited molecule starts afresh.
  useEffect(() => setPicked([]), [molecule.atoms.length, result]);

  const run = async () => {
    if (blocker || running) return;
    const ctl = new AbortController();
    const input = molecule;
    const store = useQuantum.getState();
    store.start(input, ctl);
    setSurfaces([]);
    setVibration(null);
    setGeometry(null);
    try {
      const res = await qcApi.run(input, settings, task, {
        signal: ctl.signal,
        onProgress: (p) => {
          const line = typeof p.data?.log === "string" ? p.data.log : undefined;
          const frame = QcFrameSchema.safeParse(p.data?.frame);
          store.progress(advance(useQuantum.getState().running, p), line, frame.success && frame.data.coordinates.length === input.atoms.length ? frame.data : undefined);
        },
      });
      useQuantum.getState().finish(res, input);
      pushToast({ tone: "success", title: t("quantum.done"), body: `${res.level}: ${formatNumber(res.energy.total, i18n.language, 6, true)} Eh` });
      if (res.warnings.length) pushToast({ tone: "warning", title: t("quantum.warnings", { count: res.warnings.length }), details: warningLines("qcWarning", res) });
    } catch (err) {
      useQuantum.getState().finish(null, null);
      if (!(err instanceof RpcError && err.cancelled)) pushToast({ tone: "danger", title: t("quantum.failed"), body: errorText(err) });
    }
  };

  const exportInput = async () => {
    try {
      const { text } = await qcApi.exportInput(molecule, settings, task, { title: molecule.name || formulaOf(molecule) });
      const name = `${fileStem(molecule.name || formulaOf(molecule))}.gjf`;
      if (await saveFile(name, text, [{ name: t("quantum.gaussianInput"), extensions: ["gjf", "com"] }])) pushToast({ tone: "success", title: t("simulate.exported", { name }) });
    } catch (err) {
      pushToast({ tone: "danger", title: t("quantum.exportFailed"), body: errorText(err) });
    }
  };

  const importOutput = async () => {
    try {
      const file = await openTextFile([{ name: t("quantum.gaussianOutput"), extensions: [...OUTPUT_FILE_EXTENSIONS] }]);
      if (!file) return;
      const res = await qcApi.importOutput(file.text, file.name);
      forgetGrids();
      const name = file.name.replace(/\.[^.]+$/, "");
      useQuantum.getState().finish(res, res.molecule ? { ...res.molecule, id: newId(), name } : moleculeFromXyz(res.symbols, res.coordinates, name, res.isotopes));
      pushToast({ tone: "success", title: t("quantum.imported", { name: file.name }) });
    } catch (err) {
      pushToast({ tone: "danger", title: t("quantum.importFailed"), body: errorText(err) });
    }
  };

  const prepare = async () => {
    setPreparing(true);
    try {
      await addHydrogens();
    } finally {
      setPreparing(false);
    }
  };

  // What the viewer shows: a streamed step (of the structure being computed) while running; a chosen profile
  // point; the result's geometry.
  const shown = useMemo(() => {
    if (running && frames.length > 0) return withCoordinates({ molecule: runningMolecule ?? molecule, layout: [] }, frames[frames.length - 1]!.coordinates).molecule;
    if (result && resultMolecule) {
      const coords = geometry ?? result.coordinates;
      return withCoordinates({ molecule: resultMolecule, layout: [] }, coords).molecule;
    }
    return molecule;
  }, [running, runningMolecule, frames, result, resultMolecule, geometry, molecule]);

  // The geometry shown (the result's, or a chosen point of its profile) is offered to the open structure only if
  // that is the structure computed and its coordinates differ.
  const offered = result ? geometryOffered(resultMolecule, geometry ?? result.coordinates, molecule) : null;
  /** The present value of a scan coordinate in the structure being built (Å or degrees). */
  const measure = useCallback(
    (atoms: number[]): number | null => {
      if (no3D || atoms.some((i) => i < 0 || i >= molecule.atoms.length)) return null;
      const [a, b, c, d] = atoms as [number, number, number?, number?];
      if (atoms.length === 2) return distance(molecule, a, b);
      if (atoms.length === 3) return angle(molecule, a, b, c!);
      if (atoms.length === 4) return dihedral(molecule, a, b, c!, d!);
      return null;
    },
    [molecule, no3D],
  );
  const applyGeometry = () => {
    const doc = useEditor.getState().doc;
    const coords = result ? geometryOffered(resultMolecule, geometry ?? result.coordinates, doc.molecule) : null;
    if (!coords) return;
    useEditor.getState().execute(t("history.quantumGeometry"), withCoordinates(doc, coords));
    pushToast({ tone: "success", title: t("quantum.geometryApplied") });
  };
  const openImported = () => {
    if (!resultMolecule || !result) return;
    // As any opened structure: checked, drawn afresh in 2D, and one undoable step (the notice offers the molecule
    // it puts away back). A calculation run on it again starts from the output's charge and spin state.
    const undo = loadMolecule(resultMolecule, null, { show: false });
    useQuantum.getState().adopt(resultMolecule, result.charge, result.multiplicity);
    pushToast({ tone: "success", title: t("quantum.openedInBuild"), action: undo });
  };

  const onAnimate = useCallback((d: number[][] | null) => setVibration(d), []);
  const onGeometry = useCallback((c: number[][] | null) => setGeometry(c), []);
  const onSurfaces = useCallback((s: ViewerSurface[]) => setSurfaces(s), []);

  if (IS_LITE) {
    return (
      <div className="grid h-full place-items-center p-6">
        <DesktopOnly feature="quantum" />
      </div>
    );
  }
  if (catalog && !catalog.available) {
    return <EmptyState icon={<Sigma className="size-5" />} title={t("quantum.unavailableTitle")} body={t("quantum.unavailableBody")} />;
  }

  return (
    <div className="flex h-full min-h-0 max-md:flex-col max-md:overflow-y-auto">
      <aside className="flex w-[340px] shrink-0 flex-col gap-4 overflow-y-auto border-e border-line bg-surface-1 p-4 max-md:w-full max-md:overflow-visible max-md:border-b max-md:border-e-0 max-md:p-3">
        <div>
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-lg font-semibold text-ink">{t("quantum.title")}</h1>
            <HelpButton anchor="quantum-chemistry-quantum" />
          </div>
          <p className="mt-0.5 text-xs text-ink-3">
            {molecule.atoms.length > 0 ? (
              <>
                {molecule.name || t("inspector.untitled")} · <Formula value={formulaOf(molecule)} /> · {t("quantum.atomCount", { count: molecule.atoms.length })}
              </>
            ) : (
              t("quantum.noMolecule")
            )}
          </p>
        </div>
        {missingH > 0 && (
          <div className="rounded bg-warning-soft p-3 text-xs text-warning" data-testid="qc-missing-h">
            <p>{t("quantum.missingH", { count: missingH })}</p>
            <Button size="sm" variant="secondary" className="mt-2" loading={preparing} onClick={() => void prepare()} data-testid="qc-add-h">
              {t("quantum.addHydrogens")}
            </Button>
          </div>
        )}
        {catalog ? (
          <QuantumSetup
            catalog={catalog}
            electrons={electrons}
            atomCount={molecule.atoms.length}
            selectedAtoms={picked}
            measure={measure}
            route={route}
            canRun={!blocker && sidecar === "ready"}
            blocker={blocker}
            onRun={() => void run()}
            onCancel={() => useQuantum.getState().cancel()}
            onExport={() => void exportInput()}
            onImport={() => void importOutput()}
          />
        ) : (
          <p className="text-xs text-ink-3">{t("quantum.loading")}</p>
        )}
      </aside>

      <div className="min-w-0 flex-1 overflow-y-auto max-md:flex-none max-md:overflow-visible">
        <div className="space-y-4 p-5 max-md:space-y-3 max-md:p-3">
          <Panel className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
              <div className="flex items-center gap-2 text-xs text-ink-3">
                <Atom className="size-4" />
                {picked.length > 0 ? t("quantum.picked", { atoms: picked.map((i) => `${shown.atoms[i]?.el ?? "?"}${i + 1}`).join(" – ") }) : t("quantum.pickHint")}
              </div>
              <div className="flex items-center gap-2">
                <Segmented
                  label={t("quantum.style")}
                  size="sm"
                  value={style}
                  onChange={setStyle}
                  options={[
                    { value: "ball-and-stick", label: t("quantum.styleBalls") },
                    { value: "sticks", label: t("quantum.styleSticks") },
                    { value: "spacefill", label: t("quantum.styleSpace") },
                  ]}
                />
                {offered && (
                  <Button size="sm" variant="secondary" icon={<Check className="size-3.5" />} onClick={applyGeometry} data-testid="qc-use-geometry">
                    {t("quantum.useGeometry")}
                  </Button>
                )}
                {result?.imported && resultMolecule && (
                  <Button size="sm" variant="secondary" icon={<Import className="size-3.5" />} onClick={openImported} data-testid="qc-open-imported">
                    {t("quantum.openInBuild")}
                  </Button>
                )}
              </div>
            </div>
            {shown.atoms.length > 0 ? (
              <Viewer3D
                molecule={shown}
                style={style}
                surfaces={surfaces}
                vibration={vibration}
                selectedAtoms={picked}
                onAtomClick={(i) => setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i].slice(-4)))}
                onBackgroundClick={() => setPicked([])}
                className="h-[380px] max-md:h-[300px]"
                testId="qc-viewer"
                fitKey={`${resultMolecule?.id ?? molecule.id}:${shown.atoms.length}`}
              />
            ) : (
              <div className="h-[200px]">
                <EmptyState icon={<FlaskConical className="size-5" />} title={t("quantum.emptyTitle")} body={t("quantum.emptyBody")} action={<Button variant="primary" onClick={() => useApp.getState().setView("build")}>{t("simulate.goBuild")}</Button>} />
              </div>
            )}
          </Panel>

          {running && (
            <Panel>
              <PanelHeader title={t("quantum.liveLog")} subtitle={progressText(running)} />
              <div className="p-4">
                <Log lines={log} live />
              </div>
            </Panel>
          )}

          {result && !running && <ResultPanel result={result} onSurfaces={onSurfaces} onAnimate={onAnimate} onGeometry={onGeometry} />}

          {!result && !running && molecule.atoms.length > 0 && (
            <Panel className="p-8">
              <EmptyState icon={<Sigma className="size-5" />} title={t("quantum.readyTitle")} body={t("quantum.readyBody")} />
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

function ResultPanel({ result, ...handlers }: { result: QcResult; onSurfaces: (s: ViewerSurface[]) => void; onAnimate: (d: number[][] | null) => void; onGeometry: (c: number[][] | null) => void }) {
  const { t, i18n } = useTranslation();
  return (
    <Panel data-testid="qc-result">
      <PanelHeader
        title={`${result.level} · ${formatNumber(result.energy.total, i18n.language, 6, true)} Eh`}
        subtitle={result.imported ? t("quantum.importedFrom", { program: result.program ?? "?" }) : result.program}
        actions={
          <>
            {result.imported && <Badge tone="info">{t("quantum.importedBadge")}</Badge>}
            {result.scf && <Badge tone={result.scf.converged ? "success" : "danger"}>{result.scf.converged ? t("quantum.result.converged") : t("quantum.result.notConverged")}</Badge>}
          </>
        }
      />
      {result.warnings.length > 0 && (
        <ul className="space-y-1 border-b border-line px-4 py-3" data-testid="qc-warnings">
          {warningLines("qcWarning", result).map((w, i) => (
            <li key={i} className="text-xs text-warning">
              {w}
            </li>
          ))}
        </ul>
      )}
      <QuantumResults result={result} {...handlers} />
    </Panel>
  );
}
