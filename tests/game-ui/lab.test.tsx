/** The museum on the lab's wall: last month's three best chemists, each with a molecule in a niche, in whichever lab one stands. */
import { act } from "react";
import { createRoot } from "react-dom/client";
import * as THREE from "three";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LabStage } from "@/game/lab/LabStage";
import { buildRoom, HOME } from "@/game/lab/room";
import type { Stage3DProps, StageTools } from "@/game/scene/Stage3D";
import { useSeason } from "@/game/state/season";
import type { Leaderboard } from "@shared/api.ts";

/** Drawing the room needs a graphics card; building it does not. */
vi.mock("@/game/scene/Stage3D", () => ({ Stage3D: ({ scene }: Stage3DProps) => <div data-testid="scene">{scene}</div> }));

/** Without a canvas to paint on, the floor and the sky are plain. */
beforeAll(() => void vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null));

const tools = { scene: new THREE.Group(), camera: new THREE.PerspectiveCamera(), software: true, still: true, redraw: () => undefined } as Partial<StageTools> as StageTools;
const wall = (molecules: readonly (string | null)[]) => {
  const { object } = buildRoom(tools, { layout: { items: [], outfit: null }, theme: "quantum-midnight", skin: "DEFAULT_CPK", mascot: false, exhibits: molecules.map((molecule, i) => ({ rank: i + 1, molecule })) });
  object.updateMatrixWorld(true);
  return { niches: object.getObjectsByProperty("name", "niche"), pieces: object.getObjectsByProperty("name", "exhibit") };
};

/** The outermost points of every atom, to each side and up and down. The bonds run between them and are thinner. */
function outermost(piece: THREE.Object3D): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const [each, at, size, turn] = [new THREE.Matrix4(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Quaternion()];
  piece.traverse((part) => {
    if (!(part instanceof THREE.InstancedMesh) || !(part.geometry instanceof THREE.SphereGeometry)) return;
    for (let atom = 0; atom < part.count; atom++) {
      part.getMatrixAt(atom, each);
      each.premultiply(part.matrixWorld).decompose(at, turn, size);
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) out.push(new THREE.Vector3(at.x + x * size.x, at.y + y * size.x, at.z));
    }
  });
  return out;
}

describe("the museum on the lab's wall", () => {
  it("has a niche for each champion, and a bare wall while there is none", () => {
    expect(wall([])).toEqual({ niches: [], pieces: [] });
    const { niches, pieces } = wall(["water", "sucrose", "caffeine", "ethanol"]);
    expect([niches.length, pieces.length]).toEqual([3, 3]);
    // A champion of the seasons before molecules were remembered has a place, and nothing to show in it.
    const gap = wall(["water", null]);
    expect([gap.niches.length, gap.pieces.length]).toEqual([2, 1]);
  });

  it("keeps every molecule inside its frame, from where the player stands and from straight ahead, however it turns", () => {
    const { niches, pieces } = wall(["folic-acid", "chlorophyll-a", "sucrose"]);
    expect(pieces).toHaveLength(3);
    const home = new THREE.Vector3(...HOME);
    pieces.forEach((piece, i) => {
      const niche = niches[i]!.position;
      const inside = 0.6 + 0.04; // to the middle of the frame's bars
      for (let turn = 0; turn < 24; turn++) {
        piece.rotation.y = (turn * Math.PI) / 12;
        piece.updateMatrixWorld(true);
        const points = outermost(piece);
        expect(points.length).toBeGreaterThan(100);
        for (const point of points) {
          const seen = home.clone().lerp(point, (home.z - niche.z) / (home.z - point.z)); // where the wall shows it
          if (Math.max(Math.abs(seen.x - niche.x), Math.abs(seen.y - niche.y), Math.abs(point.x - niche.x), Math.abs(point.y - niche.y)) > inside) {
            throw new Error(`exhibit ${i + 1} leaves its frame at turn ${turn}: ${seen.x - niche.x}, ${seen.y - niche.y}`);
          }
        }
      }
    });
  });
});

describe("a lab on the screen", () => {
  afterEach(() => useSeason.setState({ board: null }));

  it("shows the museum as soon as the standings are there, to whoever looks at it", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => root.render(<LabStage layout={{ items: [], outfit: null }} theme="quantum-midnight" label="Somebody's lab" />));
    const shown = () => (JSON.parse(container.textContent!) as unknown[])[4];
    expect(shown()).toEqual([]);
    const museum = ["water", "sucrose", "caffeine", "ethanol"].map((molecule, i) => ({ rank: i + 1, molecule }));
    act(() => useSeason.setState({ board: { museum } as Partial<Leaderboard> as Leaderboard }));
    expect(shown()).toEqual(museum.slice(0, 3));
    act(() => root.unmount());
  });
});
