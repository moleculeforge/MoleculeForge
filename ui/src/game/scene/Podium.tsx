/** The illuminated podium: three hexagonal steps, a medal over each. */
import * as THREE from "three";
import { cx } from "@/design-system/primitives";
import { MEDAL_CODES } from "@shared/rewards.ts";
import { medalObject } from "../medals/medal3d";
import { studioLights } from "./molecule";
import { Stage3D } from "./Stage3D";

/** The box is five wide and three high, so with this camera a step stands over the middle of each third of it. */
const APART = 3;
const STEPS = [
  { x: 0, h: 1.25, color: "#f2b92f" },
  { x: -APART, h: 0.85, color: "#c8d3de" },
  { x: APART, h: 0.6, color: "#d08a68" },
] as const;

/** Light that is strongest at the step and gone before it reaches the top. */
function beamLight(): THREE.Texture {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [4, 128];
  const g = canvas.getContext("2d");
  if (g) {
    const fade = g.createLinearGradient(0, 0, 0, 128);
    for (const [at, grey] of [[0, 0], [0.45, 46], [0.8, 150], [1, 255]] as const) fade.addColorStop(at, `rgb(${grey} ${grey} ${grey})`);
    g.fillStyle = fade;
    g.fillRect(0, 0, 4, 128);
  }
  return new THREE.CanvasTexture(canvas);
}

/** `filled` steps carry their medal; the others wait. Three equal columns below it line up with the steps. */
export function Podium({ filled, label, className }: { filled: readonly boolean[]; label: string; className?: string }) {
  return (
    <Stage3D
      scene={`podium:${filled.map(Number).join("")}`}
      label={label}
      className={cx("mx-auto aspect-[5/3] w-full", className)}
      view={{ position: [0, 1.7, 9.4], target: [0, 1.65, 0], fov: 32, yaw: [-0.45, 0.45], pitch: [-0.12, 0.25] }}
      testId="podium"
      build={({ scene, renderer }) => {
        studioLights(scene, 0.8);
        const object = new THREE.Group();
        const light = beamLight();
        const medals = STEPS.map(({ x, h, color }, i) => {
          const body = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 1, h, 6), new THREE.MeshStandardMaterial({ color: "#3b4a72", roughness: 0.55, metalness: 0.2 }));
          body.position.set(x, h / 2, 0);
          const top = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.92, 0.08, 6), new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.4, emissive: color, emissiveIntensity: 0.35 }));
          top.position.set(x, h + 0.04, 0);
          const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.86, 2.9, 40, 1, true), new THREE.MeshBasicMaterial({ color, alphaMap: light, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false }));
          beam.position.set(x, h + 1.53, 0);
          object.add(body, top, beam);
          if (!filled[i]) return null;
          const medal = medalObject(MEDAL_CODES[i]!, 0, renderer);
          medal.object.scale.setScalar(0.62);
          medal.object.position.set(x, h + 0.82, 0.1);
          object.add(medal.object);
          return medal;
        });
        return {
          object,
          update: (t) => medals.forEach((m, i) => {
            if (!m) return;
            m.update(t);
            m.object.rotation.y = Math.sin(t * 0.55 + i * 1.7) * 0.55;
          }),
        };
      }}
    />
  );
}
