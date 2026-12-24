/** A turning molecule on a transparent background, with its drawing in two dimensions where 3D is unavailable. */
import { useMemo } from "react";
import * as THREE from "three";
import { cx } from "@/design-system/primitives";
import type { Snapshot } from "@shared/graph.ts";
import type { AtomSkin } from "@shared/rewards.ts";
import { svgUrl } from "../lib/svg";
import { moleculeMarkup } from "./flat";
import { moleculeObject, reach, studioLights } from "./molecule";
import { Stage3D } from "./Stage3D";

export function MoleculeStage({ snapshot, id, label, skin = "DEFAULT_CPK", spin = 0.35, className, draggable = true }: {
  snapshot: Snapshot; id: string; label: string; skin?: AtomSkin; spin?: number; className?: string; draggable?: boolean;
}) {
  const size = reach(snapshot);
  return (
    <Stage3D
      scene={`${id}:${skin}`}
      label={label}
      spin={spin}
      draggable={draggable}
      {...(className ? { className } : {})}
      view={{ position: [0, size * 0.5, size * 3.35], fov: 38 }}
      build={({ renderer, scene, software }) => {
        studioLights(scene);
        const object = new THREE.Group();
        object.add(moleculeObject(snapshot, { skin, renderer, software }));
        return { object };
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
