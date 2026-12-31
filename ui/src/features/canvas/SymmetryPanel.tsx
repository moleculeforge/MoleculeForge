/**
 * The inspector's Symmetry section: the point group of the structure as built (found by the
 * compute engine within a tolerance, kept up to date while editing) and Symmetrise, which moves
 * the atoms to where that symmetry puts them exactly, as one undoable step.
 */
import { Snowflake } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Segmented, cx } from "@/design-system/primitives";
import { api, type Symmetry } from "@/ipc/api";
import type { Atom } from "@/ipc/schema";
import { IS_LITE } from "@/lib/edition";
import { errorText } from "@/lib/errors";
import { formatNumber } from "@/lib/i18n";
import { withCoordinates } from "@/lib/molecule";
import { readPreference, writePreference } from "@/lib/preferences";
import { useEditor } from "@/state/editor";
import { commit } from "./actions";
import { addHydrogens } from "./io";
import { HelpButton } from "../manual/HelpButton";

/** How far (Å) an atom may be from where the symmetry puts it. */
export const TOLERANCES = { tight: 0.01, normal: 0.05, loose: 0.15 } as const;
export type ToleranceLevel = keyof typeof TOLERANCES;
const LEVELS = Object.keys(TOLERANCES) as ToleranceLevel[];

function savedLevel(): ToleranceLevel {
  const saved = readPreference("symmetryTolerance");
  return LEVELS.find((l) => l === saved) ?? "normal";
}

/** Gaussian's spelling of a point group ("C2v", "Dooh") as it is printed: C₂ᵥ, D∞h. */
export function PointGroupName({ name, className }: { name: string; className?: string }) {
  const sub = name.slice(1).replace("oo", "∞");
  return (
    <span className={className} title={name}>
      {name[0]}
      {sub && <sub>{sub}</sub>}
    </span>
  );
}

type Found = { atoms: Atom[]; tolerance: number; result: Symmetry } | { atoms: Atom[]; tolerance: number; error: string };

export function SymmetryPanel({ needsHydrogens }: { needsHydrogens: boolean }) {
  const { t, i18n } = useTranslation();
  const doc = useEditor((s) => s.doc);
  const atoms = doc.molecule.atoms;
  const [level, setLevel] = useState<ToleranceLevel>(savedLevel);
  const tolerance = TOLERANCES[level];
  const [found, setFound] = useState<Found | null>(null);
  const latest = useRef(doc);
  latest.current = doc;

  // Found again shortly after the structure stops changing (not on every streamed relaxation frame).
  useEffect(() => {
    if (IS_LITE || atoms.length === 0 || needsHydrogens) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api
        .symmetrize(latest.current.molecule, tolerance, { signal: controller.signal, timeoutMs: 30_000 })
        .then((result) => setFound({ atoms, tolerance, result }))
        .catch((err: unknown) => {
          if (!controller.signal.aborted) setFound({ atoms, tolerance, error: errorText(err) });
        });
    }, 400);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [atoms, tolerance, needsHydrogens]);

  if (IS_LITE || atoms.length === 0) return null;
  const current = found !== null && found.atoms === atoms && found.tolerance === tolerance;
  const result = found && "result" in found ? found.result : null;
  const exact = result !== null && result.maxShift < 1e-6;

  const symmetrise = () => {
    if (!current || !result || exact) return;
    const start = latest.current;
    const next = withCoordinates(start, result.molecule.atoms.map((a) => [a.x, a.y, a.z]));
    commit(t("history.symmetrize", { group: result.pointGroup }), next, { atoms: [], bonds: [] }, false, { relax: false });
  };

  return (
    <section className="border-b border-line p-4" aria-labelledby="symmetry-heading" data-testid="symmetry">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <h3 id="symmetry-heading" className="text-2xs font-semibold uppercase tracking-wide text-ink-3">{t("inspector.symmetry.title")}</h3>
          <HelpButton anchor="symmetry" className="-my-1" />
        </div>
        <Segmented
          size="sm"
          label={t("inspector.symmetry.tolerance")}
          value={level}
          onChange={(v) => {
            writePreference("symmetryTolerance", v);
            setLevel(v);
          }}
          options={LEVELS.map((l) => ({
            value: l,
            label: t(`inspector.symmetry.${l}`),
            title: t("inspector.symmetry.within", { tolerance: formatNumber(TOLERANCES[l], i18n.language, 2) }),
          }))}
        />
      </div>
      {needsHydrogens ? (
        <div className="mt-2 space-y-2">
          <p className="text-xs leading-5 text-ink-3">{t("inspector.symmetry.needsH")}</p>
          <Button size="sm" variant="secondary" onClick={() => void addHydrogens()} data-testid="symmetry-add-h">
            {t("history.addHydrogens")}
          </Button>
        </div>
      ) : (
        <div className="mt-2 space-y-2" aria-live="polite" aria-busy={!current}>
          <div className="flex items-baseline gap-2">
            <span className="text-2xs text-ink-3">{t("inspector.symmetry.pointGroup")}</span>
            <span
              className={cx("text-lg text-ink transition-opacity", !current && "opacity-50")}
              data-testid="point-group"
              data-point-group={current && result ? result.pointGroup : ""}
            >
              {result ? <PointGroupName name={result.pointGroup} /> : "—"}
            </span>
          </div>
          {current && found && "error" in found && <p className="text-xs leading-5 text-danger">{found.error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              icon={<Snowflake className="size-3.5" />}
              onClick={symmetrise}
              disabled={!current || !result || exact}
              data-testid="symmetrize"
            >
              {t("inspector.symmetry.symmetrize")}
            </Button>
            {current && result && (
              <span className="text-2xs leading-4 text-ink-3" data-testid="symmetry-shift">
                {exact
                  ? t("inspector.symmetry.exact")
                  : t("inspector.symmetry.moves", { shift: formatNumber(result.maxShift, i18n.language, 3) })}
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
