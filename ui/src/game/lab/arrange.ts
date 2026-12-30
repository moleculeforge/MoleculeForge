/** Finding room in a lab. */
import { LAB_EXTENT, LAB_LIMIT, type LabItem, type LabLayout } from "@shared/api.ts";
import type { CosmeticId } from "@shared/rewards.ts";
import { shownLayout } from "./room";

/** A place on the floor that is at least 75 cm from everything else, nearest the middle first. */
export function freeSpot(items: readonly LabItem[]): { x: number; z: number } {
  for (let ring = 1; ring < 9; ring++) {
    for (let k = 0; k < ring * 6; k++) {
      const a = (k / (ring * 6)) * 2 * Math.PI + ring * 0.4;
      const [x, z] = [Math.cos(a), Math.sin(a)].map((v) => Math.round(v * ring * 0.62 * 20) / 20) as [number, number];
      if (Math.abs(x) > LAB_EXTENT - 0.5 || Math.abs(z) > LAB_EXTENT - 0.5) continue;
      if (items.every((i) => Math.hypot(i.x - x, i.z - z) >= 0.75)) return { x, z };
    }
  }
  return { x: 0, z: 2 };
}

/** The lab with one more terrarium, or null when it is full or already shows this molecule. */
export function withTerrarium(layout: LabLayout, molecules: readonly string[], key: string): LabLayout | null {
  const shown = shownLayout(layout, molecules.filter((m) => m !== key));
  if (layout.items.some((i) => i.item === "TERRARIUM" && i.molecule === key) || shown.items.length >= LAB_LIMIT) return null;
  return { ...shown, items: [...shown.items, { item: "TERRARIUM", molecule: key, ...freeSpot(shown.items), turn: 0 }] };
}

/** The lab with one more piece of furniture, or null when it is full. */
export function withDecor(layout: LabLayout, molecules: readonly string[], item: CosmeticId): LabLayout | null {
  const shown = shownLayout(layout, molecules);
  if (shown.items.length >= LAB_LIMIT) return null;
  return { ...shown, items: [...shown.items, { item, ...freeSpot(shown.items), turn: 0 }] };
}
