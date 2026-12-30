/** `<ElementLetters>`: the letter of its element on every atom of the simulator's canvas, drawn again after each of its frames. */
import { useEffect, useRef } from "react";
import { atomRadii } from "@/features/canvas/structureMeshes";
import type { ViewerHandle } from "@/features/canvas/Viewer3D";
import { useEditor } from "@/state/editor";
import type { HostBox } from "../bridge/viewportHost";
import { type Ball, drawLetters, lettered } from "./letters";

export function ElementLetters({ box, viewer }: { box: HostBox; viewer: ViewerHandle | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const g = element?.getContext("2d");
    if (!element || !g || !viewer) return;
    const family = getComputedStyle(element).fontFamily || "sans-serif";
    const paint = () => {
      const { molecule } = useEditor.getState().doc;
      const radii = atomRadii(molecule, "ball-and-stick", () => 0);
      const balls = molecule.atoms.flatMap((a, i): Ball[] => {
        const p = viewer.project([a.x, a.y, a.z]);
        return p ? [{ symbol: a.el, ...p, r: p.scale * radii[i]! }] : [];
      });
      g.setTransform(box.pixelRatio, 0, 0, box.pixelRatio, 0, 0);
      g.clearRect(0, 0, box.width, box.height);
      drawLetters(g, lettered(balls, box.width, box.height), family);
    };
    // The scene says when it has been drawn, so the letters stay on their atoms and cost nothing while the picture is still.
    const { scene } = viewer;
    const before = scene.onAfterRender;
    scene.onAfterRender = (...drawn) => {
      before.apply(scene, drawn);
      paint();
    };
    viewer.requestRender();
    return () => {
      scene.onAfterRender = before;
    };
  }, [viewer, box]);

  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      data-testid="element-letters"
      className="pointer-events-none absolute inset-0 z-10"
      width={Math.round(box.width * box.pixelRatio)}
      height={Math.round(box.height * box.pixelRatio)}
      style={{ width: box.width, height: box.height }}
    />
  );
}
