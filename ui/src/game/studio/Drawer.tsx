/** The studio's right drawer: live measurements and the two reference tables. */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Formula } from "@/design-system/formula";
import { cx, Segmented } from "@/design-system/primitives";
import { formatNumber } from "@/lib/i18n";
import { BOND_ENTHALPIES, ELEMENTS } from "@shared/chemistryConstants.ts";
import { enthalpyLabel } from "@shared/calculations.ts";
import { bridge } from "../bridge/adapter";
import { atomColor } from "../lib/colors";
import type { Asked, Live } from "./live";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line py-1.5 text-sm last:border-0">
      <dt className="text-ink-3">{label}</dt>
      <dd className="text-end tabular-nums text-ink">{children}</dd>
    </div>
  );
}

const NOTHING: ReadonlySet<Asked> = new Set();

/** `drawing`: the molecule can still be changed, so its stereocentres can be mirrored from here. */
export function Drawer({ live, asked = NOTHING, drawing = true, className }: { live: Live | null; asked?: ReadonlySet<Asked>; drawing?: boolean; className?: string }) {
  const { t, i18n } = useTranslation();
  const [tab, setTab] = useState<"now" | "elements" | "bonds">("now");
  const n = (v: number, digits: number) => formatNumber(v, i18n.language, digits, true);
  const secret = <span className="text-ink-3">{t("game:drawer.asked")}</span>;
  return (
    <aside className={cx("glass z-30 flex w-80 shrink-0 flex-col border-y-0 border-e-0", className)} aria-label={t("game:drawer.title")} data-testid="studio-drawer">
      <div className="p-3">
        <Segmented value={tab} onChange={setTab} label={t("game:drawer.title")} options={[{ value: "now", label: t("game:drawer.now") }, { value: "elements", label: t("game:drawer.elements") }, { value: "bonds", label: t("game:drawer.bonds") }]} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
        {tab === "now" && !live && <p className="text-sm text-ink-3">{t("game:drawer.empty")}</p>}
        {tab === "now" && live && (
          <>
            <dl>
              <Row label={t("game:drawer.formula")}><Formula value={live.formula} /></Row>
              <Row label={t("game:drawer.mass")}>{asked.has("mass") ? secret : <>{n(live.mass, 3)} g/mol</>}</Row>
              <Row label={t("game:drawer.charge")}>{asked.has("charge") ? secret : live.charge > 0 ? `+${live.charge}` : live.charge < 0 ? `−${-live.charge}` : "0"}</Row>
              <Row label={t("game:drawer.rings")}>{asked.has("rings") ? secret : t("game:drawer.ringCount", { rings: live.rings, aromatic: live.aromatic })}</Row>
              {live.unsaturation !== null && <Row label={t("game:drawer.unsaturation")}>{asked.has("unsaturation") ? secret : live.unsaturation}</Row>}
              <Row label={t(live.measured === null ? "game:drawer.arrows" : "game:drawer.measured")}>
                {asked.has("polarity") ? secret : live.ionic ? t("game:drawer.ions") : <>{live.measured === null ? n(live.dipole, 2) : `${n(live.measured, 2)} D`} ({t(live.polar ? "game:drawer.polar" : "game:drawer.nonpolar")})</>}
              </Row>
            </dl>
            {live.groups.length > 0 && (
              <>
                <h3 className="game-display mb-1 mt-4 text-sm text-ink">{t("game:drawer.groups")}</h3>
                <ul className="text-sm text-ink-2">
                  {live.groups.map(([g, count]) => <li key={g}>{t(`game:group.${g}`)}{count > 1 ? ` × ${count}` : ""}</li>)}
                </ul>
              </>
            )}
            {live.centres.length + live.doubles.length > 0 && (
              <>
                <h3 className="game-display mb-1 mt-4 text-sm text-ink">{t("game:drawer.stereo")}</h3>
                <ul className="space-y-1 text-sm text-ink-2">
                  {live.centres.map(({ atom, label }) => (
                    <li key={`c${atom}`} className="flex items-center justify-between gap-2">
                      {t("game:drawer.centre", { atom: atom + 1, label })}
                      {drawing && <button type="button" className="game-compact rounded-sm px-2 py-0.5 text-xs text-accent hover:bg-surface-3" onClick={() => bridge.invert(atom)} data-testid={`flip-centre-${atom}`}>{t("game:drawer.mirror")}</button>}
                    </li>
                  ))}
                  {live.doubles.map(({ bond, label }) => (
                    <li key={`d${bond}`} className="flex items-center justify-between gap-2">
                      {t("game:drawer.double", { bond: bond + 1, label })}
                      {drawing && <button type="button" className="game-compact rounded-sm px-2 py-0.5 text-xs text-accent hover:bg-surface-3" onClick={() => bridge.turnDouble(bond)} data-testid={`flip-double-${bond}`}>{t("game:drawer.turn")}</button>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
        {tab === "elements" && (
          <table className="w-full text-sm">
            <caption className="sr-only">{t("game:drawer.elements")}</caption>
            <thead>
              <tr className="text-start text-2xs text-ink-3"><th className="pb-1 text-start font-medium">{t("game:drawer.element")}</th><th className="pb-1 text-end font-medium">g/mol</th><th className="pb-1 text-end font-medium">χ</th></tr>
            </thead>
            <tbody>
              {ELEMENTS.map((e) => (
                <tr key={e.z} className="border-t border-line">
                  <td className="py-1"><span className="me-2 inline-block size-2.5 rounded-full align-baseline" style={{ background: atomColor(e.symbol) }} aria-hidden="true" /><span className="inline-block w-6 font-mono font-semibold">{e.symbol}</span><span className="text-ink-3">{t(`elements:element.${e.symbol}`)}</span></td>
                  <td className="text-end tabular-nums">{formatNumber(e.weight, i18n.language, 3)}</td>
                  <td className="text-end tabular-nums">{e.en === null ? "–" : n(e.en, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === "bonds" && (
          <table className="w-full text-sm">
            <caption className="mb-1 text-start text-xs text-ink-3">{t("game:drawer.bondsNote")}</caption>
            <thead>
              <tr className="text-2xs text-ink-3"><th className="pb-1 text-start font-medium">{t("game:drawer.bond")}</th><th className="pb-1 text-end font-medium">kJ/mol</th></tr>
            </thead>
            <tbody>
              {BOND_ENTHALPIES.map((b) => (
                <tr key={b.key} className="border-t border-line">
                  <td className="py-1 font-mono">{enthalpyLabel(b.key)}{b.key.endsWith("-ar") ? ` (${t("game:drawer.aromatic")})` : b.key.endsWith("-co2") ? " (CO₂)" : ""}</td>
                  <td className="text-end tabular-nums">{b.kj}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </aside>
  );
}
