/** The illuminated podium: three hexagonal steps, a medal over each. */
import * as THREE from "three";
import { MEDAL_CODES } from "@shared/rewards.ts";
import { medalObject } from "../medals/medal3d";
import { studioLights } from "./molecule";
import { Stage3D } from "./Stage3D";

const STEPS = [
  { x: 0, h: 1.25, color: "#f2b92f" },
  { x: -2.1, h: 0.85, color: "#c8d3de" },
  { x: 2.1, h: 0.6, color: "#d08a68" },
] as const;

/** `filled` steps carry their medal; the others wait. */
export function Podium({ filled, label, className }: { filled: readonly boolean[]; label: string; className?: string }) {
  return (
    <Stage3D
      scene={`podium:${filled.map(Number).join("")}`}
      label={label}
      {...(className ? { className } : {})}
      view={{ position: [0, 1.7, 9.4], target: [0, 1.65, 0], fov: 32, yaw: [-0.45, 0.45], pitch: [-0.12, 0.25] }}
      testId="podium"
      build={({ scene, renderer }) => {
        studioLights(scene, 0.8);
        const object = new THREE.Group();
        const medals = STEPS.map(({ x, h, color }, i) => {
          const body = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 1, h, 6), new THREE.MeshStandardMaterial({ color: "#3b4a72", roughness: 0.55, metalness: 0.2 }));
          body.position.set(x, h / 2, 0);
          const top = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.92, 0.08, 6), new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.4, emissive: color, emissiveIntensity: 0.35 }));
          top.position.set(x, h + 0.04, 0);
          const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.85, 3.4, 28, 1, true), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.09, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
          beam.position.set(x, h + 1.7, 0);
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
