import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { GameTheme, LabLayout } from "@shared/api.ts";
import type { AtomSkin } from "@shared/rewards.ts";
import { Stage3D } from "../scene/Stage3D";
import { loadBoard, useSeason } from "../state/season";
import { buildRoom, HOME, type RoomOptions } from "./room";

/** A Cozy Lab in 3D: a backdrop, a place to visit, or a room to arrange. */
export function LabStage({ layout, theme, skin = "DEFAULT_CPK", mascot = false, label, near = false, className, fallback, selected = null, onSelect, onMove }: {
  layout: LabLayout; theme: GameTheme; skin?: AtomSkin; mascot?: boolean; label: string; near?: boolean; className?: string; fallback?: React.ReactNode;
} & Pick<RoomOptions, "selected" | "onSelect" | "onMove">) {
  const { t } = useTranslation();
  // The museum on the wall is the same in every lab. Whoever comes in by a link has not asked for it yet.
  const museum = useSeason((s) => s.board?.museum);
  useEffect(() => {
    if (!useSeason.getState().board) void loadBoard();
  }, []);
  const exhibits = useMemo(() => museum?.slice(0, 3).map(({ rank, molecule }) => ({ rank, molecule })) ?? [], [museum]);
  return (
    <Stage3D
      key={theme}
      scene={JSON.stringify([layout, theme, skin, mascot, exhibits, selected])}
      label={label}
      {...(className ? { className } : {})}
      testId="lab-stage"
      view={{ position: near ? [4.2, 3.1, 5.4] : HOME, target: near ? [0, 0.9, 0] : [-0.1, 1.15, -1], fov: 40, yaw: [-0.75, 0.6], pitch: [-0.2, 0.3] }}
      build={(tools) => buildRoom(tools, { layout, theme, skin, mascot, exhibits, selected, ...(onSelect ? { onSelect } : {}), ...(onMove ? { onMove } : {}) })}
      fallback={fallback ?? <p className="p-6 text-center text-sm text-ink-3">{t("game:lab.no3d")}</p>}
    />
  );
}
