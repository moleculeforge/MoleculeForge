import { useTranslation } from "react-i18next";
import type { MedalCode } from "@shared/rewards.ts";
import { svgUrl } from "../lib/svg";
import { medalMarkup } from "./medalSvg";

export function Medal({ code, stars = 0, width = 64, className }: { code: MedalCode; stars?: number; width?: number; className?: string }) {
  const { t } = useTranslation();
  return <img src={svgUrl(medalMarkup(code, { stars }))} width={width} height={Math.round(width * 1.3)} alt={t(`game:medal.${code}.name`)} className={className} draggable={false} />;
}
