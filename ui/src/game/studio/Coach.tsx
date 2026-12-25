/** Orbit at the bench: running advice while drawing, an answer when asked, and up to three hints. */
import { Lightbulb, X } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Button, IconButton } from "@/design-system/primitives";
import { MoleculeThumbnail } from "@/features/library/MoleculeThumbnail";
import type { Wedge } from "@/ipc/schema";
import { analyze, displayFormula } from "@shared/canonical.ts";
import { bridge, useStudio } from "../bridge/adapter";
import { docFromStructure, mapNativeStateToCanonicalSnapshot, wedgesFor } from "../bridge/snapshot";
import { nameOf, structures } from "../lib/chem";
import { type Advice, adviceFor } from "../mascot/coach";
import type { OrbitMood } from "../mascot/Orbit";
import { useGame } from "../state/game";
import { OrbitSays } from "../ui/parts";
import type { Flow, Remark } from "./flow";
import type { GuideStep } from "./guide";
import { HINT_LEVELS } from "./hints";

/** The drawing to copy, as a chemist would put it on paper. */
export function Blueprint({ molecule, onClose }: { molecule: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { doc, wedges } = useMemo(() => {
    const drawing = docFromStructure(structures[molecule]!);
    return { doc: drawing, wedges: wedgesFor(drawing, analyze(mapNativeStateToCanonicalSnapshot(drawing.molecule))) as Wedge[] };
  }, [molecule]);
  const name = nameOf(molecule, i18n.language);
  return (
    <figure className="glass absolute start-3 top-3 z-30 w-64 rounded-xl p-2 shadow-2 max-md:w-48" data-testid="blueprint">
      <div className="relative aspect-[4/3] rounded-lg bg-surface-2">
        <MoleculeThumbnail molecule={doc.molecule} layout={doc.layout} wedges={wedges} label={t("game:hint.blueprintOf", { name })} />
      </div>
      <figcaption className="flex items-center justify-between gap-2 ps-2 pt-1 text-xs text-ink-2">
        {name}
        <IconButton size="sm" label={t("game:hint.close")} onClick={onClose}><X className="size-3.5" /></IconButton>
      </figcaption>
    </figure>
  );
}

function AdviceText({ advice }: { advice: Advice }) {
  const { t } = useTranslation();
  return <>{t(`game:coach.${advice.key}`, advice.params)}</>;
}

/** Turn mirrored centres and double bonds over. */
const turnOver = (flip: NonNullable<Advice["flip"]>) => {
  for (const a of flip.atoms) bridge.invert(a);
  for (const b of flip.bonds) bridge.turnDouble(b);
};

function RemarkText({ remark }: { remark: Remark }) {
  const { t, i18n } = useTranslation();
  if (remark.kind === "advice") return <AdviceText advice={remark.advice} />;
  if (remark.kind === "chooseAtom") return <>{t(remark.step > 0 ? "game:remark.chargeUp" : "game:remark.chargeDown")}</>;
  if (remark.kind === "other") {
    return (
      <>
        {remark.key ? t("game:remark.other", { name: nameOf(remark.key, i18n.language) }) : t("game:remark.otherUnknown", { formula: displayFormula(remark.formula) })} <AdviceText advice={remark.advice} />
      </>
    );
  }
  if (remark.kind === "madeRoom") return <>{t("game:remark.madeRoom", { count: remark.count })}</>;
  if (remark.kind !== "hint") return <>{t(`game:remark.${remark.kind}`)}</>;
  const { hint } = remark;
  const name = nameOf(hint.target, i18n.language);
  if (hint.kind === "groups") {
    const list = hint.groups.map(([g, n]) => `${t(`game:group.${g}`)}${n > 1 ? ` × ${n}` : ""}`).join(", ");
    return <>{list ? t("game:hint.groups", { name, list }) : t("game:hint.noGroups", { name })}</>;
  }
  if (hint.kind === "shape") return <>{t("game:hint.shape", { name, formula: hint.formula, rings: hint.rings, aromatic: hint.aromatic })}{hint.stereo > 0 && <> {t("game:hint.stereo", { count: hint.stereo })}</>}</>;
  return <>{t("game:hint.blueprint", { name })}</>;
}

export function Coach({ flow, guide, onSkipGuide, size = 76, strip = false }: { flow: Flow; guide: GuideStep | null; onSkipGuide: () => void; size?: number; strip?: boolean }) {
  const { t } = useTranslation();
  const outfit = useGame((s) => s.lab.outfit);
  const report = useStudio((s) => s.report);
  const analysis = useStudio((s) => s.analysis);
  const snapshot = useStudio((s) => s.snapshot);
  const { remark, challenge, wanted, busy } = flow;
  const running = adviceFor(report, analysis, snapshot, wanted);
  const advice = remark?.kind === "advice" || remark?.kind === "other" ? remark.advice : remark ? null : running;
  const mystery = challenge?.mode === "DAILY_MYSTERY";
  const used = challenge?.hints ?? 0;
  const mood: OrbitMood = guide === "synthesize" || (!remark && running.key === "ready") ? "cheer" : remark && remark.kind !== "hint" ? "think" : "calm";
  const flip = advice?.flip;

  return (
    <OrbitSays
      outfit={outfit}
      size={size}
      strip={strip}
      mood={mood}
      live={Boolean(remark || guide)}
      text={guide ? t(`game:intro.${guide}`) : remark ? <RemarkText remark={remark} /> : <AdviceText advice={running} />}
    >
      {guide ? (
        <Button size="sm" variant="ghost" onClick={onSkipGuide} data-testid="skip-intro">{t("game:intro.skip")}</Button>
      ) : (
        <>
          {remark?.kind === "other" && <Button size="sm" onClick={() => void flow.synthesize(true)} disabled={busy} data-testid="score-anyway">{t("game:remark.anyway")}</Button>}
          {flip && <Button size="sm" onClick={() => turnOver(flip)} data-testid="turn-over">{t("game:remark.turnOver", { count: flip.atoms.length + flip.bonds.length })}</Button>}
          <Button size="sm" variant="ghost" icon={<Lightbulb className="size-3.5" />} onClick={() => void flow.hint()} disabled={busy} title={t("game:hint.key")} data-testid="ask-hint">
            {!mystery && used >= HINT_LEVELS ? t("game:hint.again") : t("game:hint.ask", { percent: 5 })}
          </Button>
        </>
      )}
    </OrbitSays>
  );
}
