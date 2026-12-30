/** One medal to hold and turn all the way round. */
import { useTranslation } from "react-i18next";
import type { MedalCode } from "@shared/rewards.ts";
import { studioLights } from "../scene/molecule";
import { Stage3D } from "../scene/Stage3D";
import { Medal } from "./Medal";
import { medalObject } from "./medal3d";

export function MedalStage({ code, stars, className }: { code: MedalCode; stars: number; className?: string }) {
  const { t } = useTranslation();
  return (
    <Stage3D
      scene={`${code}:${stars}`}
      label={t("game:profile.medalStage", { name: t(`game:medal.${code}.name`) })}
      spin={0.5}
      testId="medal-stage"
      {...(className ? { className } : {})}
      view={{ position: [0, 0.35, 5.6], target: [0, 0.35, 0], fov: 34, pitch: [-0.5, 0.5] }}
      build={({ scene, renderer }) => {
        studioLights(scene, 0.9);
        return medalObject(code, stars, renderer);
      }}
      fallback={<Medal code={code} stars={stars} width={180} />}
    />
  );
}
