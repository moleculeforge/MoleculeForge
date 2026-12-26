import { useTranslation } from "react-i18next";
import type { GameTheme, LabLayout } from "@shared/api.ts";
import type { AtomSkin } from "@shared/rewards.ts";
import { Stage3D } from "../scene/Stage3D";
import { buildRoom, type Exhibit, type RoomOptions } from "./room";

/** A Cozy Lab in 3D: a backdrop, a place to visit, or a room to arrange. */
export function LabStage({ layout, theme, skin = "DEFAULT_CPK", mascot = false, exhibits = [], label, near = false, className, fallback, selected = null, onSelect, onMove }: {
  layout: LabLayout; theme: GameTheme; skin?: AtomSkin; mascot?: boolean; exhibits?: readonly Exhibit[]; label: string; near?: boolean; className?: string; fallback?: React.ReactNode;
} & Pick<RoomOptions, "selected" | "onSelect" | "onMove">) {
  const { t } = useTranslation();
  return (
    <Stage3D
      key={theme}
      scene={JSON.stringify([layout, theme, skin, mascot, exhibits, selected])}
      label={label}
      {...(className ? { className } : {})}
      testId="lab-stage"
      view={{ position: near ? [4.2, 3.1, 5.4] : [5.4, 3.5, 7.2], target: near ? [0, 0.9, 0] : [-0.1, 1.15, -1], fov: 40, yaw: [-0.75, 0.6], pitch: [-0.2, 0.3] }}
      build={(tools) => buildRoom(tools, { layout, theme, skin, mascot, exhibits, selected, ...(onSelect ? { onSelect } : {}), ...(onMove ? { onMove } : {}) })}
      fallback={fallback ?? <p className="p-6 text-center text-sm text-ink-3">{t("game:lab.no3d")}</p>}
    />
  );
}
