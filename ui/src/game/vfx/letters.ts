/**
 * Element letters on the atoms, so that nobody has to tell elements apart by colour alone: fluorine and
 * chlorine are both green, and red and green look alike to some players. They are drawn flat over the 3D
 * picture, as large as their ball, and only on balls whose middle can be seen.
 */
import type * as THREE from "three";
import { atomColor, inkOn } from "../lib/colors";

export interface Ball {
  readonly symbol: string;
  /** Middle and radius on the screen, in CSS pixels. */
  readonly x: number;
  readonly y: number;
  readonly r: number;
  /** Pixels that one ångström covers where the ball is: a nearer ball has more. */
  readonly scale: number;
}

/** A smaller letter could not be read. */
export const SMALLEST_LETTER = 8;
/** Height of a ball's letter in half-pixel steps, so that the browser can reuse the shapes it has drawn. */
export const letterSize = (ball: Ball): number => Math.round(ball.r * (ball.symbol.length > 1 ? 1.12 : 1.36) * 2) / 2;

/** The balls whose letter is shown: large enough, on the canvas, and with no nearer ball over the letter. */
export function lettered(balls: readonly Ball[], width: number, height: number): Ball[] {
  return balls.filter((b, i) =>
    letterSize(b) >= SMALLEST_LETTER && b.x > 0 && b.y > 0 && b.x < width && b.y < height
    && !balls.some((o, j) => j !== i && o.scale > b.scale && Math.hypot(o.x - b.x, o.y - b.y) < o.r + b.r * 0.4));
}

const EDGE = { "#ffffff": "rgb(0 0 0 / 0.55)", "#000000": "rgb(255 255 255 / 0.6)" } as const;

export function drawLetters(g: CanvasRenderingContext2D, balls: readonly Ball[], family: string): void {
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  g.lineJoin = "round";
  for (const ball of balls) {
    const size = letterSize(ball);
    const ink = inkOn(atomColor(ball.symbol));
    // A capital is about 0.72 of the font's size high: half of it below the middle centres it on the ball.
    const base = ball.y + size * 0.36;
    g.font = `700 ${size}px ${family}`;
    g.strokeStyle = EDGE[ink];
    g.lineWidth = size * 0.16;
    g.strokeText(ball.symbol, ball.x, base);
    g.fillStyle = ink;
    g.fillText(ball.symbol, ball.x, base);
  }
}

/** Where a camera sees a point, as the simulator's own canvas tells it; null behind the camera. */
export function seenBy(camera: THREE.PerspectiveCamera, point: THREE.Vector3, width: number, height: number): { x: number; y: number; scale: number } | null {
  const p = point.clone().applyMatrix4(camera.matrixWorldInverse);
  const depth = -p.z;
  if (depth <= camera.near) return null;
  p.applyMatrix4(camera.projectionMatrix);
  return { x: ((p.x + 1) / 2) * width, y: ((1 - p.y) / 2) * height, scale: height / (2 * depth * Math.tan((camera.fov * Math.PI) / 360)) };
}
