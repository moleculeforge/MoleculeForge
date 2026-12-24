/** After signing in: what was built as a guest now belongs to the account. */
import { useTranslation } from "react-i18next";
import { Dialog } from "@/design-system/overlays";
import { Button } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import { Orbit } from "../mascot/Orbit";
import { dismissMerge, useGame } from "../state/game";

export function MergeDialog() {
  const { t, i18n } = useTranslation();
  const merged = useGame((s) => s.merged);
  const n = (v: number) => formatNumber(v, i18n.language, 0);
  const rows = merged ? ([["molecules", merged.newMolecules], ["points", merged.rankedPoints], ["stardust", merged.stardust]] as const).filter(([, value]) => value > 0) : [];
  return (
    <Dialog open={merged !== null} onOpenChange={(open) => !open && dismissMerge()} title={t("game:merge.title")} width="sm" footer={<Button variant="primary" onClick={dismissMerge} data-testid="merge-done">{t("game:merge.done")}</Button>}>
      {merged && (
        <div className="flex items-center gap-5" data-testid="merge" data-merged={merged.merged}>
          <Orbit mood="cheer" size={96} className="shrink-0" />
          <div className="min-w-0">
            <p className="text-md leading-6 text-ink">{t("game:merge.lead", { count: merged.merged })}</p>
            <dl className="mt-3 space-y-1 text-sm">
              {rows.map(([key, value]) => <div key={key} className="flex justify-between gap-4"><dt className="text-ink-2">{t(`game:merge.${key}`)}</dt><dd className="tabular-nums text-ink">{t("game:merge.plus", { value: n(value) })}</dd></div>)}
            </dl>
          </div>
        </div>
      )}
    </Dialog>
  );
}
