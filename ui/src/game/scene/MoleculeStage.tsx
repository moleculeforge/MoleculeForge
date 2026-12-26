/** A turning molecule on a transparent background, with its drawing in two dimensions where 3D is unavailable. */
import { useMemo } from "react";
import * as THREE from "three";
import { cx } from "@/design-system/primitives";
import { elementByZ } from "@shared/chemistryConstants.ts";
import type { Snapshot } from "@shared/graph.ts";
import type { AtomSkin } from "@shared/rewards.ts";
import { svgUrl } from "../lib/svg";
import { type Ball, drawLetters, lettered, seenBy } from "../vfx/letters";
import { moleculeMarkup } from "./flat";
import { ballCentres, ballRadius, moleculeObject, reach, studioLights } from "./molecule";
import { Stage3D, type StageTools } from "./Stage3D";

/** A canvas over the scene's own that writes each atom's element on it. */
function lettersOver(snapshot: Snapshot, { renderer, camera }: StageTools): { after: () => void; dispose: () => void } {
  const canvas = document.createElement("canvas");
  canvas.className = "pointer-events-none absolute inset-0 size-full";
  canvas.setAttribute("aria-hidden", "true");
  canvas.dataset.testid = "element-letters";
  renderer.domElement.after(canvas);
  const g = canvas.getContext("2d");
  const family = getComputedStyle(canvas).fontFamily || "sans-serif";
  const at = ballCentres(snapshot);
  return {
    dispose: () => canvas.remove(),
    after: () => {
      if (!g) return;
      // The same number of pixels as the picture underneath.
      const { width, height } = renderer.domElement;
      if (canvas.width !== width || canvas.height !== height) [canvas.width, canvas.height] = [width, height];
      const ratio = renderer.getPixelRatio();
      const balls = snapshot.atoms.flatMap((a, i): Ball[] => {
        const p = seenBy(camera, at[i]!, width / ratio, height / ratio);
        return p ? [{ symbol: elementByZ(a.z)?.symbol ?? "", ...p, r: p.scale * ballRadius(a.z) }] : [];
      });
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.clearRect(0, 0, width / ratio, height / ratio);
      drawLetters(g, lettered(balls, width / ratio, height / ratio), family);
    },
  };
}

export function MoleculeStage({ snapshot, id, label, skin = "DEFAULT_CPK", letters = false, spin = 0.35, className, draggable = true }: {
  snapshot: Snapshot; id: string; label: string; skin?: AtomSkin; letters?: boolean; spin?: number; className?: string; draggable?: boolean;
}) {
  const size = reach(snapshot);
  return (
    <Stage3D
      scene={`${id}:${skin}:${letters}`}
      label={label}
      spin={spin}
      draggable={draggable}
      {...(className ? { className } : {})}
      view={{ position: [0, size * 0.5, size * 3.35], fov: 38 }}
      build={(tools) => {
        const { renderer, scene, software } = tools;
        studioLights(scene);
        const object = new THREE.Group();
        object.add(moleculeObject(snapshot, { skin, renderer, software }));
        return { object, ...(letters ? lettersOver(snapshot, tools) : {}) };
      }}
      fallback={<FlatMolecule snapshot={snapshot} />}
    />
  );
}

/** The molecule as a still picture. */
export function FlatMolecule({ snapshot, className }: { snapshot: Snapshot; className?: string }) {
  const url = useMemo(() => svgUrl(moleculeMarkup(snapshot, { width: 400, height: 400 })), [snapshot]);
  return <img src={url} alt="" draggable={false} className={cx("object-contain", className ?? "size-full max-h-64")} />;
}
