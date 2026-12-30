/** Simulate's IR spectrum: the same plot, bands and units as the Quantum workspace's. */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { formatNumber } from "@/lib/i18n";
import { SpectrumPlot } from "../quantum/SpectrumPlot";
import { aroundLines, curveGrid, irSpectrum, modeLines, vibrationalRange } from "../quantum/spectra";

/** Half-width of the bands at half their height, cm⁻¹ (stated under the plot: results.broadening). */
const HWHM = 10;

export function IrSpectrum({ frequencies, intensities, onPick, selected }: { frequencies: number[]; intensities: number[]; onPick?: (index: number) => void; selected?: number | null }) {
  const { t, i18n } = useTranslation();
  const data = useMemo(() => {
    // The modes that move or turn the whole molecule come out near zero: they are no bands.
    const lines = modeLines(frequencies, intensities).filter((l) => l.x > 10);
    const bands = lines.map((l) => l.x);
    const x = curveGrid(...vibrationalRange(bands, HWHM), aroundLines(bands, HWHM));
    return { lines, x, y: irSpectrum(lines, x, HWHM) };
  }, [frequencies, intensities]);
  const n = (v: number, digits: number) => formatNumber(v, i18n.language, digits, true);
  return (
    <SpectrumPlot
      x={data.x}
      y={data.y}
      sticks={data.lines}
      xLabel={t("results.wavenumber")}
      yLabel={t("quantum.epsilon")}
      invertX
      selected={selected}
      onPick={onPick}
      stickTitle={(l) => `${n(l.x, 1)} cm⁻¹ · ${n(l.y, 2)} km/mol`}
      testId="ir-spectrum"
    />
  );
}
