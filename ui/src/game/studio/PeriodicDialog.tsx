/** All 28 elements of the game in their places in the periodic table. */
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/design-system/overlays";
import { formatNumber } from "@/lib/i18n";
import { ELEMENTS } from "@shared/chemistryConstants.ts";
import { swatch } from "../lib/colors";

/** [group, period] by atomic number. */
const PLACES: Readonly<Record<number, readonly [number, number]>> = {
  1: [1, 1], 2: [18, 1], 3: [1, 2], 5: [13, 2], 6: [14, 2], 7: [15, 2], 8: [16, 2], 9: [17, 2], 10: [18, 2], 11: [1, 3], 12: [2, 3], 13: [13, 3], 14: [14, 3], 15: [15, 3],
  16: [16, 3], 17: [17, 3], 18: [18, 3], 19: [1, 4], 20: [2, 4], 26: [8, 4], 27: [9, 4], 29: [11, 4], 30: [12, 4], 35: [17, 4], 47: [11, 5], 53: [17, 5], 78: [10, 6], 79: [11, 6],
};

export function PeriodicDialog({ open, onOpenChange, onPick, current }: { open: boolean; onOpenChange: (open: boolean) => void; onPick: (symbol: string) => void; current: string }) {
  const { t, i18n } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("game:periodic.title")} description={t("game:periodic.note")} width="xl">
      <div className="grid grid-cols-5 gap-1.5 low:max-md:grid-cols-10 md:grid-cols-[repeat(18,minmax(0,1fr))] md:grid-rows-6 md:gap-1" data-testid="periodic-28">
        {ELEMENTS.map((e) => {
          const [group, period] = PLACES[e.z]!;
          const { color, ink } = swatch(e.symbol);
          return (
            <button
              key={e.z}
              type="button"
              onClick={() => onPick(e.symbol)}
              aria-pressed={current === e.symbol}
              className="flex aspect-square min-w-0 flex-col items-center justify-center rounded-sm shadow-[inset_0_0_0_1px_rgb(0_0_0/0.16)] outline-offset-2 transition-transform duration-2 hover:scale-105 aria-pressed:ring-2 aria-pressed:ring-accent md:[grid-column:var(--group)] md:[grid-row:var(--period)]"
              style={{ "--group": group, "--period": period, background: color, color: ink } as CSSProperties}
              title={`${t(`elements:element.${e.symbol}`)}, ${formatNumber(e.weight, i18n.language, 3)} g/mol`}
              data-testid={`element-${e.symbol}`}
            >
              <span className="self-start ps-1 text-[9px] leading-none md:max-lg:hidden">{e.z}</span>
              <span className="font-mono text-md font-semibold leading-none">{e.symbol}</span>
              <span className="max-w-full truncate text-[9px] leading-[1.6] tracking-[-0.01em] md:max-lg:hidden">{t(`elements:element.${e.symbol}`)}</span>
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}
