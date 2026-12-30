/** Screen 03–05: the simulator inside the game, from the first atom to the finished card. */
import { ChevronDown, ChevronLeft, PanelRight, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Formula } from "@/design-system/formula";
import { cx, IconButton, Segmented } from "@/design-system/primitives";
import { Sketch2D } from "@/features/canvas/Sketch2D";
import type { ViewerHandle } from "@/features/canvas/Viewer3D";
import { useApp } from "@/state/app";
import { useEditor } from "@/state/editor";
import { QUESTS } from "@shared/quests.ts";
import { bandOf } from "@shared/scoring.ts";
import { displayFormula, hillFormula } from "@shared/canonical.ts";
import { useStudio } from "../bridge/adapter";
import { SimulatorHostViewport } from "../bridge/viewportHost";
import { nameOf } from "../lib/chem";
import { attempt } from "../lib/say";
import { useShape } from "../lib/shape";
import { Orbit } from "../mascot/Orbit";
import { audio } from "../state/audio";
import { useStepBack } from "../state/back";
import { go, play, setCalcMode, useGame } from "../state/game";
import { CalcPanel } from "../studio/CalcPanel";
import { Blueprint, Coach } from "../studio/Coach";
import { Dock } from "../studio/Dock";
import { Drawer } from "../studio/Drawer";
import { type Built, useFlow } from "../studio/flow";
import { useGuide } from "../studio/guide";
import { useStudioKeys } from "../studio/keys";
import { askedFor, effectFor, useLive } from "../studio/live";
import { Mission, MysteryTimer } from "../studio/Mission";
import { SolutionPanel } from "../studio/SolutionPanel";
import { useTools } from "../studio/tools";
import { VictoryPanel } from "../studio/VictoryPanel";
import { BandGauge } from "../ui/parts";
import { SettingsMenu } from "../ui/SettingsMenu";
import { AROMAS } from "../vfx/effects";
import { ElementLetters } from "../vfx/ElementLetters";
import { type EffectCue, LivingVfxOverlayCanvas } from "../vfx/LivingVfxOverlayCanvas";

const livePositions = () => useEditor.getState().doc.molecule.atoms.map((a) => [a.x, a.y, a.z] as const);

