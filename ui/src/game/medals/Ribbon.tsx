import { useTranslation } from "react-i18next";
import { svgUrl } from "../lib/svg";
import { type RibbonId, ribbonMarkup } from "./ribbons";

export function Ribbon({ id, width = 44, className }: { id: RibbonId; width?: number; className?: string }) {
  const { t } = useTranslation();
  return <img src={svgUrl(ribbonMarkup(id))} width={width} height={Math.round(width * 1.2)} alt={t(`game:ribbon.${id}.name`)} className={className} draggable={false} />;
}
