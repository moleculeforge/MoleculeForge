/** Using what has been earned: furniture goes into the lab, clothes on Orbit, a look on the atoms, music on the air. */
import { Armchair, Atom, type LucideIcon, Music2, Shirt } from "lucide-react";
import type { TFunction } from "i18next";
import { ALBUMS } from "@shared/albums.ts";
import type { LabLayout } from "@shared/api.ts";
import { type AtomSkin, COSMETICS, type CosmeticId, PASS_TIERS } from "@shared/rewards.ts";
import { type Ambient, saveLab, setAmbient, setSkin, useGame } from "../state/game";
import { withDecor } from "./arrange";
import { shownLayout } from "./room";

const ICON: Readonly<Record<(typeof COSMETICS)[CosmeticId]["kind"], LucideIcon>> = { skin: Atom, decor: Armchair, outfit: Shirt, music: Music2 };
export function CosmeticIcon({ id, className }: { id: CosmeticId; className?: string }) {
  const Icon = ICON[COSMETICS[id].kind];
  return <Icon className={className ?? "size-4"} aria-hidden="true" />;
}

export const skinOf = (id: CosmeticId): AtomSkin => id.slice("SKIN_".length) as AtomSkin;

export function isInUse(id: CosmeticId, { skin, lab, ambient, molecules }: { skin: AtomSkin; lab: LabLayout; ambient: Ambient; molecules: readonly string[] }): boolean {
  const { kind } = COSMETICS[id];
  if (kind === "skin") return skin === skinOf(id);
  if (kind === "music") return ambient === id;
  return kind === "outfit" ? lab.outfit === id : shownLayout(lab, molecules).items.some((i) => i.item === id);
}

/** False when the lab has no room left. */
export async function putToUse(id: CosmeticId, molecules: readonly string[]): Promise<boolean> {
  const { kind } = COSMETICS[id];
  const { lab } = useGame.getState();
  if (kind === "skin") setSkin(skinOf(id));
  else if (kind === "music") setAmbient(id as Ambient);
  else if (kind === "outfit") await saveLab({ ...lab, outfit: id });
  else {
    const next = withDecor(lab, molecules, id);
    if (!next) return false;
    await saveLab(next);
  }
  return true;
}

/** How a piece is earned, in the player's language. */
export function sourceOf(id: CosmeticId, t: TFunction): string {
  const { from } = COSMETICS[id];
  if (ALBUMS.some((a) => a.code === from)) return t("game:cosmeticFrom.ALBUM", { album: t(`game:album.${from}`) });
  if (from.startsWith("PASS_")) return t("game:cosmeticFrom.PASS", { points: PASS_TIERS[Number(from.slice(5)) - 1]! });
  return t(`game:cosmeticFrom.${from}`);
}