export default function StudioScreen() {
  const { t, i18n } = useTranslation();
  const shape = useShape();
  /** Held upright, a phone has the stage above the bench; lying down, beside it. */
  const [tall, low, small] = [shape === "tall", shape === "low", shape !== "wide"];
  const theme = useGame((s) => s.theme);
  const skin = useGame((s) => s.skin);
  const letters = useGame((s) => s.letters);
  const outfit = useGame((s) => s.lab.outfit);
  const codex = useGame((s) => s.codex);
  const flow = useFlow();
  const { challenge, phase, built, result, remarkOn, mystery } = flow;
  const guide = useGuide(phase);
  const live = useLive();
  const analysis = useStudio((s) => s.analysis);
  const ready = useStudio((s) => s.report.ok);
  const atoms = useStudio((s) => s.snapshot.atoms);
  const empty = atoms.length === 0;
  const drawn = { formula: displayFormula(hillFormula(atoms)), atoms: atoms.length };
  const tools = useTools(useCallback((step) => remarkOn({ kind: "chooseAtom", step }), [remarkOn]));
  const [viewer, setViewer] = useState<ViewerHandle | null>(null);
  const [drawer, setDrawer] = useState(() => window.innerWidth >= 1360 && window.innerHeight > 500);
  const [flat, setFlat] = useState(false);
  const [brief, setBrief] = useState(() => window.innerHeight >= 640);
  const [cue, setCue] = useState<EffectCue | null>(null);
  const [startedAt] = useState(() => Date.now());
  const panel = useRef<HTMLDivElement>(null);
  const seen = useRef(phase);

  const drawing = phase === "draw";
  // A swipe from the edge of a phone is easily meant for the molecule, so the first one only says what a second would do.
  const [warning, setWarning] = useState<string | null>(null);
  useEffect(() => {
    if (!warning) return;
    // Going on means touching something or pressing a key. The button on the side of a mouse, Alt or ⌘ with a key, and a key of its own are Back themselves.
    const touched = (e: PointerEvent) => e.button === 0 && setWarning(null);
    const pressed = (e: KeyboardEvent) => !(e.altKey || e.metaKey || /Back$/.test(e.key)) && setWarning(null);
    window.addEventListener("pointerup", touched);
    window.addEventListener("keydown", pressed);
    return () => {
      window.removeEventListener("pointerup", touched);
      window.removeEventListener("keydown", pressed);
      useApp.getState().dismissToast(warning);
    };
  }, [warning]);
  useStepBack("drawer", drawer && small ? () => setDrawer(false) : null);
  useStepBack("panel", phase === "calc" ? flow.backToDrawing : null);
  const warn = () => setWarning(useApp.getState().pushToast({ tone: "info", title: t("game:studio.backAgain"), body: t("game:studio.backAgainNote") }));
  useStepBack("work", (drawing || phase === "calc") && !empty && !warning ? warn : null);
  useStudioKeys(drawing, { tools, synthesize: () => void flow.synthesize(), hint: () => void flow.hint() });
  // Once something is on the bench the brief makes room for it; on a short window it starts closed.
  useEffect(() => setBrief(empty && window.innerHeight >= 640), [empty]);
  // Readers follow the panel when its contents change.
  useEffect(() => {
    if (seen.current !== phase && phase !== "solution") panel.current?.focus({ preventScroll: true });
    seen.current = phase;
  }, [phase]);

  const asked = useMemo(() => (phase === "calc" && built ? askedFor(built.molecule.facts, flow.pro) : undefined), [phase, built, flow.pro]);
  const effect = useMemo(() => built && effectFor(built.molecule.entry, built.molecule, built.analysis), [built]);
  const react = useCallback((of: Built) => setCue({ effect: effectFor(of.molecule.entry, of.molecule, of.analysis), aroma: of.molecule.entry ? (AROMAS[of.molecule.entry.key] ?? null) : null, id: Date.now() }), []);
  const celebrate = () => {
    if (!built || !result) return;
    flow.celebrate();
    react(built);
    audio.play({ kind: "victory", band: result.score.band });
  };

  /** What comes after this molecule: the visitor's next wish, another drawing, or home. */
  const next = useMemo(() => {
    const quest = QUESTS.find((q) => q.id === challenge?.quest);
    const have = new Set([...(codex?.storyMolecules ?? []), result?.key ?? ""]);
    const wish = quest && !quest.any ? quest.molecules.find((m) => !have.has(m)) : undefined;
    if (quest && wish) return { label: t("game:victory.nextWish", { name: nameOf(wish, i18n.language) }), run: () => attempt(() => play({ mode: "STORY_CLINIC", quest: quest.id, target: wish })) };
    if (quest || challenge?.mode === "DAILY_MYSTERY") return { label: t("game:victory.home"), run: () => go("hub") };
    const { mode, target } = challenge ?? { mode: "ZEN_SANDBOX" as const, target: null };
    return { label: t("game:victory.another"), run: () => (target ? attempt(() => play({ mode })) : void flow.again()) };
  }, [challenge, codex, result, flow, t, i18n.language]);

  if (!challenge) return null;
  const title = challenge.target && challenge.mode !== "STORY_CLINIC" ? nameOf(challenge.target, i18n.language) : t(`game:mode.${challenge.mode}.title`);
  const name = built?.molecule.entry ? nameOf(built.molecule.entry.key, i18n.language) : t("game:solution.thisMolecule");
  const band = built ? bandOf(built.molecule.base) : 1;

  const work = drawing ? null : (
    <div ref={panel} tabIndex={-1} className={cx("glass z-30 flex min-h-0 flex-col outline-none", tall ? "flex-1 border-x-0 border-b-0" : "shrink-0 border-y-0 border-s-0", low ? "w-[min(26.5rem,56%)]" : !tall && "w-[26.5rem]")}>
      {phase === "calc" && built && (
        <CalcPanel
          facts={built.molecule.facts}
          band={band}
          pro={flow.pro}
          onPro={(pro) => {
            flow.setPro(pro);
            setCalcMode(pro ? "PRO" : "VISUAL");
          }}
          draft={flow.draft}
          onDraft={flow.patchDraft}
          mistakes={flow.mistakes}
          puzzleMissed={flow.puzzleMissed}
          firstTryGone={challenge.missedPro}
          busy={flow.busy}
          onCheck={() => void flow.answer("check")}
          onSkip={() => void flow.answer("skip")}
          onBack={flow.backToDrawing}
        />
      )}
      {phase === "solution" && built && <SolutionPanel facts={built.molecule.facts} name={name} onNext={celebrate} />}
      {phase === "victory" && built && result && <VictoryPanel built={built} result={result} challenge={challenge} onReplay={() => react(built)} primary={next} onKeep={() => void flow.again(true)} />}
    </div>
  );

  const stage = (
    <SimulatorHostViewport
      key={theme}
      skin={skin}
      locked={!drawing}
      className={cx("size-full", small && drawing && flat && "invisible")}
      onViewer={setViewer}
      overlay={(box) => (
        <>
          {letters && <ElementLetters box={box} viewer={viewer} />}
          <LivingVfxOverlayCanvas box={box} viewer={viewer} analysis={built?.analysis ?? analysis} positions={livePositions} cue={cue} />
          {guide.beckon === "stage" && <span className="beckon pointer-events-none absolute start-1/2 top-1/2 z-20 -ms-8 -mt-8 size-16 !rounded-full border-2 border-accent" data-testid="beckon-stage" />}
          {drawing && flow.blueprint && <Blueprint molecule={flow.blueprint} onClose={flow.closeBlueprint} />}
          {phase === "victory" && <Orbit mood={effect === "ENERGETIC_SPARK" ? "spin" : "cheer"} outfit={outfit} size={small ? 64 : 104} className="pointer-events-none absolute bottom-4 start-4 z-20" />}
        </>
      )}
    />
  );
  const coach = <Coach flow={flow} guide={guide.step} onSkipGuide={guide.skip} size={low ? 40 : small ? 48 : 76} strip={small} />;

  return (
    <div className={cx("h-full", low ? "grid grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)_auto] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]" : "flex flex-col")} data-testid="studio" data-phase={phase} data-shape={shape}>
      <header className={cx("glass z-30 flex shrink-0 items-center border-x-0 border-t-0", low ? "col-span-2 gap-2 px-2" : "gap-x-4 gap-y-1 px-3 py-2 max-md:flex-wrap max-md:gap-x-2 max-md:pt-[calc(0.5rem+env(safe-area-inset-top))]")}>
        <button type="button" onClick={() => go("hub")} className="flex h-9 items-center gap-1 rounded px-2 text-sm text-ink-2 hover:bg-surface-3 hover:text-ink" data-testid="studio-back"><ChevronLeft className="size-4" aria-hidden="true" />{t("game:nav.hub")}</button>
        <h1 className="game-display min-w-0 truncate text-md text-ink">{title}</h1>
        {challenge.mode === "DAILY_MYSTERY" && drawing && <MysteryTimer startedAt={startedAt} />}
        <div className={cx("flex min-w-0 flex-1 items-center justify-end", low ? "gap-2" : "gap-4 max-md:order-last max-md:basis-full max-md:justify-start max-md:gap-3")}>
          <span className="min-w-20 truncate rounded-full bg-surface-2 px-3 py-1 text-center font-mono text-sm text-ink hairline" data-testid="formula-pill">{empty ? "–" : <Formula value={drawn.formula} />}</span>
          <BandGauge score={live?.base ?? null} className="w-full max-w-sm" />
        </div>
        <div className="flex items-center gap-1 max-md:ms-auto">
          <SettingsMenu />
          <IconButton label={t("game:drawer.title")} active={drawer} aria-expanded={drawer} onClick={() => setDrawer(!drawer)} tooltipSide="bottom" data-testid="toggle-drawer"><PanelRight className="size-4" /></IconButton>
        </div>
      </header>

      <div className={cx("relative flex min-h-0 flex-1", tall && "flex-col overflow-y-auto", low && !drawing && "col-span-2 row-span-2")}>
        {tall && drawing && (
          <div className="glass z-20 shrink-0 border-x-0 border-t-0">
            <button type="button" onClick={() => setBrief(!brief)} aria-expanded={brief} className="flex w-full items-center justify-between px-4 text-sm text-ink-2" data-testid="toggle-brief">{t("game:studio.brief")}<ChevronDown className={cx("size-4 transition-transform", brief && "rotate-180")} aria-hidden="true" /></button>
            {brief && <Mission mystery={mystery} className="max-h-[36vh] overflow-auto pt-0" />}
          </div>
        )}
        {low && drawing && (
          <div className="absolute start-2 top-2 z-30 max-w-[min(22rem,calc(100%-7.5rem))]">
            <button type="button" onClick={() => setBrief(!brief)} aria-expanded={brief} className="glass flex items-center gap-1.5 rounded-full px-3.5 text-sm text-ink-2" data-testid="toggle-brief">{t("game:studio.brief")}<ChevronDown className={cx("size-4 transition-transform", brief && "rotate-180")} aria-hidden="true" /></button>
            {brief && <Mission mystery={mystery} className="glass mt-1.5 max-h-[46vh] overflow-auto rounded-lg !p-3" />}
          </div>
        )}
        {shape === "wide" && drawing && (
          <div className="glass z-30 flex min-h-0 w-[26.5rem] shrink-0 flex-col border-y-0 border-s-0">
            <Mission mystery={mystery} className="max-h-[44%] shrink-0 overflow-auto" />
            <Sketch2D className="min-h-40 flex-1 border-y border-line" {...drawn} />
            <div className="shrink-0 p-4">{coach}</div>
          </div>
        )}
        {!tall && work}
        {/* One element for every phase and size, so that the canvas is never rebuilt on the way. */}
        <div className={cx("relative min-h-0 min-w-0", tall && !drawing ? "h-[34%] shrink-0" : "flex-1", tall && drawing && "min-h-40")}>
          {stage}
          {small && drawing && flat && <Sketch2D className="!absolute inset-0 z-10" {...drawn} />}
          {small && drawing && (
            <div className="absolute end-2 top-2 z-30">
              <Segmented value={flat ? "2D" : "3D"} onChange={(v) => setFlat(v === "2D")} label={t("game:studio.view")} options={[{ value: "3D", label: "3D" }, { value: "2D", label: "2D" }]} />
            </div>
          )}
        </div>
        {tall && work}
        {drawer && (
          <Drawer live={live} drawing={drawing} {...(asked ? { asked } : {})} {...(small ? { className: cx("absolute inset-y-0 end-0 z-40 bg-surface-1", tall ? "w-[min(20rem,88vw)]" : "w-[min(20rem,100%)]") } : {})} />
        )}
        {drawer && small && <IconButton label={t("game:drawer.close")} onClick={() => setDrawer(false)} className="absolute end-1 top-1 z-50"><X className="size-4" /></IconButton>}
      </div>
      {small && drawing && <div className={cx("z-30 min-w-0 shrink-0 bg-surface-1", low ? "px-2 py-1" : "px-3 pt-2")}>{coach}</div>}
      {drawing && <Dock side={low} tools={tools} ready={ready} busy={flow.busy} onSynthesize={() => void flow.synthesize()} beckon={guide.beckon} />}
    </div>
  );
}
